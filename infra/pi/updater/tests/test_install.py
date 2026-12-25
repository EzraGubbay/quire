"""install.sh with stand-ins for curl, sha256sum and crontab."""
import os
import stat
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parent.parent / "install.sh"
PROGRAM = ["quire_update.py", "registry.py", "release.py", "compose_guard.py", "baseline.json",
           "predeploy-dump.sh", "prune-images.sh"]


class Machine:
    def __init__(self, tmp):
        self.home, self.bin, self.table = tmp / "quire", tmp / "bin", tmp / "crontab"
        self.updater = self.home / "updater"
        self.home.mkdir()
        self.bin.mkdir()
        (self.home / ".env").write_text("AUTH_SECRET=x\n")
        self.table.write_text("# keep me\n5 5 * * * /other/job\n")
        self.stub("curl", 'while [ "$1" != -o ]; do shift; done; echo "#!/bin/sh" > "$2"')
        self.stub("sha256sum", "cat > /dev/null; exit ${WRONG_HASH:-0}")
        self.stub("crontab", f'if [ "$1" = -l ]; then cat {self.table}; else cat > {self.table}; fi')
        same = f"os.path.samestat(os.fstat(9), os.stat('{self.updater}/lock'))"
        self.stub("flock", f'[ "${{*: -1}}" = 9 ] && {sys.executable} -c "import os, sys; sys.exit(not {same})"')

    def stub(self, name, body):
        (self.bin / name).write_text(f"#!/bin/bash\n{body}\n")
        (self.bin / name).chmod(0o755)

    def install(self, **environment):
        return subprocess.run(["bash", SCRIPT], capture_output=True, text=True, env={
            "PATH": f"{self.bin}:{os.environ['PATH']}", "QUIRE_DIR": str(self.home), "HOME": str(self.home),
            **environment})


@pytest.fixture
def machine(tmp_path):
    return Machine(tmp_path)


def test_first_install_is_complete_private_and_paused(machine):
    done = machine.install()
    assert done.returncode == 0, done.stderr
    for name in [*PROGRAM, "bin/cosign", "PAUSED"]:
        assert (machine.updater / name).exists(), name
    assert stat.S_IMODE(machine.updater.stat().st_mode) == 0o700
    assert os.access(machine.updater / "bin/cosign", os.X_OK)
    assert not (machine.updater / "make_release.py").exists()


def test_adds_one_cron_line_and_keeps_the_others(machine):
    machine.install()
    machine.install()
    lines = machine.table.read_text().splitlines()
    assert lines[:2] == ["# keep me", "5 5 * * * /other/job"]
    assert lines[2:] == [f"*/2 * * * * /usr/bin/python3 {machine.updater}/quire_update.py run 2>&1 "
                         "| /usr/bin/systemd-cat -t quire-update"]


def test_works_without_an_existing_crontab(machine):
    machine.stub("crontab", f'if [ "$1" = -l ]; then echo "no crontab" >&2; exit 1; else cat > {machine.table}; fi')
    assert machine.install().returncode == 0
    assert len(machine.table.read_text().splitlines()) == 1


def test_an_update_does_not_pause_or_forget(machine):
    machine.install()
    (machine.updater / "PAUSED").unlink()
    (machine.updater / "state.json").write_text("{}")
    assert machine.install().returncode == 0
    assert not (machine.updater / "PAUSED").exists()
    assert (machine.updater / "state.json").read_text() == "{}"


def test_a_cosign_with_another_hash_is_not_installed(machine):
    done = machine.install(WRONG_HASH="1")
    assert done.returncode != 0
    assert not (machine.updater / "bin/cosign").exists()
    assert "quire_update" not in machine.table.read_text()


def test_waits_for_a_running_deploy(machine):
    machine.stub("flock", "exit 1")
    assert machine.install().returncode != 0
    assert not (machine.updater / "quire_update.py").exists()
