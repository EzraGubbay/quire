import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).parent.parent / "set_credential.py"
OLD = "POSTGRES_PASSWORD=keep=me\nQUIRE_RESEARCH_API_KEY=qk_r_old\nQUIRE_IMAGE=x\n"
KEY = "qk_r_" + "A1_-" * 12


@pytest.fixture
def env(tmp_path):
    path = tmp_path / ".env"
    path.write_text(OLD)
    path.chmod(0o600)
    (tmp_path / "updater").mkdir()
    return path


def put(env, name, value, home=None, options=()):
    return subprocess.run([sys.executable, SCRIPT, *options, name], input=value, capture_output=True, text=True,
                          env={**os.environ, "QUIRE_DIR": str(home or env.parent)}, timeout=30)


def test_replaces_one_line_and_leaves_the_rest(env):
    done = put(env, "QUIRE_RESEARCH_API_KEY", KEY + "\n")
    assert done.returncode == 0, done.stderr
    assert env.read_text() == f"POSTGRES_PASSWORD=keep=me\nQUIRE_IMAGE=x\nQUIRE_RESEARCH_API_KEY={KEY}\n"
    assert stat.S_IMODE(env.stat().st_mode) == 0o600
    assert sorted(p.name for p in env.parent.iterdir()) == [".env", "updater"]


def test_never_shows_the_value(env):
    for value in (KEY, "wrong " + KEY):
        done = put(env, "QUIRE_RESEARCH_API_KEY", value)
        assert KEY not in done.stdout + done.stderr


def test_adds_a_line_that_was_not_there(env):
    assert put(env, "FCM_SERVICE_ACCOUNT_JSON_BASE64", "eyJhIjoxfQ==").returncode == 0
    assert env.read_text() == OLD + "FCM_SERVICE_ACCOUNT_JSON_BASE64=eyJhIjoxfQ==\n"


def test_joins_base64_that_was_wrapped_over_several_lines(env):
    assert put(env, "FCM_SERVICE_ACCOUNT_JSON_BASE64", "eyJh\nIjox\r\nfQ==\n").returncode == 0
    assert env.read_text().endswith("FCM_SERVICE_ACCOUNT_JSON_BASE64=eyJhIjoxfQ==\n")


@pytest.mark.parametrize("name, value", [
    ("QUIRE_RESEARCH_API_KEY", "qk_r_short"),
    ("QUIRE_RESEARCH_API_KEY", "qk_rl_" + "a" * 48),
    ("QUIRE_RESEARCH_LIMITED_KEY", KEY),
    ("QUIRE_RESEARCH_LIMITED_PROJECTS", "not-a-project"),
    ("FCM_SERVICE_ACCOUNT_JSON_BASE64", "$(id)"),
    ("DRIVE_SERVICE_ACCOUNT_JSON_BASE64", "{}"),
    ("QUIRE_RESEARCH_API_KEY", ""),
])
def test_refuses_a_value_of_the_wrong_kind(env, name, value):
    done = put(env, name, value)
    assert done.returncode == 1
    assert name in done.stderr
    assert env.read_text() == OLD


@pytest.mark.parametrize("name", ["POSTGRES_PASSWORD", "QUIRE_IMAGE", "NOPE", ""])
def test_refuses_other_names(env, name):
    assert put(env, name, "x" * 60).returncode != 0
    assert env.read_text() == OLD


def test_limited_projects(env):
    ids = "0f0e0d0c-0b0a-4908-8706-050403020100,1f0e0d0c-0b0a-4908-8706-050403020100"
    assert put(env, "QUIRE_RESEARCH_LIMITED_PROJECTS", ids).returncode == 0
    assert env.read_text() == OLD + f"QUIRE_RESEARCH_LIMITED_PROJECTS={ids}\n"


def test_a_missing_env_file_is_not_created(env, tmp_path):
    other = tmp_path / "other"
    other.mkdir()
    assert put(env, "QUIRE_RESEARCH_API_KEY", KEY, home=other).returncode == 1
    assert not (other / ".env").exists()


def test_remove_drops_one_line_and_leaves_the_rest(env):
    done = put(env, "QUIRE_RESEARCH_API_KEY", "", options=["--remove"])
    assert done.returncode == 0, done.stderr
    assert env.read_text() == "POSTGRES_PASSWORD=keep=me\nQUIRE_IMAGE=x\n"
    assert stat.S_IMODE(env.stat().st_mode) == 0o600


@pytest.mark.parametrize("name", ["POSTGRES_PASSWORD", "FCM_SERVICE_ACCOUNT_JSON_BASE64"])
def test_remove_refuses_other_names_and_says_when_there_is_nothing_to_remove(env, name):
    done = put(env, name, "", options=["--remove"])
    assert done.returncode == 1
    assert name == "POSTGRES_PASSWORD" or f"{name} is not set" in done.stderr
    assert env.read_text() == OLD


def test_remove_does_not_wait_for_a_value(env):
    command = [sys.executable, SCRIPT, "--remove", "QUIRE_RESEARCH_API_KEY"]
    process = subprocess.Popen(command, stdin=subprocess.PIPE, env={**os.environ, "QUIRE_DIR": str(env.parent)})
    try:
        assert process.wait(timeout=20) == 0
    finally:
        process.kill()
        process.stdin.close()
