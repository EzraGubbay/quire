"""Writes release.json for the `release` job in .github/workflows/deploy.yml. Runs on GitHub, not on the Pi.

Usage: make_release.py <Compose file as JSON> <release.json to write>. The rest comes from the environment.
"""
import copy
import json
import os
import sys
from pathlib import Path

import compose_guard
import release


def _broken_start(compose):
    compose["services"]["app"]["environment"]["DATABASE_URL"] = "postgres://drill@nowhere.invalid:5432/none"


def _extra_rights(compose):
    compose["services"]["app"]["privileged"] = True


# Releases for testing the Pi. The other drills damage the signed files afterwards, in deploy.yml.
DRILLS = {"none": None, "altered": None, "unsigned": None, "broken_start": _broken_start, "extra_rights": _extra_rights}


def make(environment, compose, baseline):
    compose_guard.check(compose, baseline)
    if environment["DRILL"] not in DRILLS:
        raise ValueError("unknown drill")
    compose = copy.deepcopy(compose)
    if change := DRILLS[environment["DRILL"]]:
        change(compose)
    data = json.dumps({
        "schema": 1,
        "commit": environment["COMMIT"],
        "version": environment["VERSION"],
        "sequence": [int(environment["RUN_ID"]), int(environment["RUN_ATTEMPT"])],
        "images": {name: environment[f"{name.upper()}_DIGEST"] for name in release.REPOSITORIES},
        "migrations": environment["MIGRATIONS"],
        "force_dump": environment["FORCE_DUMP"] == "true",
        "compose": compose,
    }, indent=2).encode()
    release.parse(data)  # fail here, not on the Pi
    return data


if __name__ == "__main__":
    source, target = map(Path, sys.argv[1:])
    installed = json.loads((Path(__file__).resolve().parent / "baseline.json").read_text())
    target.write_bytes(make(os.environ, json.loads(source.read_text()), installed))
