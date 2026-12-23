#!/bin/sh
# Sign the HUD binary with the local, self-signed "Resume HUD Local Signing" identity so macOS
# Keychain sees every rebuild as the same app: "Always Allow" on resume-hud-gmail (and the
# aggregator keys) then survives rebuilds instead of prompting again.
#
# Usage: scripts/sign-local.sh [binary]   (default: target/release/resume)
# Without the identity in the login keychain it does nothing and says so (CI, other machines).
set -eu
BIN="${1:-target/release/resume}"
ID="Resume HUD Local Signing"
if ! security find-identity -p codesigning 2>/dev/null | grep -q "\"$ID\""; then
  echo "sign-local: no \"$ID\" identity in the keychain; leaving $BIN unsigned" >&2
  exit 0
fi
codesign --force --identifier com.bullmastiff.resume-hud --sign "$ID" "$BIN"
codesign -dr - "$BIN" 2>&1 | grep designated
