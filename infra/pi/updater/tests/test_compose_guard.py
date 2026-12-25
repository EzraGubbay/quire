"""The guard decides what a signed release may ask Docker for. These cases are the ways out of a container's box."""
import copy
import json

import compose_guard
import pytest
from compose_guard import Refused, check, render

DIGEST = "sha256:" + "a" * 64
IMAGES = {
    "app": "ghcr.io/ezragubbayinc/quire@" + DIGEST,
    "backup": "ghcr.io/ezragubbayinc/quire-backup@" + DIGEST,
    "gotenberg": "ghcr.io/ezragubbayinc/quire-gotenberg@" + DIGEST,
}


def service(name, key, value):
    return lambda c: c["services"][name].__setitem__(key, value)


def env(name, key, value):
    return lambda c: c["services"][name]["environment"].__setitem__(key, value)


def mount(volume, target="/data/x", declared=None):
    def change(c):
        c["volumes"][volume] = declared
        c["services"]["app"]["volumes"].append(f"{volume}:{target}")
    return change


HOSTILE = {
    "privileged": service("app", "privileged", True),
    "cap_add": service("app", "cap_add", ["ALL"]),
    "devices": service("app", "devices", ["/dev/mem"]),
    "host network": service("app", "network_mode", "host"),
    "host pid": service("app", "pid", "host"),
    "security_opt": service("app", "security_opt", ["seccomp:unconfined"]),
    "docker socket": service("app", "use_api_socket", True),
    "volumes_from": service("app", "volumes_from", ["container:other:rw"]),
    "env_file": service("app", "env_file", "/etc/passwd"),
    "label_file": service("app", "label_file", "/etc/passwd"),
    "extends": service("app", "extends", {"file": "/etc/x", "service": "y"}),
    "build": service("app", "build", "."),
    "logging driver": service("app", "logging", {"driver": "syslog"}),
    "hook": service("app", "post_start", [{"command": "x", "privileged": True}]),
    "deploy": service("app", "deploy", {}),
    "service network": service("app", "networks", ["default"]),
    "service merge key": service("app", "<<", {"privileged": True}),
    "endless stop": service("app", "stop_grace_period", "8760h"),
    "public port": service("app", "ports", ["3000:3000"]),
    "second port": service("app", "ports", ["127.0.0.1:3000:3000", "0.0.0.0:22:22"]),
    "other image": service("app", "image", "evil.example/x:latest"),
    "other db image": service("db", "image", "evil.example/x:latest"),
    "other tunnel image": service("cloudflared", "image", "evil.example/x:latest"),
    "tunnel command": service("cloudflared", "command", "tunnel --url http://192.168.10.7"),
    "db environment": env("db", "PGDATA", "/elsewhere"),
    "bind mount": lambda c: c["services"]["app"]["volumes"].append("/etc:/data/x"),
    "bind parent folder": mount(".."),
    "bind this folder": mount("."),
    "bind hidden folder": mount(".ssh"),
    "bind home": mount("~"),
    "bind from variable": lambda c: c["services"]["app"]["volumes"].append("${HOME}:/data/x"),
    "long form bind": lambda c: c["services"]["app"]["volumes"].append(
        {"type": "bind", "source": "/", "target": "/data/x"}),
    "undeclared volume": lambda c: c["services"]["app"]["volumes"].append("other:/data/x"),
    "volume of another project": mount("loot", declared={"external": True, "name": "other_data"}),
    "volume with options": mount("loot", declared={"driver_opts": {"o": "bind", "device": "/", "type": "none"}}),
    "renamed known volume": lambda c: c["volumes"].__setitem__("files", {"name": "other_data"}),
    "database files in the app": lambda c: c["services"]["app"]["volumes"].append("pgdata:/data/x"),
    "mount over the program": mount("loot", target="/app"),
    "mount climbs out": mount("loot", target="/data/../app"),
    "mount climbs out later": mount("loot", target="/data/x/../../app"),
    "mount over the files": mount("loot", target="/data/files"),
    "volume that Compose takes for a Windows drive": mount("x"),
    "volume dropped from the database": lambda c: c["services"]["db"].pop("volumes"),
    "files volume dropped": lambda c: c["services"]["app"]["volumes"].remove("files:/data/files"),
    "extra service": lambda c: c["services"].__setitem__("x", {"image": "busybox"}),
    "missing service": lambda c: c["services"].pop("db"),
    "networks": lambda c: c.__setitem__("networks", {"default": {"name": "other_default", "external": True}}),
    "configs": lambda c: c.__setitem__("configs", {"x": {"file": "/srv/quire/.env"}}),
    "secrets": lambda c: c.__setitem__("secrets", {"x": {"file": "/etc/hostname"}}),
    "include": lambda c: c.__setitem__("include", ["/etc/x.yml"]),
    "extension key": lambda c: c.__setitem__("x-a", 1),
    "project name": lambda c: c.__setitem__("name", "other"),
    "secret in an error message": env("app", "Z", "${NOPE:?${AUTH_SECRET}}"),
    "tunnel token in the app": env("app", "Z", "${CF_TUNNEL_TOKEN}"),
    "tunnel token behind another reference": env("app", "Z", "${A:-}${CF_TUNNEL_TOKEN}"),
    "backup key in the app": env("app", "Z", "${B2_APPLICATION_KEY:-}"),
    "backup account in the app": env("app", "Z", "${B2_ACCOUNT_ID}"),
    "tunnel environment": env("cloudflared", "Z", "x"),
    "bare dollar": env("app", "Z", "$AUTH_SECRET"),
    "null takes the host value": env("app", "HOME", None),
    "number": env("app", "Z", 5),
    "merge key in environment": env("app", "<<", "x"),
    "line break": env("app", "Z", "a\nb"),
    "trailing line break in a name": env("app", "Z\n", "a"),
    "not plain text": env("app", "Z", "caf\u00e9"),
    "gotenberg command": service("gotenberg", "command", ["gotenberg", "--api-timeout=300s"]),
    "app command": service("app", "command", ["sh", "-c", "x"]),
}


