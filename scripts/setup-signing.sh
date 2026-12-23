#!/bin/bash
# Adds the six APPLE_* secrets to the repository's `release` environment, so GitHub can sign and
# notarize the DMG (docs/desktop/BUILDING.md). Run it in your own terminal:
#
#   scripts/setup-signing.sh [cert.p12] [AuthKey_XXXX.p8]     both default to the newest in ~/Downloads
#
# It asks for the .p12 password and the Issuer ID, checks everything with Apple first, and prints no
# secret. A .p12 with several certificates is fine: only the Developer ID Application one is sent.
# Nothing is added unless every check passes.
set -euo pipefail
fail() { echo "setup-signing: $*" >&2; exit 1; }
newest() { ls -t "$HOME"/Downloads/$1 2>/dev/null | head -1 || true; }

p12="${1:-$(newest '*.p12')}"
p8="${2:-$(newest 'AuthKey_*.p8')}"
[ -f "$p12" ] || fail "no .p12 in Downloads. Export your Developer ID Application certificate from Keychain Access."
[ -f "$p8" ] || fail "no AuthKey_*.p8 in Downloads. Create an API key in App Store Connect."
key_id="$(basename "$p8" .p8)"; key_id="${key_id#AuthKey_}"
key_id="${key_id%% *}" # "AuthKey_X (1).p8"
repo="$(gh repo view --json nameWithOwner -q .nameWithOwner)" || fail "gh is not signed in. Run: gh auth login"
echo "Repository:  $repo"
echo "Certificate: $p12"
echo "API key:     $p8 (Key ID $key_id)"

read -rsp "Password you gave the .p12: " P12_PW; echo
export P12_PW
ssl=/usr/bin/openssl
certs="$($ssl pkcs12 -in "$p12" -nokeys -passin env:P12_PW 2>/dev/null)" || fail "that password doesn't open the .p12."
keys="$($ssl pkcs12 -in "$p12" -nocerts -nodes -passin env:P12_PW 2>/dev/null)"
# The nth PEM block of stdin.
block() { awk -v n="$1" '/^-----BEGIN/{i++; on=1} on&&i==n{print} /^-----END/{on=0}'; }
count() { grep -c '^-----BEGIN' <<<"$1" || true; }

# An export often holds several certificates. Use the Developer ID Application one that has its key
# and has not expired; of two (a renewed one), the one that lasts longest.
cert="" key="" best=0 found=0
for ((i = 1; i <= $(count "$certs"); i++)); do
  c="$(block "$i" <<<"$certs")"
  name="$($ssl x509 -noout -subject <<<"$c")"
  case "$name" in *"Developer ID Application"*) ;; *) continue ;; esac
  found=1
  $ssl x509 -noout -checkend 0 <<<"$c" >/dev/null || continue
  ends="$(date -j -f '%b %e %T %Y %Z' "$($ssl x509 -noout -enddate <<<"$c" | sed 's/.*=//')" +%s)"
  pub="$($ssl x509 -noout -pubkey <<<"$c")"
  for ((j = 1; j <= $(count "$keys"); j++)); do
    k="$(block "$j" <<<"$keys")"
    if [ "$($ssl pkey -pubout <<<"$k" 2>/dev/null)" = "$pub" ] && [ "$ends" -gt "$best" ]; then
      cert="$c" key="$k" best="$ends"
    fi
  done
done
[ "$found" = 1 ] || fail "no Developer ID Application certificate in the .p12. Export that one."
[ -n "$cert" ] || fail "the Developer ID Application certificate has expired or has no private key. Export it from My Certificates."
identity="$($ssl x509 -noout -fingerprint -sha1 <<<"$cert" | sed 's/.*=//; s/://g')"
echo "Using:       $($ssl x509 -noout -subject <<<"$cert" | sed 's/.*CN *= *//; s#/OU=.*##; s/, *OU *=.*//') (1 of $(count "$certs") certificates in the file)"
# GitHub gets this certificate and its key alone, under a new password: never the other keys.
P12_NEW="$($ssl rand -hex 24)"; export P12_NEW
only="$($ssl pkcs12 -export -inkey <(printf '%s\n' "$key") -in <(printf '%s\n' "$cert") -passout env:P12_NEW | base64)"
[ -n "$only" ] || fail "the certificate couldn't be repackaged."
echo "The certificate is right."

read -rp "Issuer ID (at the top of the App Store Connect keys page): " issuer
xcrun notarytool history --key "$p8" --key-id "$key_id" --issuer "$issuer" >/dev/null 2>&1 \
  || fail "Apple refused the API key. Check the Issuer ID, and that it is a Team key with the Developer role."
echo "Apple accepts the API key."

put() { gh secret set "$1" --env release --repo "$repo" >/dev/null && echo "  added $1"; }
printf '%s' "$only" | put APPLE_CERTIFICATE
printf '%s' "$P12_NEW" | put APPLE_CERTIFICATE_PASSWORD
printf '%s' "$identity" | put APPLE_SIGNING_IDENTITY
printf '%s' "$key_id" | put APPLE_API_KEY
printf '%s' "$issuer" | put APPLE_API_ISSUER
base64 -i "$p8" | put APPLE_API_KEY_P8

read -rp "Delete $p12 now? The original stays in your keychain. [y/N] " yes
case "$yes" in [yY]*) rm -f "$p12"; echo "Deleted." ;; esac
echo "Done. Keep $p8 somewhere safe: Apple lets you download it only once."
