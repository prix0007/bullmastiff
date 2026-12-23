#!/bin/bash
# Turns on automatic updates for the released app (docs/desktop/RELEASING.md). Run it once, in your
# own terminal:
#
#   scripts/setup-updates.sh
#
# It makes the updater key in ~/.tauri, puts the PUBLIC half in desktop/tauri.conf.json, stores the
# private half in the repository's `release` environment on GitHub, and sets AUTO_UPDATE=true. It
# prints no secret, and running it again reuses the same key.
#
# Keep a copy of the key: an installed app accepts only updates signed with it. Lose it, and everyone
# has to download the next version by hand.
set -euo pipefail
fail() { echo "setup-updates: $*" >&2; exit 1; }
root="$(cd "$(dirname "$0")/.." && pwd)"
conf="$root/desktop/tauri.conf.json"
placeholder=REPLACE_WITH_THE_TAURI_UPDATER_PUBLIC_KEY
key="${UPDATER_KEY:-$HOME/.tauri/bullmastiff.key}"
PATH="$HOME/.cargo/bin:$PATH"

repo="$(cd "$root" && gh repo view --json nameWithOwner -q .nameWithOwner)" || fail "gh is not signed in. Run: gh auth login"
grep -q "github.com/$repo/releases" "$conf" || fail "the update address in tauri.conf.json is not $repo's releases."
current="$(sed -n 's/^ *"pubkey": "\(.*\)",*$/\1/p' "$conf")"
[ -n "$current" ] || fail "no plugins.updater.pubkey in $conf"
echo "Repository: $repo"

if [ -f "$key" ]; then
  [ -f "$key.pub" ] && [ -f "$key.password" ] || fail "$key is there without its .pub or .password file."
  echo "Key:        $key (already there)"
else
  [ "$current" = "$placeholder" ] || fail "the app already has a public key, but $key is missing. Restore it from your backup: a new key would cut off installed apps."
  cargo tauri --version >/dev/null 2>&1 || fail "tauri-cli not found. Run: cargo install tauri-cli --version \"=2.13.0\" --locked"
  umask 077
  mkdir -p "$(dirname "$key")"
  /usr/bin/openssl rand -hex 24 | tr -d '\n' >"$key.password"
  cargo tauri signer generate --ci -w "$key" -p "$(cat "$key.password")" >/dev/null 2>&1 || { rm -f "$key.password"; fail "the key couldn't be made."; }
  chmod 600 "$key" "$key.pub" "$key.password"
  echo "Key:        $key (new)"
fi
pub="$(tr -d '\n' <"$key.pub")"
[[ "$pub" =~ ^[A-Za-z0-9+/=]+$ ]] || fail "$key.pub doesn't look like a public key."
[ "$current" = "$placeholder" ] || [ "$current" = "$pub" ] || fail "tauri.conf.json has another public key than $key.pub. Nothing was changed."

gh secret set TAURI_SIGNING_PRIVATE_KEY --env release --repo "$repo" <"$key" >/dev/null && echo "  added TAURI_SIGNING_PRIVATE_KEY"
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release --repo "$repo" <"$key.password" >/dev/null && echo "  added TAURI_SIGNING_PRIVATE_KEY_PASSWORD"
gh variable set AUTO_UPDATE --body true --repo "$repo" >/dev/null && echo "  set AUTO_UPDATE=true"
if [ "$current" = "$placeholder" ]; then
  # `|` can't be in base64.
  sed -i '' "s|$placeholder|$pub|" "$conf"
  echo "  put the public key in desktop/tauri.conf.json (commit it)"
fi
echo "Done. Now copy these two files into your password manager:"
echo "  $key"
echo "  $key.password"
