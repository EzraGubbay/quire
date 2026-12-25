#!/usr/bin/env bash
# Downloads the one cosign version that both GitHub (to sign) and the Pi (to check) use, and compares its hash.
# Usage: get-cosign.sh <file to write>
set -euo pipefail
target=${1:?usage: get-cosign.sh <file to write>}
version=v3.1.7
case $(uname -m) in
  aarch64 | arm64) name=cosign-linux-arm64 hash=c84ae4e7cf6e53144927a255cc74f160d737d916332d2e78eec681ec33b90977 ;;
  x86_64) name=cosign-linux-amd64 hash=51c91de4d1a42872db0067b48518175e8cb08f6c1d53c21bdc8cb1c552f53afe ;;
  *) echo "get-cosign: no version for $(uname -m)" >&2; exit 1 ;;
esac
trap 'rm -f "$target.new"' EXIT
curl -fsSL --retry 3 "https://github.com/sigstore/cosign/releases/download/$version/$name" -o "$target.new"
sha256sum --check --quiet - <<<"$hash  $target.new"
chmod 0755 "$target.new"
mv "$target.new" "$target"
