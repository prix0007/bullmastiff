#!/bin/sh
# Download the prebuilt PDFium library (desktop-core-portable D6) and verify it against the
# SHA-256 pinned in desktop/pdfium.lock. A mismatch stops and installs nothing.
#
#   scripts/fetch-pdfium.sh                          this machine's target
#   scripts/fetch-pdfium.sh --target aarch64-apple-darwin [--target ...]
#   scripts/fetch-pdfium.sh --lock FILE --out DIR    (tests)
#   scripts/fetch-pdfium.sh --print-path             print where this machine's library goes
#
# Output: <out>/<target>/libpdfium.{dylib,so} plus its LICENSE files (default out:
# desktop/binaries/pdfium/, which is git-ignored). Point RESUME_PDFIUM_LIB at the library to use
# it from a dev build; the desktop app ships it in its resources.
# Only https:// URLs are accepted. SIDECARS_ALLOW_FILE_URLS=1 also accepts file:// (tests only).
set -eu

here=$(cd "$(dirname "$0")/.." && pwd)
lock="$here/desktop/pdfium.lock"
out="$here/desktop/binaries/pdfium"
targets=""
print_path=0

host_target() {
  arch=$(uname -m)
  [ "$arch" = arm64 ] && arch=aarch64
  case "$(uname -s)" in
    Darwin) echo "$arch-apple-darwin" ;;
    Linux) echo "$arch-unknown-linux-gnu" ;;
    *) echo "fetch-pdfium: unsupported OS $(uname -s)" >&2; exit 2 ;;
  esac
}
lib_name() { case "$1" in *-apple-darwin) echo libpdfium.dylib ;; *) echo libpdfium.so ;; esac; }

while [ $# -gt 0 ]; do
  case "$1" in
    --lock) lock="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --target) targets="$targets $2"; shift 2 ;;
    --print-path) print_path=1; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "fetch-pdfium: unknown argument $1" >&2; exit 2 ;;
  esac
done
[ -n "$targets" ] || targets=$(host_target)
if [ "$print_path" = 1 ]; then
  for t in $targets; do echo "$out/$t/$(lib_name "$t")"; done
  exit 0
fi
[ -f "$lock" ] || { echo "fetch-pdfium: no lock file at $lock" >&2; exit 2; }
command -v shasum >/dev/null || { echo "fetch-pdfium: shasum is required" >&2; exit 2; }
command -v curl >/dev/null || { echo "fetch-pdfium: curl is required" >&2; exit 2; }

mkdir -p "$out/.cache"
work=$(mktemp -d "${TMPDIR:-/tmp}/pdfium.XXXXXX")
trap 'rm -rf "$work"' EXIT INT TERM
sha_of() { shasum -a 256 "$1" | awk '{print $1}'; }

for target in $targets; do
  line=$(grep -v '^#' "$lock" | awk -v t="$target" '$3 == t' | head -n 1)
  [ -n "$line" ] || { echo "fetch-pdfium: no entry for $target in $lock" >&2; exit 1; }
  # shellcheck disable=SC2086
  set -- $line
  version=$2 url=$4 want=$5
  case "$url" in
    https://*) ;;
    file://*) [ "${SIDECARS_ALLOW_FILE_URLS:-0}" = 1 ] || { echo "fetch-pdfium: only https URLs are allowed ($url)" >&2; exit 1; } ;;
    *) echo "fetch-pdfium: only https URLs are allowed ($url)" >&2; exit 1 ;;
  esac
  cached="$out/.cache/$want.tgz"
  if [ -f "$cached" ] && [ "$(sha_of "$cached")" = "$want" ]; then
    archive=$cached
  else
    archive="$work/$want.tgz"
    echo "Downloading PDFium $version for $target"
    curl --proto '=https,file' --tlsv1.2 -sSLf --retry 3 -o "$archive" "$url"
    got=$(sha_of "$archive")
    if [ "$got" != "$want" ]; then
      echo "fetch-pdfium: checksum mismatch for PDFium $version ($target)" >&2
      echo "  expected $want" >&2
      echo "  got      $got" >&2
      echo "  Nothing was installed. If upstream re-published the file, verify it and update desktop/pdfium.lock." >&2
      exit 1
    fi
    cp "$archive" "$cached"
  fi
  x="$work/x-$target"
  mkdir -p "$x"
  tar -xzf "$archive" -C "$x"
  name=$(lib_name "$target")
  lib=$(find "$x" -type f -name "$name" | head -n 1)
  [ -n "$lib" ] || { echo "fetch-pdfium: no $name inside the $target archive" >&2; exit 1; }
  dest="$out/$target"
  rm -rf "$dest"
  mkdir -p "$dest"
  # Owner-only write: the app refuses a library other users could replace.
  chmod 0755 "$dest"
  cp "$lib" "$dest/$name"
  chmod 0644 "$dest/$name"
  [ -f "$x/LICENSE" ] && cp "$x/LICENSE" "$dest/LICENSE"
  [ -d "$x/licenses" ] && cp -R "$x/licenses" "$dest/licenses"
  echo "OK PDFium $version $target -> $dest/$name"
done
