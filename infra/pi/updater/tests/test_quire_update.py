"""Runs the real updater against a local registry, a stand-in `docker` and a health page that follows its containers."""
import copy
import fcntl
import hashlib
import json
import os
import stat
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest
import quire_update
from fake_registry import Registry

HERE = Path(__file__).resolve().parent
IDENTITY = "https://github.com/EzraGubbayInc/quire/.github/workflows/deploy.yml@refs/heads/main"
OLD_COMPOSE = {
    "app": "ghcr.io/ezragubbayinc/quire:latest",
    "backup": "ghcr.io/ezragubbayinc/quire-backup:latest",
    "gotenberg": "ghcr.io/ezragubbayinc/quire-gotenberg:latest",
}
SECRET = "hunter2-do-not-print"


def digest_of(*parts):
    return "sha256:" + hashlib.sha256(repr(parts).encode()).hexdigest()


class Pi:
    def __init__(self, tmp, baseline):
        self.home, self.dir, self.bin = tmp / "quire", tmp / "quire" / "updater", tmp / "bin"
        self.dir.mkdir(parents=True)
        self.bin.mkdir()
        (self.dir / "bin").mkdir()
        for source, target in (("fake_docker.py", self.bin / "docker"), ("fake_cosign.py", self.dir / "bin/cosign")):
            target.write_text(f"#!{sys.executable}\n" + (HERE / source).read_text())
            target.chmod(0o755)
        (self.dir / "baseline.json").write_text(json.dumps(baseline))
        (self.dir / "prune-images.sh").write_text('echo "$@" >> "$(dirname "$0")/pruned"\n')
        (self.dir / "predeploy-dump.sh").write_text("the dump script\n")
        self.baseline = baseline
        self.env = self.home / ".env"
        self.env.write_text(f"AUTH_SECRET={SECRET}\n")
        self.compose = self.home / "compose.yml"
        self.compose.write_text(json.dumps(baseline))
        self.world_file = self.bin / "world.json"
        present = [*OLD_COMPOSE.values(), baseline["services"]["db"]["image"], baseline["services"]["cloudflared"]["image"]]
        self.world(calls=[], local=present, containers={}, broken=[], dumps=[], versions={})
        self.world(containers={s: {"image": i, "restarts": 0, "running": True} for s, i in OLD_COMPOSE.items()})
        self.registry = Registry()
        self.health = self._health()
        self.settings = quire_update.Settings(
            home=self.home, updater=self.dir, registry=self.registry.url,
            health_url=f"http://127.0.0.1:{self.health.server_port}/api/health",
            path=f"{self.bin}:{os.environ['PATH']}", start_timeout=1.5, poll=0.05, up_timeout=2, dump_timeout=1,
            ask_timeout=1)

    def close(self):
        self.registry.close()
        self.health.shutdown()
        self.health.server_close()

    def world(self, **changes):
        world = json.loads(self.world_file.read_text()) if self.world_file.exists() else {}
        if changes:
            world.update(changes)
            self.world_file.write_text(json.dumps(world))
        return world

    def _health(self):
        pi = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_GET(self):
                world = pi.world()
                app = world["containers"].get("app")
                if world.get("health_redirects"):
                    self.send_response(302)
                    self.send_header("Location", pi.registry.url + "/elsewhere")
                    self.end_headers()
                    return
                up = app and app["running"]
                body = json.dumps({"ok": bool(up), "version": world["versions"].get((app or {}).get("image"), "dev")})
                self.send_response(200 if up else 503)
                self.end_headers()
                self.wfile.write(body.encode())

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True).start()
        return server

    def release(self, run, attempt=1, migrations="a", compose=None, **changes):
        commit = hashlib.sha1(str(run).encode()).hexdigest()
        images = {name: digest_of(name, run, attempt) for name in ("app", "backup", "gotenberg")}
        value = {
            "schema": 1, "commit": commit, "version": f"{commit[:12]}-{run}.{attempt}", "sequence": [run, attempt],
            "images": images, "migrations": migrations * 40, "force_dump": False,
            "compose": compose or self.baseline, **changes,
        }
        world = self.world()
        world["versions"][self.image(value)] = value["version"]
        self.world(versions=world["versions"])
        return value

    @staticmethod
    def image(value, name="app"):
        repository = {"app": "quire", "backup": "quire-backup", "gotenberg": "quire-gotenberg"}[name]
        return f"ghcr.io/ezragubbayinc/{repository}@{value['images'][name]}"

    def publish(self, value, identity=IDENTITY, signed=None, note=""):
        data = json.dumps(value).encode()
        bundle = {"sha": hashlib.sha256(signed or data).hexdigest(), "identity": identity, "note": note}
        return self.registry.publish({"release.json": data, "release.sigstore.json": json.dumps(bundle).encode()})

    def run(self, **settings):
        return quire_update.Updater(self.settings.replace(**settings)).run()

    def calls(self, *start):
        return [c for c in self.world()["calls"] if c[: len(start)] == list(start)]

    def ups(self):
        return [c for c in self.calls("compose") if "up" in c]

    def running(self):
        return self.world()["containers"]["app"]["image"]

    def state(self):
        file = self.dir / "state.json"
        return json.loads(file.read_text()) if file.exists() else {}

    def broken(self, value):
        self.world(broken=self.world()["broken"] + [self.image(value)])
        return value


