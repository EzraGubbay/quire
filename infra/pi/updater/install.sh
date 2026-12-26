#!/usr/bin/env bash
# Installs or updates the Quire updater on the Pi, without sudo. See README.md in this folder.
# A release never changes the updater; only this script does. A first install starts paused.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
home=${QUIRE_DIR:-/srv/quire}
updater=$home/updater
test -f "$home/.env" || { echo "$home/.env is missing (see infra/.env.example)" >&2; exit 1; }

umask 077
first=no
[ -d "$updater" ] || first=yes
mkdir -p "$updater/bin"
[ "$first" = no ] || touch "$updater/PAUSED"
exec 9>>"$updater/lock"
flock -w 900 9 || { echo "a deploy is still running; try again later" >&2; exit 1; }

"$here/get-cosign.sh" "$updater/bin/cosign"
for file in "$here"/{quire_update.py,registry.py,release.py,compose_guard.py,set_credential.py,baseline.json} \
  "$here/../prune-images.sh" "$here/../../backup/predeploy-dump.sh"; do
  cp "$file" "$updater/.new"
  mv "$updater/.new" "$updater/$(basename "$file")"
done

line="*/2 * * * * /usr/bin/python3 $updater/quire_update.py run 2>&1 | /usr/bin/systemd-cat -t quire-update"
table=$(crontab -l 2>/dev/null || true)
grep -qxF "$line" <<<"$table" || printf '%s\n' "${table:+$table
}$line" | crontab -
echo "Installed in $updater. $([ -e "$updater/PAUSED" ] && echo 'It is PAUSED: it checks releases but installs none.' || echo 'It is active.')"
