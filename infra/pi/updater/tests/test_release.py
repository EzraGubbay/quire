import json
import subprocess
import sys
from pathlib import Path

import pytest
import release
from release import Invalid, parse

GOOD = {
    "schema": 1,
    "commit": "0123456789abcdef0123456789abcdef01234567",
    "version": "0123456789ab-51066346879.1",
    "sequence": [51066346879, 1],
    "images": {name: "sha256:" + c * 64 for name, c in (("app", "a"), ("backup", "b"), ("gotenberg", "c"))},
    "migrations": "89abcdef0123456789abcdef0123456789abcdef",
    "force_dump": False,
    "compose": {"name": "quire"},
}


def encode(value):
    return json.dumps(value).encode()


def test_reads_a_release():
    release = parse(encode(GOOD))
    assert release.commit == GOOD["commit"]
    assert release.version == GOOD["version"]
    assert release.sequence == (51066346879, 1)
    assert release.migrations == GOOD["migrations"]
    assert release.force_dump is False
    assert release.compose == {"name": "quire"}
    assert release.images == {
        "app": "ghcr.io/ezragubbayinc/quire@sha256:" + "a" * 64,
        "backup": "ghcr.io/ezragubbayinc/quire-backup@sha256:" + "b" * 64,
        "gotenberg": "ghcr.io/ezragubbayinc/quire-gotenberg@sha256:" + "c" * 64,
    }


@pytest.mark.parametrize("change", [
    {"schema": 2}, {"schema": True}, {"extra": 1},
    {"commit": "main"}, {"commit": GOOD["commit"] + "\n"}, {"commit": 1},
    {"version": "../x"}, {"version": "0123456789ab"}, {"version": "ffffffffffff-1.1"}, {"version": None},
    {"sequence": [1]}, {"sequence": [1, 2, 3]}, {"sequence": ["1", 1]}, {"sequence": [True, 1]},
    {"sequence": [0, 1]}, {"sequence": [1.5, 1]}, {"sequence": 5},
    {"images": {}}, {"images": {**GOOD["images"], "db": "sha256:" + "a" * 64}},
    {"images": {**GOOD["images"], "app": "evil.example/x@sha256:" + "a" * 64}},
    {"images": {**GOOD["images"], "app": "sha256:" + "a" * 64 + "\n"}}, {"images": None},
    {"migrations": "x"}, {"migrations": None}, {"force_dump": 1}, {"force_dump": "false"},
    {"compose": []}, {"compose": None},
])
def test_refuses(change):
    with pytest.raises(Invalid):
        parse(encode({**GOOD, **change}))


@pytest.mark.parametrize("key", GOOD)
def test_refuses_a_missing_part(key):
    with pytest.raises(Invalid):
        parse(encode({k: v for k, v in GOOD.items() if k != key}))


@pytest.mark.parametrize("data", [b"", b"[]", b"null", b"\xff", b"{", b'{"schema": NaN}', b"[" * 100_000])
def test_refuses_what_is_not_a_json_object(data):
    with pytest.raises(Invalid):
        parse(data)


def test_refuses_a_repeated_key_anywhere():
    text = encode(GOOD).decode()
    with pytest.raises(Invalid, match="twice"):
        parse(text.replace('{"name": "quire"}', '{"name": "quire", "name": "other"}').encode())


def test_every_address_and_the_signer_follow_the_owner(tmp_path):
    for file in Path(release.__file__).parent.glob("*.py"):
        (tmp_path / file.name).write_text(file.read_text().replace(f'OWNER = "{release.OWNER}"', 'OWNER = "SomeOrg"'))
    show = "import quire_update as q, release as r; print(q.SIGNER, q.RELEASE_REPOSITORY, r.REPOSITORIES)"
    said = subprocess.run([sys.executable, "-c", show], cwd=tmp_path, capture_output=True, text=True, check=True).stdout
    assert release.OWNER.lower() not in said.lower()
    assert "https://github.com/SomeOrg/quire/.github/workflows/deploy.yml@refs/heads/main" in said
    assert "ghcr.io/someorg/quire-backup" in said