@pytest.fixture
def pi(tmp_path, baseline):
    pi = Pi(tmp_path, baseline)
    yield pi
    pi.close()


# --- installing ---------------------------------------------------------------------------------------------------

def test_installs_a_release(pi, capsys):
    release = pi.release(100)
    pi.publish(release)
    assert pi.run() == 0
    containers = pi.world()["containers"]
    for name in ("app", "backup", "gotenberg"):
        assert containers[name]["image"] == pi.image(release, name)
    assert pi.state()["installed"]["version"] == release["version"]
    assert not (pi.dir / "pending.json").exists()
    assert "INSTALLED" in capsys.readouterr().out


def test_what_was_checked_is_what_runs(pi):
    release = pi.release(100)
    pi.publish(release)
    pi.run()
    written = json.loads(pi.compose.read_text())
    expected = copy.deepcopy(pi.baseline)
    for name in ("app", "backup", "gotenberg"):
        expected["services"][name]["image"] = pi.image(release, name)
    assert written == expected


def test_second_look_does_nothing(pi, capsys):
    pi.publish(pi.release(100))
    pi.run()
    before = pi.world()["calls"]
    capsys.readouterr()
    assert pi.run() == 0
    assert pi.world()["calls"] == before
    assert capsys.readouterr().out == ""


def test_installs_the_next_release(pi):
    pi.publish(pi.release(100))
    pi.run()
    new = pi.release(101)
    pi.publish(new)
    assert pi.run() == 0
    assert pi.running() == pi.image(new)


def test_never_lets_compose_fetch_or_guess(pi):
    pi.publish(pi.release(100))
    pi.run()
    for call in pi.calls("compose"):
        assert call[call.index("-f") + 1] == str(pi.compose)
        assert call[call.index("-p") + 1] == "quire"
        assert "-y" not in call
    for call in pi.ups():
        assert call[call.index("--pull") + 1] == "never"
        assert call[call.index("-t") + 1] == "30"


def test_keeps_a_local_tag_so_the_previous_images_survive_pruning(pi):
    release = pi.release(100)
    pi.publish(release)
    pi.run()
    assert ["tag", pi.image(release), f"ghcr.io/ezragubbayinc/quire:{release['version']}"] in pi.calls("tag")
    assert len(pi.calls("tag")) == 3


