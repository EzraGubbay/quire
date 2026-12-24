#!/usr/bin/env bash
# Tests prune-images.sh against a stub `docker`, so it needs no Docker and removes nothing real.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
fail() { echo "prune-images.test: FAIL: $1" >&2; cat "$tmp/calls" >&2; exit 1; }
repo=ghcr.io/example/quire

mkdir "$tmp/bin"
# images: "<created> <id> <tag>" per line, in no useful order. containers: "<image id> <image ref>" per line.
cat >"$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
case "$1 $2" in
  'image ls') [ "$3" = "$REPO" ] && awk -v r="$REPO" '{print $2, r ":" $3}' "$STATE/images" ;;
  'image inspect') shift 4; for id in "$@"; do awk -v i="$id" '$2 == i {print $1, $2; exit}' "$STATE/images"; done ;;
  'image rm') echo "rm $3" >>"$STATE/calls"; [ "$3" != "${FAIL_REF:-}" ] ;;
  'image prune') echo "prune ${*:3}" >>"$STATE/calls" ;;
  'ps -aq') awk '{print "c" NR}' "$STATE/containers" ;;
  'inspect --format') cat "$STATE/containers" ;;
  *) echo "unexpected: docker $*" >>"$STATE/calls"; exit 1 ;;
esac
STUB
chmod +x "$tmp/bin/docker"
export STATE=$tmp REPO=$repo QUIRE_DIR=$tmp/quire
run() { : >"$tmp/calls"; PATH="$tmp/bin:$PATH" bash "$here/prune-images.sh" "$@" >"$tmp/out"; }
removed() { sed -n 's/^rm //p' "$tmp/calls" | sort | tr '\n' ' '; }
expect() { [ "$(removed)" = "$1" ] || fail "$2: removed '$(removed)', expected '$1'"; }

mkdir "$QUIRE_DIR"
cat >"$tmp/images" <<'IMAGES'
2026-01-03T10:00:00Z sha256:c v3
2026-01-07T10:00:00.5Z sha256:g v7
2026-01-01T10:00:00Z sha256:a v1
2026-01-05T10:00:00Z sha256:e v5
2026-01-02T10:00:00Z sha256:b <none>
2026-01-06T10:00:00Z sha256:f v6
2026-01-04T10:00:00Z sha256:d v4
IMAGES
echo "sha256:g $repo:v7" >"$tmp/containers"
echo "QUIRE_IMAGE=$repo:v7" >"$QUIRE_DIR/.env"
echo "$repo:v6" >"$QUIRE_DIR/.previous_image"

run "$repo"
expect "$repo:v1 sha256:b " 'keeps the newest five by default'
grep -qx 'prune -f' "$tmp/calls" || fail 'prunes untagged images only (no -a)'

echo "$repo:v1" >"$QUIRE_DIR/.previous_image"
run "$repo"
expect 'sha256:b ' 'keeps the rollback image however old it is'

echo "$repo:v6" >"$QUIRE_DIR/.previous_image"
echo "sha256:a $repo:v1" >"$tmp/containers"
run "$repo" 2
expect "$repo:v3 $repo:v4 $repo:v5 sha256:b " 'keeps an image a container uses'

echo "QUIRE_IMAGE=$repo:v3" >"$QUIRE_DIR/.env"
run "$repo" 2
expect "$repo:v4 $repo:v5 sha256:b " 'keeps the image .env names'

FAIL_REF="$repo:v4" run "$repo" 2 || fail 'a refused removal must not fail the deploy'
expect "$repo:v4 $repo:v5 sha256:b " 'goes on after a refused removal'

echo '2026-01-07T10:00:00.5Z sha256:g v7-again' >>"$tmp/images"
run "$repo" 6
expect '' 'two tags of one version count once; v1 is in use'

rm "$QUIRE_DIR/.env" "$QUIRE_DIR/.previous_image"
: >"$tmp/containers"
: >"$tmp/images"
run "$repo" || fail 'no images, containers or state files'
expect '' 'nothing to remove'

if run "$repo" 0 2>/dev/null; then fail 'accepts 0 versions'; fi
echo 'prune-images.test: ok'
