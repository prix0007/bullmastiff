#!/bin/sh
# Sign the update archive and write latest.json, which installed apps read to find it.
#
#   scripts/sign-update.sh <dist-dir> <version> <download-url-prefix>
#
# Needs TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD. It builds nothing: the key is
# only ever in the environment of this script. The version is part of the signature, so an old
# archive can't be offered as a new version.
set -eu
dist=${1:?usage: sign-update.sh <dist-dir> <version> <download-url-prefix>}
version=${2:?missing version}
prefix=${3:?missing download url prefix}
[ -n "${TAURI_SIGNING_PRIVATE_KEY:-}" ] || { echo "sign-update: TAURI_SIGNING_PRIVATE_KEY is not set (docs/desktop/RELEASING.md)" >&2; exit 1; }
set -- "$dist"/*.app.tar.gz
[ $# = 1 ] && [ -f "$1" ] || { echo "sign-update: expected one .app.tar.gz in $dist" >&2; exit 1; }
cargo tauri signer sign --app-version "$version" "$1" >/dev/null
jq -n --arg v "$version" --arg url "$prefix/$(basename "$1")" --arg sig "$(cat "$1.sig")" --arg date "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  '{version: $v, notes: "See the release notes.", pub_date: $date,
    platforms: {"darwin-aarch64": {signature: $sig, url: $url}, "darwin-x86_64": {signature: $sig, url: $url}}}' \
  > "$dist/latest.json"
echo "sign-update: signed $(basename "$1") for $version"
