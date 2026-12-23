#!/bin/sh
# Build the macOS desktop app locally (desktop-shell-macos 8.2/8.3; docs/desktop/BUILDING.md).
#
#   scripts/build-desktop.sh                     Apple silicon (aarch64)
#   scripts/build-desktop.sh --arch x86_64       Intel
#   scripts/build-desktop.sh --arch universal    both, one universal app (the release build)
#   scripts/build-desktop.sh --fetch             also download missing sidecars first
#   scripts/build-desktop.sh --skip-frontend     reuse the committed frontend/dist
#   scripts/build-desktop.sh --release-config    also make the archive automatic updates install
#                                                (unsigned: scripts/sign-update.sh signs it after)
#
# Signing and notarization come only from the environment, never from the repo:
#   APPLE_SIGNING_IDENTITY  a codesigning identity in your keychain (its name or SHA-1 hash;
#                           `security find-identity -v -p codesigning`). Unset or "-": ad-hoc.
#   APPLE_NOTARY_PROFILE    a `xcrun notarytool store-credentials` keychain profile name. Unset:
#                           notarization is skipped and the build is marked "not notarized".
#   APPLE_NOTARY_KEYCHAIN   optional: the keychain holding that profile (CI's temporary keychain).
#
# Steps: prerequisites -> frontend -> cargo tauri build -> notarize + staple (optional) ->
# codesign --verify --deep --strict and spctl -> target/desktop-dist/ with SHA256SUMS.
set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
# The exact tauri-cli every build path uses (also pinned in .github/workflows/*.yml and checked by
# desktop/tests/shell.rs). Bump all three together, with the tauri crates in Cargo.lock.
TAURI_CLI_VERSION=2.13.0
arch=aarch64
fetch=0
skip_frontend=0
release_config=0
while [ $# -gt 0 ]; do
  case "$1" in
    --arch) arch="$2"; shift 2 ;;
    --fetch) fetch=1; shift ;;
    --skip-frontend) skip_frontend=1; shift ;;
    --release-config) release_config=1; shift ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) echo "build-desktop: unknown argument $1 (see --help)" >&2; exit 2 ;;
  esac
done

case "$arch" in
  aarch64|arm64) triple=aarch64-apple-darwin; rust_targets=aarch64-apple-darwin; label=aarch64 ;;
  x86_64|intel) triple=x86_64-apple-darwin; rust_targets=x86_64-apple-darwin; label=x64 ;;
  universal) triple=universal-apple-darwin; rust_targets="aarch64-apple-darwin x86_64-apple-darwin"; label=universal ;;
  *) echo "build-desktop: --arch must be aarch64, x86_64 or universal (got $arch)" >&2; exit 2 ;;
esac

step() { printf '\n==> %s\n' "$*"; }
fail() { printf 'build-desktop: %s\n' "$*" >&2; exit 1; }

# ------------------------------------------------------------------ 1. prerequisites
step "Checking prerequisites"
[ "$(uname -s)" = Darwin ] || fail "the macOS app builds on macOS only."
PATH="$HOME/.cargo/bin:$PATH"
command -v cargo >/dev/null || fail "cargo not found. Install Rust: https://rustup.rs"
command -v rustup >/dev/null || fail "rustup not found. Install Rust with rustup: https://rustup.rs"
installed=$(rustup target list --installed)
for t in $rust_targets; do
  echo "$installed" | grep -qx "$t" || fail "the Rust target $t is missing. Run: rustup target add $t"
done
tauri_version=$(cargo tauri --version 2>/dev/null | awk '{print $2}') || true
tauri_install="cargo install tauri-cli --version \"=$TAURI_CLI_VERSION\" --locked --force"
[ -n "${tauri_version:-}" ] || fail "tauri-cli not found. Run: $tauri_install"
[ "$tauri_version" = "$TAURI_CLI_VERSION" ] \
  || fail "tauri-cli $tauri_version found; this build pins $TAURI_CLI_VERSION. Run: $tauri_install"
command -v node >/dev/null || [ "$skip_frontend" = 1 ] || fail "node not found (needed to build frontend/). Install Node 20+, or pass --skip-frontend."
sidecar="$root/desktop/binaries/tectonic-$triple"
if [ ! -x "$sidecar" ]; then
  if [ "$fetch" = 1 ]; then
    sh "$root/scripts/fetch-sidecars.sh"
  fi
  [ -x "$sidecar" ] || fail "the tectonic sidecar is missing ($sidecar). Run: scripts/fetch-sidecars.sh (or pass --fetch)"
