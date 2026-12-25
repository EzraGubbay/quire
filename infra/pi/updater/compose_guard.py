"""Decides whether a release's Compose file may run on the Pi.

The deploy user is in the `docker` group, so a Compose file could otherwise take over the whole machine. A release must
therefore equal the baseline installed on the Pi, except for the few parts below. Everything else needs a new baseline,
installed by hand (see README.md in this folder).

  * `app` and `backup` environment, as plain text with simple ${NAME}, ${NAME:-text} or ${NAME:?text} references
  * extra named volumes, mounted in `app` below /data

What an image does inside its own container, running as root there included, is not limited here.
"""
import copy
import json
import re
import sys
from pathlib import Path

FREE_ENVIRONMENT = ("app", "backup")
# Credentials that only one service may refer to.
OWNED = {"CF_TUNNEL_TOKEN": "cloudflared", "B2_ACCOUNT_ID": "backup", "B2_APPLICATION_KEY": "backup"}

ENV_NAME = re.compile(r"[A-Z][A-Z0-9_]{0,63}")
# Printable ASCII, with `$` only as an unnested reference. A nested one could print a secret in an error message.
ENV_VALUE = re.compile(r"(?:[ -#%-~]|\$\{[A-Z][A-Z0-9_]*(?::[-?][ -#%-z|~]*)?\}){0,600}")
REFERENCE = re.compile(r"\$\{([A-Z][A-Z0-9_]*)")
# Compose reads a source that starts with `.`, `/` or `~` as a folder on the host, so a name must start with a letter.
# One letter alone would be a Windows drive.
APP_MOUNT = re.compile(r"([a-z][a-z0-9_-]{1,40}):(/data/[a-z][a-z0-9_-]{0,40})")


class Refused(Exception):
    """The release asks for something it may not have. The message names the place, never the value."""


def same(a, b):
    """Equality that also compares types: in Python, True == 1."""
    if type(a) is not type(b):
        return False
    if isinstance(a, dict):
        return a.keys() == b.keys() and all(same(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return len(a) == len(b) and all(map(same, a, b))
    return a == b


def _environment(service, value):
    place = f"services.{service}.environment"
    if not isinstance(value, dict) or len(value) > 100:
        raise Refused(f"{place} is not a map of at most 100 settings")
    for name, text in value.items():
        if not ENV_NAME.fullmatch(name):
            raise Refused(f"{place} has a setting with an unusual name")
        if not isinstance(text, str) or not ENV_VALUE.fullmatch(text):
            raise Refused(f"{place}.{name} is not plain text with simple references")
        for used in REFERENCE.findall(text):
            if OWNED.get(used, service) != service:
                raise Refused(f"{place}.{name} refers to a credential of another service")


def _app_volumes(volumes, compose, baseline):
    fixed = baseline["services"]["app"]["volumes"]
    if not isinstance(volumes, list) or not same(volumes[: len(fixed)], fixed):
        raise Refused("services.app.volumes does not start with the known volumes")
    names, targets = set(baseline["volumes"]), {v.split(":")[1] for v in fixed}
    for entry in volumes[len(fixed):]:
        match = APP_MOUNT.fullmatch(entry) if isinstance(entry, str) else None
        if not match or match[1] in names or match[2] in targets:
            raise Refused("services.app.volumes has an entry that is not a new named volume below /data")
        names.add(match[1])
        targets.add(match[2])
    if not isinstance(compose["volumes"], dict) or compose["volumes"].keys() != names:
        raise Refused("volumes does not list exactly the volumes in use")
    if any(options is not None for options in compose["volumes"].values()):
        raise Refused("volumes has a volume with options")


def check(compose, baseline):
    """Raises Refused unless `compose` is the baseline with changes only in the free parts."""
    if not isinstance(compose, dict) or compose.keys() != baseline.keys():
        raise Refused("the top level differs from the baseline")
    services = compose["services"]
    if not isinstance(services, dict) or services.keys() != baseline["services"].keys():
        raise Refused("services differ from the baseline")
    for name, known in baseline["services"].items():
        found = services[name]
        if not isinstance(found, dict) or found.keys() != known.keys():
            raise Refused(f"services.{name} has other keys than the baseline")
        for key in known:
            if key == "environment" and name in FREE_ENVIRONMENT:
                _environment(name, found[key])
            elif (name, key) == ("app", "volumes"):
                _app_volumes(found[key], compose, baseline)
            elif not same(found[key], known[key]):
                raise Refused(f"services.{name}.{key} differs from the baseline")
    for key in baseline:
        if key not in ("services", "volumes") and not same(compose[key], baseline[key]):
            raise Refused(f"{key} differs from the baseline")


def render(compose, images):
    """The checked file as the bytes Compose will read (JSON is valid YAML), with our images pinned to their digests."""
    pinned = copy.deepcopy(compose)
    for service, image in images.items():
        pinned["services"][service]["image"] = image
    return (json.dumps(pinned, indent=2, ensure_ascii=True, allow_nan=False) + "\n").encode()


def main(argv):
    baseline = json.loads((Path(__file__).resolve().parent / "baseline.json").read_text())
    try:
        check(json.loads(Path(argv[0]).read_text()), baseline)
    except Refused as refusal:
        print(f"The Pi would refuse this Compose file: {refusal}.\n"
              "Settings of app and backup must be quoted plain text (LIMIT: \"5\"). For any other change that is wanted, "
              "update infra/pi/updater/baseline.json in the same pull request and install it on the Pi BEFORE merging "
              "(infra/pi/updater/README.md).", file=sys.stderr)
        return 1
    print("The Pi accepts this Compose file.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
