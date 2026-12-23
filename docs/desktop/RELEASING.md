# Releasing the macOS app

How a version goes from a tag to a published GitHub release. CI builds, signs, notarizes and uploads a **draft**. A person checks the draft and publishes it. Nothing is public until then. For local builds, see [BUILDING.md](BUILDING.md).

## Release by hand (how v0.1.0 shipped)

For a version without automatic updates, or when the workflow can't run. An app released this way still finds later updates if the updater key was set, but installed apps don't find this release: it has no `latest.json`.

1. Set the version (step 1 of [Cut a release](#cut-a-release)) and merge to `main`.
2. Actions → **dmg** → **Run workflow** on `main`. Download the signed DMG and `SHA256SUMS` from the run page.
3. Open the DMG on a Mac and start the app. There must be no warning.
4. `gh release create v0.1.0 --target main --notes-file NOTES.md Bullmastiff_0.1.0_universal.dmg SHA256SUMS tectonic-0.17.0-source.tar.gz`
5. In `site/index.html`, update the download link, version and size. Pushing to `main` publishes the [website](https://prix0007.github.io/bullmastiff/).

The Tectonic source archive must be on every release: the app bundles Tectonic, which contains GPL code. Download it from the tag in `desktop/sidecars.lock`.

The rest of this page is the automatic path. It stays off until the repository variable `AUTO_UPDATE` is `true`, which `scripts/setup-updates.sh` sets.

## One-time setup (owner)

1. **Repository and updater endpoint.** `plugins.updater.endpoints` in `desktop/tauri.conf.json` names the public repository. The endpoint must stay on `https://github.com/` (a test checks this).
2. **Updater key pair.** On your own Mac, run `scripts/setup-updates.sh`. It makes the key in `~/.tauri/`, puts the public half in `plugins.updater.pubkey`, stores the private half and its password as the two `TAURI_` secrets below, and sets `AUTO_UPDATE`. Commit the changed `tauri.conf.json`.
   - Copy `~/.tauri/bullmastiff.key` and `bullmastiff.key.password` into a password manager.
   - Never commit them. Losing the key strands every installed copy. To rotate it, ship a release with the new public key, signed with the old key.
3. **The `release` environment.** In GitHub, open Settings → Environments, create `release`, and add **Required reviewers**. Add these secrets to the environment, not to the repository:

   | Secret | Value |
   |---|---|
   | `APPLE_CERTIFICATE` | The Developer ID Application certificate as a base64 `.p12` |
   | `APPLE_CERTIFICATE_PASSWORD` | The `.p12` password |
   | `APPLE_SIGNING_IDENTITY` | The certificate's identity name or SHA-1 hash |
   | `APPLE_API_KEY` | The App Store Connect API key id |
   | `APPLE_API_ISSUER` | The API key's issuer id |
   | `APPLE_API_KEY_P8` | The `.p8` key file as base64 |
   | `TAURI_SIGNING_PRIVATE_KEY` | The updater private key |
   | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Its password |

`scripts/setup-signing.sh` adds the six `APPLE_` secrets. The workflow refuses to run while the updater key is still the placeholder.

## Cut a release

1. Set the same version in `desktop/tauri.conf.json` and `desktop/Cargo.toml`, and add its section to `CHANGELOG.md`. Merge to `main`.
2. Tag it and push the tag:
   ```sh
   git tag v0.1.0 && git push origin v0.1.0
   ```
3. **Watch.** Actions → `release` waits for a required reviewer to approve the `release` environment, then:
   - checks that the tag matches the app version;
   - fetches the checksum-pinned tectonic;
   - checks that `frontend/dist` matches the committed build;
   - runs the tests;
   - builds the universal app with `scripts/build-desktop.sh --arch universal --release-config`, which signs, notarizes, staples and verifies it with `codesign --verify --deep --strict` and `spctl -a -vv`;
   - makes the signed CLI archive;
   - signs the update and writes `latest.json` with `scripts/sign-update.sh`, the only step that sees the updater key;
   - adds Tectonic's source and writes `SHA256SUMS`;
   - attests build provenance;
   - creates the draft release.

   The certificate is imported into a temporary keychain that is deleted at the end, even when the job fails.
4. **Verify the draft.** Download the DMG and `SHA256SUMS` from the draft, then:
   ```sh
   shasum -a 256 -c SHA256SUMS --ignore-missing
   gh attestation verify Bullmastiff_0.1.0_universal.dmg --repo prix0007/bullmastiff
   spctl -a -vv -t open --context context:primary-signature Bullmastiff_0.1.0_universal.dmg
   ```
   Open the DMG on a Mac, drag the app to Applications, and launch it. There must be no Gatekeeper warning, and the HUD must load. `latest.json` must name the new version and the `.app.tar.gz` asset of this release.
5. **Edit the notes.** Replace the draft text with the version's section from `CHANGELOG.md`. Mention anything users must know, such as a one-time Keychain prompt after a signing change.
6. **Publish**, as the latest release. Installed apps pick it up within six hours, or at their next launch.
7. In `site/index.html`, update the download link, version and size.

## Pull a bad release

Do these quickly, in this order:

1. Delete the bad release's `latest.json` asset, or edit it to point at the previous version's tarball and signature. Installed apps then stop offering the bad update.
2. Mark the release as a pre-release, or delete it, so that `releases/latest` resolves to the previous one.
3. Ship a fast-follow patch with a higher version. Migrations stay additive, and users who already updated keep their pre-update backup.

## Not yet automated

- The `--self-test` launch (doctor plus a sample build) that design D10 puts before the upload.
- The tectonic bundle mirror as a release asset (design D6).
- The end-to-end updater check from one release candidate to the next (task 8.5).