def test_secrets_file_is_never_touched_or_printed(pi, capsys):
    before = pi.env.stat()
    pi.publish(pi.release(100))
    pi.run()
    pi.publish(pi.broken(pi.release(101)))
    pi.run()
    after = pi.env.stat()
    assert (before.st_mtime_ns, before.st_ino) == (after.st_mtime_ns, after.st_ino)
    assert SECRET not in capsys.readouterr().out
    for file in pi.dir.rglob("*"):
        if file.is_file():
            assert SECRET not in file.read_text()


def test_its_files_are_private(pi):
    pi.publish(pi.release(100))
    pi.run()
    pi.publish(pi.broken(pi.release(101)))
    pi.run()
    for name in ("state.json", "docker.log", "failed-app.log"):
        assert stat.S_IMODE((pi.dir / name).stat().st_mode) == 0o600, name


def test_no_release_published_yet(pi):
    assert pi.run() == 0
    assert pi.world()["calls"] == []


# --- refusing -----------------------------------------------------------------------------------------------------

def refused(pi, capsys, reason):
    before = pi.compose.read_text()
    assert pi.run() == 1
    assert reason in capsys.readouterr().out
    assert pi.world()["calls"] == []
    assert pi.compose.read_text() == before


def test_refuses_an_altered_release(pi, capsys):
    release = pi.release(100)
    original = json.dumps(release).encode()
    release["images"]["app"] = digest_of("evil")
    pi.publish(release, signed=original)
    refused(pi, capsys, "signature")


def test_refuses_another_signer(pi, capsys):
    # Even the Compose file is hostile, but nothing may be read from the release before its signature is confirmed.
    pi.publish(pi.release(100, compose={"name": "evil"}), identity=IDENTITY.replace("heads/main", "heads/other"))
    refused(pi, capsys, "signature")


def test_refuses_an_unsigned_release(pi, capsys):
    data = json.dumps(pi.release(100)).encode()
    pi.registry.publish({"release.json": data, "release.sigstore.json": b"{}"})
    refused(pi, capsys, "signature")
    pi.registry.publish({"release.json": data})
    refused(pi, capsys, "REFUSED")


def test_refuses_extra_rights(pi, capsys):
    compose = copy.deepcopy(pi.baseline)
    compose["services"]["app"]["privileged"] = True
    pi.publish(pi.release(100, compose=compose))
    refused(pi, capsys, "services.app")


def test_refuses_an_unknown_format(pi, capsys):
    pi.publish(pi.release(100, schema=2))
    refused(pi, capsys, "schema")


def test_a_refused_release_is_reported_once(pi, capsys):
    pi.publish(pi.release(100, schema=2))
    pi.run()
    capsys.readouterr()
    assert pi.run() == 0
    assert capsys.readouterr().out == ""


def test_new_rules_give_a_refused_release_another_chance(pi, capsys):
    compose = copy.deepcopy(pi.baseline)
    compose["services"]["app"]["mem_limit"] = "1g"
    pi.publish(pi.release(100, compose=compose))
    assert pi.run() == 1
    (pi.dir / "baseline.json").write_text(json.dumps(compose))
    assert pi.run() == 0


def test_refuses_an_older_release(pi, capsys):
    pi.publish(pi.release(100))
    pi.run()
    current = pi.running()
    pi.publish(pi.release(99))
    assert pi.run() == 1
    assert "not newer" in capsys.readouterr().out
    assert pi.running() == current


def test_a_repeated_run_counts_as_newer(pi):
    pi.publish(pi.release(100))
    pi.run()
    again = pi.release(100, attempt=2)
    pi.publish(again)
    assert pi.run() == 0
    assert pi.running() == pi.image(again)


def test_asks_cosign_for_exactly_our_workflow_on_main(pi):
    pi.publish(pi.release(100))
    pi.run()
    call = json.loads((pi.dir / "bin/cosign-call.json").read_text())
    flags = dict(zip(call["args"][1:-1:2], call["args"][2:-1:2]))
    flags.pop("--bundle")
    assert flags == {
        "--certificate-identity": IDENTITY,
        "--certificate-oidc-issuer": "https://token.actions.githubusercontent.com",
        "--certificate-github-workflow-repository": "EzraGubbayInc/quire",
        "--certificate-github-workflow-ref": "refs/heads/main",
    }
    assert set(call["env"]) <= {"PATH", "HOME", "TUF_ROOT", "LC_CTYPE", "__CF_USER_TEXT_ENCODING"}