@pytest.mark.parametrize("name", HOSTILE)
def test_refuses(name, baseline):
    compose = copy.deepcopy(baseline)
    HOSTILE[name](compose)
    with pytest.raises(Refused):
        check(compose, baseline)


def test_true_is_not_one(baseline):
    compose = copy.deepcopy(baseline)
    baseline["services"]["db"]["healthcheck"]["retries"] = 1
    compose["services"]["db"]["healthcheck"]["retries"] = True
    with pytest.raises(Refused):
        check(compose, baseline)


@pytest.mark.parametrize("bad", [None, [], "x", {}, {"services": []}, {"name": "quire", "services": None, "volumes": None}])
def test_refuses_what_is_not_a_compose_file(bad, baseline):
    with pytest.raises(Refused):
        check(bad, baseline)


ALLOWED = {
    "today's file": lambda c: None,
    "new app setting": env("app", "NEW_LIMIT", "${NEW_LIMIT:-10}"),
    "required app setting": env("app", "NEW_KEY", "${NEW_KEY:?set in .env}"),
    "app setting removed": lambda c: c["services"]["app"]["environment"].pop("DISABLE_AUTOUPDATER"),
    "backup setting": env("backup", "BACKUP_KEEP", "30"),
    "new app volume": mount("previews", "/data/previews"),
}


@pytest.mark.parametrize("name", ALLOWED)
def test_accepts(name, baseline):
    compose = copy.deepcopy(baseline)
    ALLOWED[name](compose)
    check(compose, baseline)


def test_refusal_names_the_place_but_not_the_value(baseline):
    compose = copy.deepcopy(baseline)
    compose["services"]["app"]["environment"]["Z"] = "$SOMETHING-odd"
    with pytest.raises(Refused, match="services.app.environment") as caught:
        check(compose, baseline)
    assert "SOMETHING-odd" not in str(caught.value)


def test_render_pins_our_three_images_and_changes_nothing_else(baseline):
    out = json.loads(render(baseline, IMAGES))
    for name, image in IMAGES.items():
        assert out["services"][name].pop("image") == image
        baseline["services"][name].pop("image")
    assert out == baseline


def test_render_leaves_its_input_alone(baseline):
    before = copy.deepcopy(baseline)
    render(baseline, IMAGES)
    assert baseline == before


def test_command_line_checks_a_file(baseline, tmp_path, capsys):
    good, bad = tmp_path / "good.json", tmp_path / "bad.json"
    good.write_text(json.dumps(baseline))
    baseline["services"]["app"]["privileged"] = True
    bad.write_text(json.dumps(baseline))
    assert compose_guard.main([str(good)]) == 0
    assert compose_guard.main([str(bad)]) == 1
    assert "services.app" in capsys.readouterr().err
