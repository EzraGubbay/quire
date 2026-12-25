#!/usr/bin/env python3
"""Fetches signed Quire releases and installs them on the Pi. Cron runs it every two minutes.

GitHub cannot reach the Pi, and the Pi trusts nothing it downloads. A release is installed only when
  1. cosign confirms that this repository's deploy workflow on main signed it,
  2. it is newer than everything installed or tried before,
  3. its Compose file asks for no more than the baseline on this Pi allows (compose_guard.py).
If the new version does not become healthy, the previous one is put back. See README.md in this folder.
"""
import argparse
import dataclasses
import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import compose_guard
import release as releases
from registry import RegistryClient, RegistryError, Unusable

SOURCE = f"{releases.OWNER}/quire"
RELEASE_REPOSITORY = SOURCE.lower()  # the release travels as a tiny image next to the app image
RELEASE_TAG = "release"
SIGNER = (
    "--certificate-identity", f"https://github.com/{SOURCE}/.github/workflows/deploy.yml@refs/heads/main",
    "--certificate-oidc-issuer", "https://token.actions.githubusercontent.com",
    "--certificate-github-workflow-repository", SOURCE,
    "--certificate-github-workflow-ref", "refs/heads/main",
)
KEEP_VERSIONS = {"app": 5, "backup": 2, "gotenberg": 2}
CRASHES = 5  # restarts while starting that count as "does not start"


@dataclasses.dataclass(frozen=True)
class Settings:
    home: Path = Path("/srv/quire")
    updater: Path = Path("/srv/quire/updater")
    registry: str = "https://ghcr.io"
    health_url: str = "http://127.0.0.1:3000/api/health"
    path: str = "/usr/local/bin:/usr/bin:/bin"
    start_timeout: float = 240
    poll: float = 3
    up_timeout: float = 600
    pull_timeout: float = 1800
    dump_timeout: float = 900
    verify_timeout: float = 120
    ask_timeout: float = 60
    retry_after: float = 200  # so that the second cron run after a failure tries again
    min_free: int = 3 * 1024**3

    def replace(self, **changes):
        return dataclasses.replace(self, **changes)


class No(Exception):
    """This release will never be installed under the current rules."""


class Later(Exception):
    """Something around the release failed. Try the same release again after a while."""


def say(text):
    """One line for the journal. Parts can come from outside, so only plain characters pass."""
    print(re.sub(r"[^ -~]+", " ", text)[:600], flush=True)