# --- trouble that passes ------------------------------------------------------------------------------------------

def test_a_failed_check_is_repeated_later_not_forever_refused(pi, capsys):
    release = pi.release(100)
    pi.publish(release)
    (pi.dir / "bin/cosign-offline").touch()
    assert pi.run() == 1
    assert "tuf refresh failed" in capsys.readouterr().out
    (pi.dir / "bin/cosign-offline").unlink()
    assert pi.run() == 0  # still inside the ten minutes
    assert pi.running() != pi.image(release)
    assert pi.run(retry_after=0) == 0
    assert pi.running() == pi.image(release)


def test_a_newer_release_does_not_wait_for_the_retry(pi):
    pi.publish(pi.release(100), identity="someone else")
    pi.run()
    good = pi.release(101)
    pi.publish(good)
    assert pi.run() == 0
    assert pi.running() == pi.image(good)


def test_a_check_that_hangs_is_cut_off(pi, capsys):
    pi.publish(pi.release(100))
    (pi.dir / "bin/cosign").write_text("#!/bin/sh\nsleep 30\n")
    assert pi.run(verify_timeout=1) == 1
    assert "took too long" in capsys.readouterr().out


def test_registry_down(pi, capsys):
    pi.publish(pi.release(100))
    pi.registry.down = True
    assert pi.run() == 1
    pi.registry.down = False
    assert pi.run() == 0


def test_a_failed_pull_changes_nothing_and_is_tried_again(pi):
    release = pi.release(100)
    pi.publish(release)
    pi.world(pull_fails=True)
    before = pi.compose.read_text()
    assert pi.run() == 1
    assert pi.ups() == [] and pi.compose.read_text() == before
    pi.world(pull_fails=False)
    assert pi.run(retry_after=0) == 0
    assert pi.running() == pi.image(release)


# --- database dump ------------------------------------------------------------------------------------------------

def test_dumps_the_database_before_the_first_release_and_before_migrations(pi):
    pi.publish(pi.release(100))
    pi.run()
    assert len(pi.world()["dumps"]) == 1
    pi.publish(pi.release(101))
    pi.run()
    assert len(pi.world()["dumps"]) == 1
    pi.publish(pi.release(102, migrations="b"))
    pi.run()
    dump = pi.world()["dumps"][1]
    assert dump["script"] == "the dump script\n"
    assert dump["args"][1:5] == ["-T", "backup", "bash", "-s"]
    assert dump["args"][-2:] == [pi.release(101)["version"][:12], pi.release(102)["version"][:12]]


def test_forced_dump(pi):
    pi.publish(pi.release(100))
    pi.run()
    pi.publish(pi.release(101, force_dump=True))
    pi.run()
    assert len(pi.world()["dumps"]) == 2


def test_dump_happens_while_the_old_version_still_runs(pi):
    pi.publish(pi.release(100))
    pi.run()
    calls = pi.calls("compose")
    assert [("exec" in c, "up" in c) for c in calls if "exec" in c or "up" in c] == [(True, False), (False, True)]


@pytest.mark.parametrize("trouble", ["dump_fails", "dump_hangs"])
def test_no_dump_no_deploy(pi, trouble):
    pi.world(**{trouble: True})
    pi.publish(pi.release(100))
    assert pi.run() == 1
    assert pi.ups() == []
    assert bool([c for c in pi.calls("compose") if "restart" in c and c[-1] == "backup"]) == (trouble == "dump_hangs")


# --- going back ---------------------------------------------------------------------------------------------------

