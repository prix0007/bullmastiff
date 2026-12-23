# E2E (Playwright in Brave)

The end-to-end suite drives the HUD in Brave against throwaway workspaces seeded from `tests/fixtures/`
(never `data/`), a fixture job server (`fixture-server.py`) and the fake assistant (`fake-claude.sh`,
`RESUME_FAKE_ASSISTANT=1`). Build the server first: `cargo build --release`.

Every `resume serve` needs its session cookie (desktop-security-hardening D1). `servers.helpers.js`
picks one token per run and passes it to every server as `RESUME_SESSION_TOKEN`; the config's
`storageState` gives each page and `request` the cookie, `sessionState()` does the same for an own
API context, `authed()` for a Node `fetch`, and `sessionUrl(base)` is the tokenised link.
`session-auth.spec.js` covers the link and the session-ended state.

## Running it

The whole suite, verified, in parallel: use the runner. Do not hand-roll a shard script.

```sh
node scripts/e2e-shards.mjs                  # 8 shards, ports 8750-8845
node scripts/e2e-shards.mjs 4 --base-port 9000
node scripts/e2e-shards.mjs --plan           # print the split and the port blocks, run nothing
node scripts/e2e-shards.mjs --rerun-failed   # rerun the last run's failures alone: flake or real?
```

What it does:

1. Lists every test (`playwright test --list --reporter=json`) and counts them per file.
2. Bin-packs whole files into N shards by test count (largest first, to the least-loaded shard; ties
   by shard index and file name). A file is never split, so a serial file stays together; every file
   lands in exactly one shard, and the same suite gives the same split (`plan_sha` in the summary).
3. Gives shard `i` the port block `base + 12*i ... base + 12*i + 11` and sets every port variable
   the specs read inside it (the layout is `PORT_LAYOUT` in the runner). It refuses to start if a spec
   reads a `process.env.*PORT*` it does not set, or if a port in a block is taken.
4. Runs the shards in parallel with onboarding in real mode (`ONBOARDING_STUB` unset),
   `HUD_APPLY_E2E=1`, and no screenshot switches.
5. Writes `e2e/shard-results/<time>/` (`latest` links to the last run): `shard-<i>.log` (list
   reporter), `shard-<i>.json` (JSON reporter), `shard-<i>/` (Playwright's output) and `summary.json`.
6. Verifies coverage: each listed test passed, failed, or is an intentional skip (`test.skip`,
   `test.fixme`, static or at run time). Anything else is **not run**: skipped because an earlier test
   of its serial group failed, missing from the report (a shard crashed, a server did not start), or
   interrupted. Exit 1 if any test failed or did not run; 2 for a usage or setup error.

`--rerun-failed [summary.json]` reruns each file that had a failed or not-run test, whole (a serial
group needs its earlier tests) and alone (one file at a time, nothing else running, on shard 0's
ports), and labels every failure `flake` (passed alone) or `real` (failed again) in
`rerun/rerun-summary.json`. A flake is a bug to fix at the root, not something to retry.

One file, by hand: `cd e2e && npx playwright test hud.spec.js` (default ports: `HUD_PORT` 7979).

## Conventions (keep the suite shardable)

- **No order between files.** A file may land in any shard, before or after any other file. Never
  rename a file to change where it sorts, and never write "runs after X.spec.js".
- **The shared server** (`HUD_PORT`, one per shard) is shared by every file in the shard. A spec on it
  makes its own state first (`ensureReady`, `ensureAccount`, `ensureApplication`, ...: create if
  missing) and reads counts from the server instead of assuming them, since other files ran before.
- **A spec that needs a pristine server** (the first-run welcome, Delete everything) starts its own:
  `useOwnServer(test, { port, name })` from `servers.helpers.js` gives the file a fresh workspace and
  sets it as `baseURL` for `page` and `request`. `hud.spec.js` (`HUD_HUDSPEC_PORT`) and
  `v2-privacy.spec.js` (`HUD_PRIVACY_PORT`) do; the onboarding, wizard, G8, import-layout, assistant,
  job-search-v2 and location specs start servers of their own for the same reason.
- **Serial files** (`test.describe.serial`, or `configure({ mode: 'serial' })`) share state between
  their tests; the runner keeps a file whole. A failure skips the rest of its group, which the runner
  reports as not run.
- **Ports.** A spec reads its port from its own `HUD_*_PORT` variable with a default next to
  `HUD_PORT`. A new variable must be added to `PORT_LAYOUT` in `scripts/e2e-shards.mjs` (the runner
  refuses to start otherwise). Specs in a shard run one after another, so specs share offsets; each
  must stop its servers in `afterAll` with `stopServer` (it waits for the exit, so the port is free).
- **No global state.** Nothing a spec writes may be visible to another shard: workspaces are temp
  dirs, and the fake Claude's `.signed-out` marker lives in the server's workspace
  (`FAKE_CLAUDE_STATE_DIR`, set by `useOwnServer`).
- **No sleeps and no retries** to make a test pass. Wait for the condition (`expect.poll`,
  `toBeVisible`, a `data-ready` attribute, a request), and fix a race at its root.

## Port layout per shard block

| Offset | Variables | Owner |
|---|---|---|
| 0 | `HUD_PORT` | the shared server (`playwright.config.js`) |
| 1 | `HUD_FIXTURE_PORT` | the fixture server and fake ATS pages |
| 2 | `HUD_APPLY_PORT` | the auto-apply server |
| 3 | `HUD_HUDSPEC_PORT` | `hud.spec.js`'s own server |
| 4 | `HUD_PRIVACY_PORT` | `v2-privacy.spec.js`'s own server |
| 5 | `HUD_ONBOARD_PORT`, `HUD_W1_PORT`, `HUD_W2_PORT`, `HUD_G8_PORT`, `HUD_LAYOUT_PORT`, `HUD_REBUILD_PORT`, `HUD_MISSIONS_PORT`, `HUD_GMAIL_PORT` | first-run specs, rebuild-options, missions-filter, gmail-tracking |
| 6-9 | `HUD_ASSISTANT_PORT` (+0..2), `HUD_ASSISTANT_PIPELINE_PORT`, `HUD_ASSISTANT_JOBS_PORT`, `HUD_AUTO_ACCEPT_PORT` (+0..1), `HUD_JSV2_PORT` (+0..3) | assistant and job-search specs |
| 10-11 | `HUD_LOC_PORT` (+0..1) | `location-fallback.spec.js` |
