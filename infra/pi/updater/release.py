"""The signed description of one release (release.json), written by make_release.py on GitHub."""
import json
import re
from dataclasses import dataclass

OWNER = "EzraGubbayInc"  # the Pi trusts and downloads only what this owner's repository made; see README.md to change it
REPOSITORIES = {
    "app": f"ghcr.io/{OWNER.lower()}/quire",
    "backup": f"ghcr.io/{OWNER.lower()}/quire-backup",
    "gotenberg": f"ghcr.io/{OWNER.lower()}/quire-gotenberg",
}
HASH = re.compile(r"[0-9a-f]{40}")
IMAGE_DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
VERSION = re.compile(r"([0-9a-f]{12})-[0-9]{1,15}\.[0-9]{1,4}")
KEYS = {"schema", "commit", "version", "sequence", "images", "migrations", "force_dump", "compose"}


class Invalid(Exception):
    """Properly signed or not, this is not a release this updater understands."""


@dataclass(frozen=True)
class Release:
    commit: str
    version: str  # what /api/health reports once this release runs
    sequence: tuple  # (workflow run id, attempt); every release has a higher one than those before it
    images: dict
    migrations: str  # git tree hash of apps/web/drizzle
    force_dump: bool
    compose: dict


def _no_repeats(pairs):
    found = dict(pairs)
    if len(found) != len(pairs):
        raise Invalid("it names a key twice")
    return found


def _text(value, pattern, what):
    if not isinstance(value, str) or not pattern.fullmatch(value):
        raise Invalid(f"its {what} is odd")
    return value


def parse(data):
    try:
        raw = json.loads(data, object_pairs_hook=_no_repeats)
    except (ValueError, RecursionError):
        raise Invalid("it is not JSON") from None
    if not isinstance(raw, dict) or raw.keys() != KEYS:
        raise Invalid("it does not have exactly the expected keys")
    if type(raw["schema"]) is not int or raw["schema"] != 1:
        raise Invalid("its schema is not 1")
    commit = _text(raw["commit"], HASH, "commit")
    version = _text(raw["version"], VERSION, "version")
    if version[:12] != commit[:12]:
        raise Invalid("its version belongs to another commit")
    sequence = raw["sequence"]
    if not isinstance(sequence, list) or len(sequence) != 2 or any(type(n) is not int or n < 1 for n in sequence):
        raise Invalid("its sequence is odd")
    images = raw["images"]
    if not isinstance(images, dict) or images.keys() != REPOSITORIES.keys():
        raise Invalid("it does not name exactly our three images")
    if type(raw["force_dump"]) is not bool or not isinstance(raw["compose"], dict):
        raise Invalid("a part has the wrong type")
    return Release(
        commit=commit,
        version=version,
        sequence=tuple(sequence),
        images={n: f"{REPOSITORIES[n]}@{_text(d, IMAGE_DIGEST, 'image digest')}" for n, d in images.items()},
        migrations=_text(raw["migrations"], HASH, "migrations hash"),
        force_dump=raw["force_dump"],
        compose=raw["compose"],
    )