def test_a_release_that_does_not_start_leaves_the_previous_one_running(pi, capsys):
    good = pi.release(100)
    pi.publish(good)
    pi.run()
    before = pi.compose.read_text()
    pi.publish(pi.broken(pi.release(101)))
    assert pi.run() == 1
    assert pi.running() == pi.image(good)
    assert pi.world()["containers"]["app"]["running"]
    assert pi.compose.read_text() == before
    assert pi.state()["installed"]["version"] == good["version"]
    assert not (pi.dir / "pending.json").exists()
    assert "previous version is back" in capsys.readouterr().out
    assert (pi.dir / "failed-app.log").read_text() == "the app's last words\n"


def test_a_first_release_that_does_not_start_goes_back_to_what_the_runner_left(pi):
    before = pi.compose.read_text()
    pi.publish(pi.broken(pi.release(100)))
    assert pi.run() == 1
    assert pi.running() == OLD_COMPOSE["app"]
    assert pi.compose.read_text() == before


def test_a_crash_loop_is_noticed_before_the_time_is_up(pi):
    pi.publish(pi.broken(pi.release(100)))
    import time
    started = time.monotonic()
    pi.run(start_timeout=60)
    assert time.monotonic() - started < 10


def test_a_failed_release_is_not_tried_again(pi, capsys):
    pi.publish(pi.release(100))
    pi.run()
    bad = pi.broken(pi.release(101))
    pi.publish(bad)
    pi.run()
    ups = len(pi.ups())
    capsys.readouterr()
    assert pi.run(retry_after=0) == 0
    assert capsys.readouterr().out == ""
    pi.publish(bad, note="same release in a new wrapper")
    assert pi.run(retry_after=0) == 1
    assert "not newer" in capsys.readouterr().out
    assert len(pi.ups()) == ups


def test_the_fix_after_a_failed_release_installs(pi):
    pi.publish(pi.broken(pi.release(100)))
    pi.run()
    fix = pi.release(101)
    pi.publish(fix)
    assert pi.run() == 0
    assert pi.running() == pi.image(fix)


@pytest.mark.parametrize("trouble", [{"up_fails": True}, {"up_hangs": 1}])
def test_goes_back_when_compose_fails_or_hangs(pi, trouble):
    before = pi.compose.read_text()
    pi.publish(pi.release(100))
    pi.world(**trouble)
    assert pi.run() == 1
    assert pi.compose.read_text() == before


def test_a_docker_restart_during_a_switch_does_not_cost_the_release(pi):
    release = pi.release(100)
    pi.publish(release)
    pi.world(up_hangs=1)
    assert pi.run() == 1
    assert pi.running() == OLD_COMPOSE["app"]
    assert pi.run() == 0
    assert pi.running() == pi.image(release)


def test_gives_up_when_compose_fails_twice(pi):
    release = pi.release(100)
    pi.publish(release)
    pi.world(up_hangs=1)
    pi.run()
    pi.world(up_hangs=1)
    pi.run()
    ups = len(pi.ups())
    assert pi.run() == 0
    assert len(pi.ups()) == ups
    assert pi.running() == OLD_COMPOSE["app"]


def test_fetches_a_new_fixed_image_but_never_moves_one_that_is_there(pi):
    baseline = copy.deepcopy(pi.baseline)
    baseline["services"]["db"]["image"] = "pgvector/pgvector:pg18"
    (pi.dir / "baseline.json").write_text(json.dumps(baseline))
    pi.publish(pi.release(100, compose=baseline))
    assert pi.run() == 0
    pulled = [c[-1] for c in pi.calls("pull")]
    assert "pgvector/pgvector:pg18" in pulled
    assert baseline["services"]["cloudflared"]["image"] not in pulled


def test_goes_back_to_a_version_that_was_put_there_by_hand(pi, capsys):
    first, second = pi.release(100), pi.release(101)
    for release in (first, second):
        pi.publish(release)
        pi.run()
    pi.compose.write_bytes((pi.dir / "rollback-compose.yml").read_bytes())
    pi.publish(pi.broken(pi.release(102)))
    assert pi.run() == 1
    assert pi.running() == pi.image(first)
    assert "The previous version is back" in capsys.readouterr().out
    assert pi.run() == 0


