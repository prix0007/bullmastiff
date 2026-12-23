# Building the macOS app locally

A short how-to for building Bullmastiff's desktop app (Tauri v2) on your own Mac. Releases are built by CI instead (see [RELEASING.md](RELEASING.md)).

## What you need

- macOS 12 or later, with the Xcode Command Line Tools (`xcode-select --install`).
- Rust through rustup, with the target for the build:
  ```sh
  rustup target add aarch64-apple-darwin   # Apple silicon
  rustup target add x86_64-apple-darwin    # Intel, or both for --arch universal
  ```
- The Tauri CLI, exactly 2.13.0 (the build script checks it):
  ```sh
  cargo install tauri-cli --version '=2.13.0' --locked   # the version every build path pins
  ```
- Node 22 (for `frontend/`), unless you pass `--skip-frontend`.

## Build

```sh
scripts/fetch-sidecars.sh            # once: tectonic for both architectures, checked against desktop/sidecars.lock
scripts/build-desktop.sh             # Apple silicon
scripts/build-desktop.sh --arch universal
```

The script checks the prerequisites first and says what to install if something is missing. Then it builds the frontend, runs `cargo tauri build`, verifies the result, and leaves these in `target/desktop-dist/`:

- `Bullmastiff_<version>_<arch>.dmg`
- `SHA256SUMS`

The app bundle itself is at `target/<triple>/release/bundle/macos/Bullmastiff.app`.

## Signing and notarization (optional)

Nothing about your Apple account is stored in the repo. The script reads two environment variables:

| Variable | What it is | Without it |
|---|---|---|
| `APPLE_SIGNING_IDENTITY` | A codesigning identity in your keychain: its full name or its SHA-1 hash from `security find-identity -v -p codesigning`. | An ad-hoc signed build (no Apple identity) that runs only on this Mac. |
| `APPLE_NOTARY_PROFILE` | A `notarytool` keychain profile you made with `xcrun notarytool store-credentials`. | Notarization is skipped and the summary says "not notarized". |

```sh
export APPLE_SIGNING_IDENTITY=<hash-or-name>
scripts/build-desktop.sh                       # signed, hardened runtime, not notarized
APPLE_NOTARY_PROFILE=<profile> scripts/build-desktop.sh   # also notarized and stapled
```

The first signing with a keychain identity shows a Keychain prompt asking whether `codesign` may use the key. Choose **Always Allow**. Until you answer, the build waits at "Signing …".

The script ends with `codesign --verify --deep --strict` and `spctl -a -vv`. A signed build that is not notarized is expected to fail the `spctl` check ("Unnotarized Developer ID"); the script reports that as expected. A notarized build must pass both.

The entitlements are in `desktop/entitlements.plist`. It is empty on purpose, and its comment explains why each usual entitlement is left out.

## Build the DMG on GitHub

Actions → **dmg** → **Run workflow** (on `main`) builds, tests and uploads a DMG you download from the run page. It makes no tag and no release; public releases are [RELEASING.md](RELEASING.md).

With no secrets the DMG is for testing: macOS blocks it until you allow it in System Settings → Privacy & Security. For a DMG that opens normally on any Mac, create an environment named `release` under Settings → Environments, limit it to the `main` branch and `v*` tags, require your review for it (in a private repository this needs a paid GitHub plan), and add these six secrets **to that environment**, never to the repository (anyone who can push a branch could read those):

| Secret | How to get it |
|---|---|
| `APPLE_CERTIFICATE` | Keychain Access → My Certificates → your "Developer ID Application" certificate → Export as `.p12`, then `base64 -i cert.p12 \| pbcopy` |
| `APPLE_CERTIFICATE_PASSWORD` | The password you gave that export |
| `APPLE_SIGNING_IDENTITY` | Its SHA-1 hash from `security find-identity -v -p codesigning` |
| `APPLE_API_KEY` | App Store Connect → Users and Access → Integrations → a new key with the Developer role: its Key ID |
| `APPLE_API_ISSUER` | The Issuer ID on the same page |
| `APPLE_API_KEY_P8` | That key's `.p8` file (it downloads once): `base64 -i AuthKey.p8 \| pbcopy` |

The quick way: export the `.p12` and download the `.p8` to Downloads, then run `scripts/setup-signing.sh`. It checks both with Apple and adds all six.

Delete the exported `.p12` afterwards. If only some of the six are set, the run stops instead of making an unsigned DMG by accident. In a private repository the run uses your GitHub Actions minutes, and macOS minutes cost more than Linux ones.

## Run it

```sh
open target/aarch64-apple-darwin/release/bundle/macos/Bullmastiff.app
```

- Its data lives in `~/Library/Application Support/app.bullmastiff.desktop`, and its logs in `~/Library/Logs/app.bullmastiff.desktop/` (`hud-YYYY-MM-DD.log`, 7 days kept, plus a redacted `crash-<ms>.txt` after a panic).
- To try it on a throwaway folder without touching that data, give it an absolute folder:
  ```sh
  open -n --env BULLMASTIFF_DATA_DIR=/tmp/bm-try target/aarch64-apple-darwin/release/bundle/macos/Bullmastiff.app
  ```
  The logs then go to `/tmp/bm-try/logs/`.
- Only one server runs per data folder: `resume serve` on the same folder exits with code 3 and names the holder.
- Closing the window keeps the app in the menu bar. Quit from the menu-bar icon, with Cmd-Q, or with `kill <pid>` (SIGTERM). Each runs the graceful shutdown, and the log ends with a "stopped in …" line.
- For QA screenshots, `BULLMASTIFF_SNAPSHOT=/abs/path.png` writes a PNG of the window's web view a few seconds after the HUD is up. It uses WebKit's own snapshot, so it works without Screen Recording permission and while the window is covered (where `screencapture -l` shows an empty window). `BULLMASTIFF_ON_TOP=1` keeps the window above others for demos.

For a quick run without bundling, use `cargo run -p bullmastiff-desktop --features custom-protocol`. The feature makes the binary serve the bundled boot page instead of looking for a dev server.

## Notes

- The app carries its own PDF reader (Pdfium, pinned by checksum in `desktop/pdfium.lock`), fetched and signed by the build script. `pdftotext` (poppler) is GPL and is not bundled; when it is installed (`brew install poppler`), the app prefers it.
- Ad-hoc builds are made without the hardened runtime: with no Apple team, macOS would refuse to load the PDF reader. Signed builds always have it.
- `cargo build` and `cargo test` at the repo root still build only the `resume` crate. Use `-p bullmastiff-desktop` for the app crate. Its build needs the sidecars, so run `scripts/fetch-sidecars.sh` first.
