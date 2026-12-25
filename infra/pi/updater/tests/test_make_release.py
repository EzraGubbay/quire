import json
import subprocess
import sys
from pathlib import Path

import compose_guard
import make_release
import pytest
import release

ENVIRONMENT = {
    "COMMIT": "0123456789abcdef0123456789abcdef01234567",
    "VERSION": "0123456789ab-51066346879.1",
    "RUN_ID": "51066346879",
    "RUN_ATTEMPT": "2",
    "APP_DIGEST": "sha256:" + "a" * 64,
    "BACKUP_DIGEST": "sha256:" + "b" * 64,
    "GOTENBERG_DIGEST": "sha256:" + "c" * 64,
    "MIGRATIONS": "89abcdef0123456789abcdef0123456789abcdef",
    "FORCE_DUMP": "false",
    "DRILL": "none",
}


def make(baseline, **changes):
    return release.parse(make_release.make({**ENVIRONMENT, **changes}, baseline, baseline))


def test_the_updater_reads_what_was_made(baseline):
    made = make(baseline)
    assert made.commit == ENVIRONMENT["COMMIT"]
    assert made.version == ENVIRONMENT["VERSION"]
    assert made.sequence == (51066346879, 2)
    assert made.images["gotenberg"] == "ghcr.io/ezragubbayinc/quire-gotenberg@sha256:" + "c" * 64
    assert made.migrations == ENVIRONMENT["MIGRATIONS"]
    assert made.force_dump is False
    assert made.compose == baseline


def test_forced_dump(baseline):
    assert make(baseline, FORCE_DUMP="true").force_dump is True


@pytest.mark.parametrize("name", [name for name in ENVIRONMENT if name not in ("FORCE_DUMP", "DRILL")])
def test_an_empty_value_fails_here_and_not_on_the_pi(baseline, name):
    with pytest.raises((release.Invalid, ValueError)):
        make_release.make({**ENVIRONMENT, name: ""}, baseline, baseline)


def test_a_compose_file_the_pi_would_refuse_fails_here(baseline):
    compose = {**baseline, "networks": {}}
    with pytest.raises(compose_guard.Refused):
        make_release.make(ENVIRONMENT, compose, baseline)


def test_drill_broken_start_passes_every_check(baseline):
    made = make(baseline, DRILL="broken_start")
    compose_guard.check(made.compose, baseline)
    assert "nowhere" in made.compose["services"]["app"]["environment"]["DATABASE_URL"]


def test_drill_extra_rights_is_what_the_guard_refuses(baseline):
    with pytest.raises(compose_guard.Refused):
        compose_guard.check(make(baseline, DRILL="extra_rights").compose, baseline)


def test_unknown_drill(baseline):
    with pytest.raises(ValueError):
        make(baseline, DRILL="typo")


def test_command_line(baseline, tmp_path):
    folder = Path(make_release.__file__).parent
    (tmp_path / "compose.json").write_text(json.dumps(baseline))
    subprocess.run([sys.executable, folder / "make_release.py", "compose.json", "release.json"], cwd=tmp_path,
                   env=ENVIRONMENT, check=True)
    assert release.parse((tmp_path / "release.json").read_bytes()).compose == baseline