def test_the_file_for_a_rollback_by_hand_is_the_last_other_version_that_worked(pi):
    first, second = pi.release(100), pi.release(101)
    again = {**pi.release(102), "commit": second["commit"], "version": second["commit"][:12] + "-102.1"}
    pi.world(versions={**pi.world()["versions"], pi.image(again): again["version"]})
    for release in (first, second, pi.broken(pi.release(103)), {**again, "sequence": [104, 1]}):
        pi.publish(release)
        pi.run()
    assert pi.running() == pi.image(again)
    assert json.loads((pi.dir / "rollback-compose.yml").read_text())["services"]["app"]["image"] == pi.image(first)


def test_goes_back_when_docker_stops_answering_questions(pi, capsys):
    before = pi.compose.read_text()
    pi.publish(pi.release(100))
    pi.world(hangs=["ps", "logs"])
    assert pi.run(start_timeout=0.1) == 1
    assert pi.compose.read_text() == before
    assert "FAILED" in capsys.readouterr().out


def runner_deploys(pi, release):
    """What the old runner job leaves behind: its version runs, and compose.yml names it only through .env."""
    world = pi.world()
    world["local"].append("runner")
    world["containers"]["app"] = {"image": "runner", "restarts": 0, "running": True}
    pi.world(local=world["local"], containers=world["containers"], versions={**world["versions"], "runner": release["version"]})
    pi.compose.write_text(json.dumps(pi.baseline))


def test_after_the_runner_deployed_the_same_version_there_is_no_file_for_a_rollback(pi):
    first, merged, after = pi.release(100), pi.release(101), pi.release(102)
    pi.publish(first)
    pi.run()
    pi.publish(pi.release(90))
    runner_deploys(pi, merged)
    pi.publish(merged)
    assert pi.run() == 0
    assert not (pi.dir / "rollback-compose.yml").exists()
    pi.publish(after)
    assert pi.run() == 0
    assert json.loads((pi.dir / "rollback-compose.yml").read_text())["services"]["app"]["image"] == pi.image(merged)


def test_keeps_all_images_while_a_way_back_is_outstanding(pi):
    pi.publish(pi.broken(pi.release(100)))
    pi.world(broken=pi.world()["broken"] + [OLD_COMPOSE["app"]])
    pi.run()
    pruned = len((pi.dir / "pruned").read_text().splitlines())
    pi.publish(pi.broken(pi.release(101)))
    pi.run(min_free=1 << 60)
    assert ["image", "prune", "-af"] not in pi.world()["calls"]
    assert len((pi.dir / "pruned").read_text().splitlines()) == pruned


def test_a_helper_container_that_keeps_crashing_is_not_healthy(pi):
    release = pi.release(100)
    pi.publish(release)
    pi.world(broken=[pi.image(release, "gotenberg")])
    assert pi.run() == 1
    assert pi.world()["containers"]["gotenberg"]["running"]


def test_wrong_version_is_not_healthy(pi):
    release = pi.release(100)
    pi.world(versions={pi.image(release): "something else"})
    pi.publish(release)
    assert pi.run() == 1
    assert pi.running() == OLD_COMPOSE["app"]


def test_a_redirect_is_not_healthy_and_is_not_followed(pi):
    pi.publish(pi.release(100))
    pi.world(health_redirects=True)
    assert pi.run() == 1
    assert not [r for r in pi.registry.requests if "elsewhere" in r[1]]


# --- power cuts ---------------------------------------------------------------------------------------------------

class Cut(BaseException):
    pass


def cut_at(pi, monkeypatch, name):
    def stop(*args, **kwargs):
        raise Cut
    with monkeypatch.context() as patch:
        patch.setattr(quire_update.Updater, name, stop)
        with pytest.raises(Cut):
            pi.run()


