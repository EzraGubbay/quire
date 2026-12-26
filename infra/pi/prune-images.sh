#!/usr/bin/env bash
# Keeps the newest versions of the Quire app image (default 5: the running one and the four before it) and removes the
# older ones, so a busy day of deploys cannot fill the SD card. Never removes an image that a container uses. Then
# removes untagged leftovers of the other images. Images of other projects are left alone.
# Usage: prune-images.sh <app image repository> [versions to keep]
set -euo pipefail
repo=${1:?usage: prune-images.sh <app image repository> [versions to keep]}
keep=${2:-5}
[[ "$keep" =~ ^[1-9][0-9]*$ ]] || { echo "prune-images: versions to keep must be 1 or more" >&2; exit 2; }

images=$(docker image ls "$repo" --no-trunc --format '{{.ID}} {{.Repository}}:{{.Tag}}')
in_use=$(docker ps -aq | xargs -r docker inspect --format '{{.Image}} {{.Config.Image}}')
protected=$(tr ' ' '\n' <<<"$in_use")

if [ -n "$images" ]; then
  # One line per version, newest first. Several tags can name one version.
  versions=$(cut -d' ' -f1 <<<"$images" | sort -u | xargs docker image inspect --format '{{.Created}} {{.ID}}' |
    sort -r | cut -d' ' -f2)
  old=$(tail -n "+$((keep + 1))" <<<"$versions")
  while read -r id ref; do
    grep -qxF "$id" <<<"$old" || continue
    if grep -qxF -e "$id" -e "$ref" <<<"$protected"; then echo "kept (in use): $ref"; continue; fi
    case "$ref" in *'<none>'*) ref=$id ;; esac
    docker image rm "$ref" >/dev/null && echo "removed: $ref" || echo "could not remove: $ref"
  done <<<"$images"
fi
docker image prune -f