fi
echo "rust targets: $rust_targets"
# Rust writes source paths into the binary (panic messages): keep the builder's home folder out of it.
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=$HOME=/build"
echo "tauri-cli:    $tauri_version"
echo "sidecar:      $sidecar"

signed=0
if [ -n "${APPLE_SIGNING_IDENTITY:-}" ] && [ "$APPLE_SIGNING_IDENTITY" != "-" ]; then
  security find-identity -v -p codesigning | grep -qF "$APPLE_SIGNING_IDENTITY" \
    || fail "APPLE_SIGNING_IDENTITY is set but no matching codesigning identity is in your keychain."
  signed=1
  echo "signing:      with the identity from APPLE_SIGNING_IDENTITY (hardened runtime)"
  echo "              The first signing may show a Keychain prompt for codesign: choose Always Allow."
else
  # Ad-hoc ("-"): a sealed signature without an Apple identity, so `codesign --verify` works and
  # the app runs on this Mac. Gatekeeper rejects it elsewhere.
  export APPLE_SIGNING_IDENTITY=-
  echo "signing:      ad-hoc (APPLE_SIGNING_IDENTITY is not set): not Developer ID, for this Mac only"
fi
if [ -n "${APPLE_NOTARY_PROFILE:-}" ] && [ "$signed" = 0 ]; then
  fail "APPLE_NOTARY_PROFILE needs a signed build: set APPLE_SIGNING_IDENTITY too."
fi

# ------------------------------------------------------------------ 1b. the PDF reader
# Every resume is read back after it is built (core::pdf_check). pdftotext is GPL and never bundled,
# so the app carries Pdfium in Contents/Resources, where pdf_text::find_pdfium looks first. Tauri
# doesn't sign resources, so it is signed here, with the same identity as the app: the hardened
# runtime loads only libraries from the same team.
step "Bundled PDF reader (checksum-pinned Pdfium, $label)"
pdfium="$root/desktop/binaries/pdfium"
libs=""
for t in $rust_targets; do
  [ -f "$pdfium/$t/libpdfium.dylib" ] || sh "$root/scripts/fetch-pdfium.sh" --target "$t"
  libs="$libs $pdfium/$t/libpdfium.dylib"