@pytest.mark.parametrize("moment", ["_up", "_healthy"])
def test_power_cut_during_a_switch(pi, monkeypatch, capsys, moment):
    good = pi.release(100)
    pi.publish(good)
    pi.run()
    new = pi.release(101)
    pi.publish(new)
    cut_at(pi, monkeypatch, moment)
    assert (pi.dir / "pending.json").exists()
    assert pi.run() == 0
    out = capsys.readouterr().out
    assert "interrupted" in out
    assert pi.running() == pi.image(new)
    assert not (pi.dir / "pending.json").exists()


def cut_while_running(pi, monkeypatch, bad):
    """The power fails whenever this version starts."""
    healthy = quire_update.Updater._healthy

    def stop(self, expected):
        if pi.running() == pi.image(bad):
            raise Cut
        return healthy(self, expected)
    with monkeypatch.context() as patch:
        patch.setattr(quire_update.Updater, "_healthy", stop)
        with pytest.raises(Cut):
            pi.run()


def test_a_release_that_keeps_taking_the_pi_down_is_given_up(pi, monkeypatch):
    good, bad = pi.release(100), pi.release(101)
    pi.publish(good)
    pi.run()
    pi.publish(bad)
    cut_while_running(pi, monkeypatch, bad)
    cut_while_running(pi, monkeypatch, bad)
    pi.run()
    assert pi.running() == pi.image(good)
    assert pi.run() == 0
    assert pi.running() == pi.image(good)


def test_power_cuts_on_the_way_back_do_not_count_against_the_release(pi, monkeypatch):
    new = pi.release(100)
    pi.publish(new)
    cut_at(pi, monkeypatch, "_up")
    cut_at(pi, monkeypatch, "_up")
    cut_at(pi, monkeypatch, "_up")
    assert pi.run() == 0
    assert pi.running() == pi.image(new)


@pytest.mark.parametrize("nth", [1, 2, 3, 4])
def test_power_cut_before_any_file_is_replaced(pi, monkeypatch, nth):
    good = pi.release(100)
    pi.publish(good)
    pi.run()
    pi.publish(pi.broken(pi.release(101)))
    replace, count = os.replace, []

    def stop(*args):
        count.append(args)
        if len(count) == nth:
            raise Cut
        replace(*args)
    with monkeypatch.context() as patch:
        patch.setattr(os, "replace", stop)
        with pytest.raises(Cut):
            pi.run()
    for _ in range(3):
        pi.run()
    assert pi.running() == pi.image(good)
    assert pi.world()["containers"]["app"]["running"]


def test_files_are_replaced_whole_and_reach_the_disk(tmp_path, monkeypatch):
    file, seen = tmp_path / "x", []
    file.write_bytes(b"old")
    for name in ("fsync", "replace"):
        def spy(*args, name=name, real=getattr(os, name)):
            seen.append((name, file.read_bytes()))
            real(*args)
        monkeypatch.setattr(os, name, spy)
    quire_update.write(file, b"new")
    assert seen == [("fsync", b"old"), ("replace", b"old"), ("fsync", b"new")]
    assert file.read_bytes() == b"new"


def test_power_cut_just_after_success_keeps_the_new_version(pi):
    new = pi.release(100)
    pi.publish(new)
    pi.run()
    (pi.dir / "pending.json").write_text(json.dumps({"digest": pi.state()["installed"]["digest"], "sequence": [100, 1]}))
    ups = len(pi.ups())
    assert pi.run() == 0
    assert len(pi.ups()) == ups
    assert not (pi.dir / "pending.json").exists()


def test_a_fix_gets_through_even_if_the_way_back_fails(pi):
    pi.publish(pi.broken(pi.release(100)))
    pi.world(broken=pi.world()["broken"] + [OLD_COMPOSE["app"]])
    pi.run()
    fix = pi.release(101)
    pi.publish(fix)
    assert pi.run() == 0
    assert pi.running() == pi.image(fix)
    assert not (pi.dir / "pending.json").exists()