class Updater:
    def __init__(self, settings):
        self.settings = settings
        self.dir = settings.updater
        self.compose = settings.home / "compose.yml"
        self.previous = self.dir / "previous-compose.yml"  # what ran before the last attempt
        self.rollback = self.dir / "rollback-compose.yml"  # the last other version that worked, for a person
        self.pending = self.dir / "pending.json"
        self.registry = RegistryClient(settings.registry, RELEASE_REPOSITORY, {"release.json", "release.sigstore.json"})

    # --- commands ---

    def run(self):
        with open(self.dir / "lock", "a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return 0
            return self._run()

    def check(self, tag):
        """Everything up to the installation, for any tag, without changing anything."""
        try:
            digest = self.registry.digest(tag)
            if digest is None:
                raise Later("there is no such tag")
            found = self._examine(digest, self._state())
        except (No, Later, RegistryError) as problem:
            say(f"{tag}: {problem}")
            return 1
        say(f"{tag}: would install {found.version}")
        return 0

    def status(self):
        state = self._state()
        installed = state.get("installed")
        say(f"installed: {installed['version'] if installed else 'nothing yet by this updater'}")
        say(f"paused: {'yes' if self._paused() else 'no'}")
        if self.pending.exists():
            say("a switch was interrupted; the next run puts the previous version back first")
        for word in ("refused", "retry"):
            if word in state:
                say(f"{word}: {state[word]['digest'][:19]}: {state[word]['reason']}")
        return 0

    # --- one round ---

    def _run(self):
        settled = True
        if self.pending.exists() and not self._paused():
            settled = self._recover()
        state = self._state()
        try:
            digest = self.registry.digest(RELEASE_TAG)
        except RegistryError as problem:
            say(f"RETRY LATER: {problem}")
            return 1
        if digest is None or self._seen(digest, state):
            return 0 if settled else 1
        try:
            found = self._examine(digest, state)
            if self._paused():
                say(f"PAUSED: would install {found.version}")
                self._save(announced=digest, seen=found.sequence)
                return 0
            return self._install(found, digest, state)
        except No as problem:
            say(f"REFUSED {digest[:19]}: {problem}")
            self._refuse(digest, str(problem))
        except (Later, RegistryError) as problem:
            say(f"RETRY LATER {digest[:19]}: {problem}")
            self._save(retry={"digest": digest, "at": time.time(), "reason": str(problem)})
        return 1

    def _seen(self, digest, state):
        refused, retry = state.get("refused", {}), state.get("retry", {})
        return (
            digest == state.get("installed", {}).get("digest")
            or (digest == refused.get("digest") and refused["rules"] == self._rules())
            or (digest == retry.get("digest") and 0 <= time.time() - retry["at"] < self.settings.retry_after)
            or (self._paused() and digest == state.get("announced"))
        )

    def _examine(self, digest, state):
        """Downloads and checks a release. Reads nothing from it before the signature is confirmed."""
        try:
            files = self.registry.files(digest)
            self._verify(files["release.json"], files["release.sigstore.json"])
            found = releases.parse(files["release.json"])
            compose_guard.check(found.compose, json.loads((self.dir / "baseline.json").read_text()))
        except (Unusable, releases.Invalid, compose_guard.Refused) as problem:
            raise No(str(problem)) from None
        done = [tuple(s) for s in (state.get("installed", {}).get("sequence"), state.get("failed_sequence")) if s]
        if done and found.sequence <= max(done):
            raise No(f"{found.version} is not newer than what was installed or tried before")
        if found.sequence < tuple(state.get("seen", ())):
            raise No(f"{found.version} is older than a release seen before")
        return found

    def _verify(self, data, bundle):
        with tempfile.TemporaryDirectory(dir=self.dir) as folder:
            blob, proof = Path(folder, "release.json"), Path(folder, "release.sigstore.json")
            blob.write_bytes(data)
            proof.write_bytes(bundle)
            command = [self.dir / "bin/cosign", "verify-blob", *SIGNER, "--bundle", proof, blob]
            code, _, errors = self._command(command, self.settings.verify_timeout, capture=True,
                                            TUF_ROOT=str(self.dir / "tuf"))
        if code is None:
            raise Later("the signature check took too long")
        if code != 0:
            # cosign does not tell "wrong signature" and "could not check" apart, so this is tried again as well.
            raise Later(f"the signature was not confirmed: {errors.strip()[-300:]}")

    # --- installing ---

    def _install(self, found, digest, state):
        if not self.pending.exists():  # otherwise no container may protect the images of the version to go back to
            self._make_room()
        for name, image in found.images.items():
            if self._docker("pull", "--quiet", image, timeout=self.settings.pull_timeout) != 0:
                raise Later(f"the {name} image could not be downloaded")
            # The tag keeps the previous versions apart for prune-images.sh, which counts them.
            self._docker("tag", image, f"{releases.REPOSITORIES[name]}:{found.version}")
        for name, service in found.compose["services"].items():
            # The baseline fixes the other images. One that is already here stays as it is, even if its tag has moved.
            if name not in found.images and self._docker("image", "inspect", "--format", "{{.Id}}", service["image"]) != 0:
                if self._docker("pull", "--quiet", service["image"], timeout=self.settings.pull_timeout) != 0:
                    raise Later(f"the {name} image could not be downloaded")
        installed = state.get("installed", {})
        known = installed.get("version", "")[:12]
        ran = (self._version() or known)[:12]  # the old runner may have deployed since
        if found.force_dump or found.migrations != installed.get("migrations"):
            self._dump(installed.get("version", "unknown")[:12], found.version[:12])

        say(f"INSTALLING {found.version}")
        started = time.monotonic()
        new = {
            "digest": digest, "version": found.version, "sequence": found.sequence, "images": found.images,
            "migrations": found.migrations,
        }
        before = state.get("tries", {})
        self._save(tries={"digest": digest, "count": 1 + (before["count"] if before.get("digest") == digest else 0)})
        write(self.previous, self.compose.read_bytes())
        write(self.pending, json.dumps({"digest": digest, "sequence": found.sequence}).encode())
        write(self.compose, compose_guard.render(found.compose, found.images), 0o644)
        if not self._up():  # Docker itself had a problem, or is shutting down with the Pi
            say(f"FAILED: Docker did not finish the switch to {found.version}; see {self.dir}/docker.log")
            self._recover()
            return 1
        if self._healthy(new):
            self._save(installed=new, refused=None, retry=None, tries=None, announced=None, seen=None)
            if ran != found.commit[:12]:  # a second build of the same commit is no way back
                os.replace(self.previous, self.rollback)
            elif ran != known:  # the old runner put this version here, so that file is out of date
                self.rollback.unlink(missing_ok=True)
            self.pending.unlink()
            say(f"INSTALLED {found.version} in {time.monotonic() - started:.0f} s")
            self._prune()
            return 0
        self._keep_app_log()
        say(f"FAILED: {found.version} did not start; see {self.dir}/failed-app.log and docker.log")
        self._give_up(digest, found.sequence, "it did not start")
        self._go_back()
        return 1

    def _recover(self):
        """A switch did not finish, most likely because of a power cut. Returns whether Quire is known to be up."""
        pending = json.loads(self.pending.read_text())
        state = self._state()
        if pending["digest"] == state.get("installed", {}).get("digest"):
            self.pending.unlink()
            return True
        if pending["digest"] != state.get("refused", {}).get("digest"):
            say("The last switch was interrupted")
            if state.get("tries", {}).get("count", 0) > 1:
                self._give_up(pending["digest"], pending["sequence"], "it was interrupted twice")
        return self._go_back()

    def _go_back(self):
        if self.previous.exists():
            write(self.compose, self.previous.read_bytes(), 0o644)
        installed = self._state().get("installed")
        if installed and installed["images"]["app"] not in self.compose.read_text():
            installed = None  # somebody rolled back by hand, or the old runner deployed since
        if self._up() and self._healthy(installed):
            self.pending.unlink()
            say("The previous version is back")
            return True
        say("STILL DOWN: the previous version did not start either; the next run tries again")
        return False

    def _up(self):
        return self._compose("up", "-d", "--no-build", "--pull", "never", "-t", "30", "--remove-orphans",
                             timeout=self.settings.up_timeout) == 0

    def _healthy(self, expected):
        """Waits until the app answers with the expected version and all our containers run the expected images."""
        end = time.monotonic() + self.settings.start_timeout
        first = None
        while True:
            version = self._version()
            if version is not None and (expected is None or (version == expected["version"] and all(
                    self._inspect(name, "{{.State.Status}} {{.Config.Image}}") == f"running {image}"
                    for name, image in expected["images"].items()))):
                return True
            restarts = int(self._inspect("app", "{{.RestartCount}}") or 0)
            first = restarts if first is None else min(first, restarts)
            if restarts - first >= CRASHES or time.monotonic() > end:
                return False
            time.sleep(self.settings.poll)

    def _version(self):
        """What the app says it is, or None unless it answers 200."""
        code, answer, _ = self._command(
            ["curl", "-q", "--noproxy", "*", "-sS", "--max-time", "5", "--max-filesize", "65536",
             "-w", "\n%{http_code}", self.settings.health_url], 10, capture=True)
        body, _, status = answer.rpartition("\n")
        if code != 0 or status != "200":
            return None
        try:
            version = json.loads(body)["version"]
        except (ValueError, KeyError, TypeError, RecursionError):
            return None
        return version if isinstance(version, str) else None

    def _inspect(self, service, wanted):
        # Always with a format: a plain `docker inspect` prints the environment, which holds secrets.
        ids = self._ask(self._compose_line("ps", "-aq", service)).split()
        return self._ask(["docker", "inspect", "--format", wanted, *ids]).strip() if len(ids) == 1 else ""

    def _dump(self, old, new):
        script = (self.dir / "predeploy-dump.sh").read_bytes()
        code = self._compose("exec", "-T", "backup", "bash", "-s", "--", old, new,
                             timeout=self.settings.dump_timeout, stdin=script)
        if code is None:
            self._compose("restart", "-t", "10", "backup")  # the dump goes on inside the container otherwise
            raise Later("the database dump took too long, so nothing was changed")
        if code != 0:
            raise Later("the database dump failed, so nothing was changed")

    def _make_room(self):
        self._prune()
        if shutil.disk_usage(self.settings.home).free < self.settings.min_free:
            self._docker("image", "prune", "-af")

    def _prune(self):
        for name, keep in KEEP_VERSIONS.items():
            with self._log() as log:
                self._command(["bash", self.dir / "prune-images.sh", releases.REPOSITORIES[name], str(keep)], 600, log)

    def _keep_app_log(self):
        text = self._ask(self._compose_line("logs", "--no-color", "--no-log-prefix", "--tail", "200", "app"))
        write(self.dir / "failed-app.log", text.encode())

    # --- running programs ---

    def _compose_line(self, *args):
        home = self.settings.home
        return ["docker", "compose", "--project-directory", home, "--env-file", home / ".env", "-p", "quire",
                "-f", self.compose, *args]

    def _compose(self, *args, timeout=600, stdin=b""):
        with self._log() as log:
            return self._command(self._compose_line(*args), timeout, log, stdin=stdin)[0]

    def _docker(self, *args, timeout=600):
        with self._log() as log:
            return self._command(["docker", *args], timeout, log)[0]

    def _ask(self, command):
        code, answer, _ = self._command(command, self.settings.ask_timeout, capture=True)
        return answer if code == 0 else ""

    def _log(self):
        """Docker's own words can hold settings, so they go to a private file and not to the journal."""
        path = self.dir / "docker.log"
        if path.exists() and path.stat().st_size > 1_000_000:
            path.unlink()
        return os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600), "wb")

    def _command(self, command, timeout, log=subprocess.DEVNULL, stdin=b"", capture=False, **environment):
        """Returns (exit code, output, errors). The exit code is None when the program had to be stopped."""
        out = subprocess.PIPE if capture else log
        environment.update(PATH=self.settings.path, HOME=str(Path.home()))
        # Its own process group, so that a timeout also ends what the program started.
        process = subprocess.Popen([str(part) for part in command], stdin=subprocess.PIPE, stdout=out,
                                   stderr=out if capture else log, env=environment, cwd=self.dir,
                                   start_new_session=True)
        try:
            output, errors = process.communicate(stdin, timeout)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.communicate()
            return None, "", ""
        return process.returncode, *((text or b"").decode(errors="replace") for text in (output, errors))

    # --- memory ---

    def _paused(self):
        return (self.dir / "PAUSED").exists()

    def _rules(self):
        """Changes with the updater or its baseline, so that new rules look at a refused release again."""
        found = hashlib.sha256()
        for file in [*sorted(Path(__file__).resolve().parent.glob("*.py")), self.dir / "baseline.json"]:
            found.update(hashlib.sha256(file.read_bytes()).digest())
        return found.hexdigest()

    def _state(self):
        file = self.dir / "state.json"
        return json.loads(file.read_text()) if file.exists() else {}

    def _save(self, **changes):
        state = {k: v for k, v in {**self._state(), **changes}.items() if v is not None}
        write(self.dir / "state.json", (json.dumps(state, indent=2) + "\n").encode())

    def _refuse(self, digest, reason, **more):
        self._save(refused={"digest": digest, "rules": self._rules(), "reason": reason}, **more)

    def _give_up(self, digest, sequence, reason):
        self._refuse(digest, reason, failed_sequence=list(sequence))


def write(path, data, mode=0o600):
    """Replaces a file so that a power cut leaves either the old or the new one."""
    temporary = path.with_name(path.name + ".new")
    with os.fdopen(os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode), "wb") as file:
        os.fchmod(file.fileno(), mode)
        file.write(data)
        file.flush()
        os.fsync(file.fileno())
    os.replace(temporary, path)
    folder = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(folder)
    finally:
        os.close(folder)


def main(argv):
    parser = argparse.ArgumentParser(description="Installs signed Quire releases on the Pi.")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("run", help="install a new release if there is one (cron does this)")
    commands.add_parser("status", help="show what is installed, refused or waiting")
    check = commands.add_parser("check", help="check a release without installing it")
    check.add_argument("tag", nargs="?", default=RELEASE_TAG)
    wanted = parser.parse_args(argv)
    updater = Updater(Settings())
    return updater.check(wanted.tag) if wanted.command == "check" else getattr(updater, wanted.command)()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
