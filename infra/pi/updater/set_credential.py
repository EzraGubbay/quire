#!/usr/bin/env python3
"""Puts one credential into /srv/quire/.env on the Pi. The value comes from standard input and is never shown.

    pbpaste | ssh researchpi 'python3 /srv/quire/updater/set_credential.py QUIRE_RESEARCH_API_KEY'
    ssh researchpi 'cd /srv/quire && docker compose up -d'
"""
import fcntl
import os
import re
import sys
import tempfile
from pathlib import Path

UUID = r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
BASE64 = r"[A-Za-z0-9+/_=-]{8,}"
KINDS = {
    "FCM_SERVICE_ACCOUNT_JSON_BASE64": BASE64,
    "DRIVE_SERVICE_ACCOUNT_JSON_BASE64": BASE64,
    "QUIRE_DRIVE_INBOX_FOLDER_ID": r"[A-Za-z0-9_-]{10,200}",
    "QUIRE_RESEARCH_API_KEY": r"qk_r_[A-Za-z0-9_-]{40,}",
    "QUIRE_RESEARCH_LIMITED_KEY": r"qk_rl_[A-Za-z0-9_-]{40,}",
    "QUIRE_RESEARCH_LIMITED_PROJECTS": rf"{UUID}(?:,{UUID})*",
}


def replace_line(env, name, value):
    """Writes a new file next to the old one and swaps them, so that .env is always complete."""
    kept = [line for line in env.read_text().splitlines() if not line.startswith(f"{name}=")]
    handle, new = tempfile.mkstemp(prefix=".env.", dir=env.parent)  # readable by its owner only
    try:
        with os.fdopen(handle, "w") as file:
            file.write("\n".join([*kept, f"{name}={value}"]) + "\n")
            os.fchmod(file.fileno(), env.stat().st_mode & 0o777)
            file.flush()
            os.fsync(file.fileno())
        os.replace(new, env)
    except BaseException:
        os.unlink(new)
        raise


def main(arguments):
    if len(arguments) != 1 or arguments[0] not in KINDS:
        sys.exit("usage: set_credential.py NAME < value, where NAME is one of: " + ", ".join(KINDS))
    name = arguments[0]
    env = Path(os.environ.get("QUIRE_DIR", "/srv/quire")) / ".env"
    if not env.is_file():
        sys.exit(f"{env} is missing (see infra/.env.example)")
    value = "".join(sys.stdin.read().split())
    if not re.fullmatch(KINDS[name], value):
        sys.exit(f"This is not a valid {name}. Nothing was changed, and the value is not shown.")
    with open(env.parent / "updater" / "lock", "a") as lock:  # a deploy reads this file
        fcntl.flock(lock, fcntl.LOCK_EX)
        replace_line(env, name, value)
    print(f"{name} is written. It takes effect with: cd {env.parent} && docker compose up -d")


if __name__ == "__main__":
    main(sys.argv[1:])