done
mkdir -p "$pdfium/bundle/licenses"
# shellcheck disable=SC2086
lipo -create -output "$pdfium/bundle/libpdfium.dylib" $libs
chmod 0644 "$pdfium/bundle/libpdfium.dylib"
cp "$pdfium/${rust_targets%% *}/LICENSE" "$pdfium/${rust_targets%% *}"/licenses/* "$pdfium/bundle/licenses/"
if [ "$signed" = 1 ]; then ts=--timestamp; else ts=--timestamp=none; fi
codesign --force --options runtime "$ts" --sign "$APPLE_SIGNING_IDENTITY" "$pdfium/bundle/libpdfium.dylib"
# An ad-hoc signature has no team, so with the hardened runtime macOS would refuse the library: a
# test build goes without it. Signed builds always have it.
if [ "$signed" = 1 ]; then hardened=true; else hardened=false; fi
bundle_config='{"bundle":{"macOS":{"hardenedRuntime":'$hardened'},"resources":{"binaries/pdfium/bundle/libpdfium.dylib":"libpdfium.dylib","binaries/pdfium/bundle/licenses":"licenses/pdfium"}}}'

# ------------------------------------------------------------------ 2. frontend
if [ "$skip_frontend" = 1 ]; then
  step "Frontend: using the committed frontend/dist"
else
  step "Building the frontend (frontend/dist, embedded in the app)"
  (cd "$root/frontend" && { [ -d node_modules ] || npm ci --no-fund --no-audit; } && npm run --silent build)
fi

# ------------------------------------------------------------------ 3. cargo tauri build
step "cargo tauri build --target $triple"
set -- --target "$triple" --bundles app,dmg --ci --config "$bundle_config"
# Notarization runs below with the keychain profile, never through Tauri's Apple ID variables.
# CI=true also skips the Finder layout script in the DMG step (no Automation prompt).
# The updater key never reaches the build, which runs every dependency's build script.
(cd "$root/desktop" && env -u TAURI_SIGNING_PRIVATE_KEY -u TAURI_SIGNING_PRIVATE_KEY_PASSWORD -u APPLE_ID -u APPLE_PASSWORD -u APPLE_TEAM_ID -u APPLE_API_KEY -u APPLE_API_ISSUER -u APPLE_API_KEY_PATH \
  CI=true cargo tauri build "$@")

bundle="$root/target/$triple/release/bundle"
app="$bundle/macos/Bullmastiff.app"
dmg=$(find "$bundle/dmg" -maxdepth 1 -name '*.dmg' -newer "$root/desktop/tauri.conf.json" 2>/dev/null | head -n 1)
[ -n "$dmg" ] || dmg=$(find "$bundle/dmg" -maxdepth 1 -name '*.dmg' | head -n 1)
[ -d "$app" ] || fail "no app bundle at $app"
[ -f "$dmg" ] || fail "no DMG under $bundle/dmg"
[ -f "$app/Contents/Resources/libpdfium.dylib" ] || fail "the app has no bundled PDF reader"
codesign --verify --strict "$app/Contents/Resources/libpdfium.dylib" || fail "the bundled PDF reader isn't signed correctly"

# ------------------------------------------------------------------ 4. notarize and staple
notarized=0
if [ -n "${APPLE_NOTARY_PROFILE:-}" ]; then
  step "Notarizing $(basename "$dmg") (keychain profile from APPLE_NOTARY_PROFILE)"
  if [ -n "${APPLE_NOTARY_KEYCHAIN:-}" ]; then
    # CI: the profile lives in the job's temporary keychain.
    xcrun notarytool submit "$dmg" --keychain-profile "$APPLE_NOTARY_PROFILE" --keychain "$APPLE_NOTARY_KEYCHAIN" --wait
  else
    xcrun notarytool submit "$dmg" --keychain-profile "$APPLE_NOTARY_PROFILE" --wait
  fi
  xcrun stapler staple "$dmg"
  xcrun stapler staple "$app" || echo "note: the loose .app was not stapled; the DMG's copy is notarized"
  notarized=1
else
  step "Notarization skipped (APPLE_NOTARY_PROFILE is not set): this build is NOT notarized"
fi

# ------------------------------------------------------------------ 5. verify
step "Verifying the signature and Gatekeeper's assessment"
verify_ok=1
if codesign --verify --deep --strict --verbose=2 "$app"; then
  echo "codesign: OK"
else
  verify_ok=0
  echo "codesign: FAILED" >&2
fi
codesign -dv --verbose=2 "$app" 2>&1 | grep -E '^(Format|Signature|TeamIdentifier|Runtime Version|flags)' | sed 's/^/  /' || true
spctl_out=$(spctl -a -vv "$app" 2>&1) && spctl_ok=1 || spctl_ok=0
printf '%s\n' "$spctl_out" | sed 's/^/  /' | grep -v '^  origin=' || true
if [ "$spctl_ok" = 1 ]; then
  echo "spctl: accepted"
elif [ "$notarized" = 0 ]; then
  echo "spctl: rejected, as expected for a build that is not notarized"
else
  verify_ok=0
  echo "spctl: REJECTED a notarized build" >&2
fi
if [ "$signed" = 1 ] && [ "$verify_ok" = 0 ]; then
  fail "verification failed (see above)."
fi

# ------------------------------------------------------------------ 6. artifacts
step "Collecting artifacts in target/desktop-dist/"
dist="$root/target/desktop-dist"
rm -rf "$dist"
mkdir -p "$dist"
version=$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$root/desktop/tauri.conf.json" | head -n 1)
cp "$dmg" "$dist/Bullmastiff_${version}_${label}.dmg"
if [ "$release_config" = 1 ]; then
  # Made here, after stapling, so an updated app carries its notarization ticket too.
  COPYFILE_DISABLE=1 tar -czf "$dist/Bullmastiff_${version}_${label}.app.tar.gz" -C "$bundle/macos" Bullmastiff.app
fi
sh "$root/scripts/desktop-sums.sh" "$dist"

app_size=$(du -sh "$app" | awk '{print $1}')
dmg_size=$(du -h "$dist/Bullmastiff_${version}_${label}.dmg" | awk '{print $1}')
status="ad-hoc signed (not Developer ID), not notarized"
[ "$signed" = 1 ] && status="signed (hardened runtime), not notarized"
[ "$notarized" = 1 ] && status="signed and notarized (stapled)"
step "Done: Bullmastiff $version ($label), $status"
echo "app: $app ($app_size)"
echo "dmg: $dist/Bullmastiff_${version}_${label}.dmg ($dmg_size)"
echo "sums: $dist/SHA256SUMS"
if [ "$notarized" = 0 ]; then
  echo "note: not notarized. Gatekeeper warns on other Macs; fine for testing on this one."
fi