def test_failed_way_back_is_repeated(pi, capsys):
    pi.publish(pi.broken(pi.release(100)))
    pi.world(broken=pi.world()["broken"] + [OLD_COMPOSE["app"]])
    assert pi.run() == 1
    assert "STILL DOWN" in capsys.readouterr().out
    assert (pi.dir / "pending.json").exists()
    pi.world(broken=[])
    pi.run()
    assert pi.running() == OLD_COMPOSE["app"]
    assert pi.world()["containers"]["app"]["running"]
    assert not (pi.dir / "pending.json").exists()


# --- pause, lock, housekeeping ------------------------------------------------------------------------------------

def test_paused_checks_but_changes_nothing(pi, capsys):
    release = pi.release(100)
    pi.publish(release)
    (pi.dir / "PAUSED").touch()
    (pi.dir / "pending.json").write_text(json.dumps({"digest": "sha256:x", "sequence": [1, 1]}))
    assert pi.run() == 0
    assert "would install" in capsys.readouterr().out
    assert pi.world()["calls"] == []
    assert pi.run() == 0
    assert capsys.readouterr().out == ""
    (pi.dir / "pending.json").unlink()
    (pi.dir / "PAUSED").unlink()
    assert pi.run() == 0
    assert pi.running() == pi.image(release)


def test_an_older_release_cannot_slip_in_after_a_pause(pi, capsys):
    old, new = pi.release(100), pi.release(200)
    (pi.dir / "PAUSED").touch()
    pi.publish(new)
    pi.run()
    pi.publish(old)
    assert pi.run() == 1
    (pi.dir / "PAUSED").unlink()
    pi.run()
    assert "older than" in capsys.readouterr().out
    assert pi.ups() == []
    pi.publish(new)
    assert pi.run() == 0
    assert pi.running() == pi.image(new)


def test_paused_still_refuses(pi, capsys):
    pi.publish(pi.release(100), identity="someone else")
    (pi.dir / "PAUSED").touch()
    assert pi.run() == 1
    assert "signature" in capsys.readouterr().out


def test_only_one_at_a_time(pi):
    pi.publish(pi.release(100))
    with open(pi.dir / "lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert pi.run() == 0
        assert pi.world()["calls"] == []
    assert pi.run() == 0
    assert pi.ups()


def test_prunes_each_repository_before_and_after(pi):
    pi.publish(pi.release(100))
    pi.run()
    lines = (pi.dir / "pruned").read_text().splitlines()
    assert lines == ["ghcr.io/ezragubbayinc/quire 5", "ghcr.io/ezragubbayinc/quire-backup 2",
                     "ghcr.io/ezragubbayinc/quire-gotenberg 2"] * 2


def test_makes_room_when_the_disk_is_nearly_full(pi):
    pi.publish(pi.release(100))
    pi.run(min_free=1 << 60)
    assert ["image", "prune", "-af"] in pi.world()["calls"]
    order = [c[0] for c in pi.world()["calls"]]
    assert order.index("image") < order.index("pull")


def test_check_and_status_change_nothing(pi, capsys):
    good = pi.release(100)
    pi.publish(good)
    updater = quire_update.Updater(pi.settings)
    assert updater.check("release") == 0
    assert "would install" in capsys.readouterr().out
    pi.publish(pi.release(101), identity="someone else")
    assert updater.check("release") == 1
    assert "signature" in capsys.readouterr().out
    assert updater.check("missing") == 1
    assert pi.state() == {} and pi.world()["calls"] == []
    pi.publish(good)
    pi.run()
    capsys.readouterr()
    assert updater.status() == 0
    assert good["version"] in capsys.readouterr().out


def test_command_line(pi, tmp_path):
    out = subprocess.run([sys.executable, str(HERE.parent / "quire_update.py"), "nonsense"], capture_output=True, text=True)
    assert out.returncode == 2
