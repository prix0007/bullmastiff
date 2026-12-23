#!/bin/sh
# Write <dir>/SHA256SUMS covering every regular file in <dir> (desktop-shell-macos 8.2/D10), then
# verify it. Used by scripts/build-desktop.sh and .github/workflows/release.yml.
#   scripts/desktop-sums.sh target/desktop-dist
set -eu
dir=${1:?usage: desktop-sums.sh <dist-dir>}
[ -d "$dir" ] || { echo "desktop-sums: $dir is not a folder" >&2; exit 2; }
cd "$dir"
rm -f SHA256SUMS
files=$(find . -maxdepth 1 -type f ! -name SHA256SUMS ! -name '.*' | sed 's|^\./||' | LC_ALL=C sort)
[ -n "$files" ] || { echo "desktop-sums: no artifacts in $dir" >&2; exit 1; }
# shellcheck disable=SC2086
shasum -a 256 $files > SHA256SUMS
shasum -a 256 -c SHA256SUMS >/dev/null
echo "SHA256SUMS: $(wc -l < SHA256SUMS | tr -d ' ') artifact(s) in $dir"
