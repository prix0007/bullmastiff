#!/bin/sh
# Download the desktop app's sidecar binaries (desktop-shell-macos D6) and verify each against the
# SHA-256 pinned in desktop/sidecars.lock. A mismatch stops the build and installs nothing.
#
#   scripts/fetch-sidecars.sh                        both macOS architectures, plus a universal lipo
#   scripts/fetch-sidecars.sh --target aarch64-apple-darwin
#   scripts/fetch-sidecars.sh --lock FILE --out DIR  (tests)
#
# Output: <out>/tectonic-<target-triple>, the names Tauri's bundle.externalBin expects
# (default out: desktop/binaries/, which is git-ignored). Downloads are cached by checksum in
# <out>/.cache/ so a rebuild does not fetch again.
#
# Only https:// URLs are accepted. SIDECARS_ALLOW_FILE_URLS=1 also accepts file:// (tests only).
# poppler / pdftotext is GPL and is never fetched or bundled (see desktop-core-portable).
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
lock="$here/desktop/sidecars.lock"
out="$here/desktop/binaries"
targets=""

while [ $# -gt 0 ]; do
  case "$1" in
    --lock) lock="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --target) targets="$targets $2"; shift 2 ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "fetch-sidecars: unknown argument $1" >&2; exit 2 ;;
  esac
done
[ -n "$targets" ] || targets="aarch64-apple-darwin x86_64-apple-darwin"
[ -f "$lock" ] || { echo "fetch-sidecars: no lock file at $lock" >&2; exit 2; }
command -v shasum >/dev/null || { echo "fetch-sidecars: shasum is required" >&2; exit 2; }
command -v curl >/dev/null || { echo "fetch-sidecars: curl is required" >&2; exit 2; }

mkdir -p "$out/.cache"
work=$(mktemp -d "${TMPDIR:-/tmp}/sidecars.XXXXXX")
trap 'rm -rf "$work"' EXIT INT TERM

sha_of() { shasum -a 256 "$1" | awk '{print $1}'; }

fetch_one() { # name version target url sha
  name=$1 version=$2 target=$3 url=$4 want=$5
  case "$url" in
    https://*) ;;
    file://*) [ "${SIDECARS_ALLOW_FILE_URLS:-0}" = 1 ] || { echo "fetch-sidecars: $name $target: only https URLs are allowed ($url)" >&2; return 1; } ;;
    *) echo "fetch-sidecars: $name $target: only https URLs are allowed ($url)" >&2; return 1 ;;
  esac
  dest="$out/$name-$target"
  cached="$out/.cache/$want.tar.gz"
  if [ -f "$cached" ] && [ "$(sha_of "$cached")" = "$want" ]; then
    archive=$cached
  else
    archive="$work/$want.tar.gz"
    echo "Downloading $name $version for $target"
    curl --proto '=https,file' --tlsv1.2 -sSLf --retry 3 -o "$archive" "$url"
    got=$(sha_of "$archive")
    if [ "$got" != "$want" ]; then
      echo "fetch-sidecars: checksum mismatch for $name $version ($target)" >&2
      echo "  expected $want" >&2
      echo "  got      $got" >&2
      echo "  Nothing was installed. If upstream re-published the file, verify it and update desktop/sidecars.lock." >&2
      return 1
    fi
    cp "$archive" "$cached"
  fi
  mkdir -p "$work/x-$target"
  tar -xzf "$archive" -C "$work/x-$target"
  bin=$(find "$work/x-$target" -type f -name "$name" | head -n 1)
  [ -n "$bin" ] || { echo "fetch-sidecars: no $name binary inside the $target archive" >&2; return 1; }
  chmod 0755 "$bin"
  mv -f "$bin" "$dest"
  echo "OK $name $version $target -> $dest"
}

found=0
for target in $targets; do
  line=$(grep -v '^#' "$lock" | awk -v t="$target" '$3 == t' | head -n 1)
  [ -n "$line" ] || { echo "fetch-sidecars: no entry for $target in $lock" >&2; exit 1; }
  # shellcheck disable=SC2086
  fetch_one $line || exit 1
  found=$((found + 1))
done

# Both architectures: one universal binary for `cargo tauri build --target universal-apple-darwin`.
a="$out/tectonic-aarch64-apple-darwin" x="$out/tectonic-x86_64-apple-darwin"
if [ -f "$a" ] && [ -f "$x" ] && command -v lipo >/dev/null 2>&1; then
  if lipo -info "$a" >/dev/null 2>&1 && lipo -info "$x" >/dev/null 2>&1; then
    lipo -create -output "$out/tectonic-universal-apple-darwin" "$a" "$x"
    echo "OK tectonic universal-apple-darwin -> $out/tectonic-universal-apple-darwin"
  fi
fi
echo "fetch-sidecars: $found sidecar(s) verified against $(basename "$lock")"
