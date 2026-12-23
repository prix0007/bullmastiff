// The real-mode specs (onboarding-sources, wizard-w1, wizard-w2, polish-g8) start their own
// `resume serve` on a fixed port next to HUD_PORT. `child.kill()` only sends SIGTERM: a server
// started at once on the same port (the next test, or the next spec in the shard) could fail to bind,
// or a health check could reach the old server still shutting down (polish merge F, order-dependence).

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// ------------------------------------------------------------------ the session token
//
// desktop-security-hardening D1: every `resume serve` needs the per-launch session cookie on every
// non-static route. The harness picks ONE token per run and hands it to every server it starts
// (RESUME_SESSION_TOKEN, inherited through process.env by the webServer commands, the Playwright
// workers and every spawn below). Cookies ignore the port, so one cookie on 127.0.0.1 opens them all.
// Never written to disk; the browser gets it through the tokenised URL or the storage state below.
if (!/^[0-9a-f]{64}$/.test(process.env.RESUME_SESSION_TOKEN || '')) process.env.RESUME_SESSION_TOKEN = randomBytes(32).toString('hex');
export const SESSION_TOKEN = process.env.RESUME_SESSION_TOKEN;
export const SESSION_COOKIE = `bm_session=${SESSION_TOKEN}`;

/** The one-time link `resume serve` prints: it sets the HttpOnly cookie and redirects to `/`. */
export const sessionUrl = (base) => `${base}/__session?t=${SESSION_TOKEN}`;

/** A storage state holding the session cookie (playwright.config.js `use`, and own API contexts). */
export function sessionState() {
  return {
    cookies: [{ name: 'bm_session', value: SESSION_TOKEN, domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Strict' }],
    origins: [],
  };
}

/** `fetch` options (Node side) with the session cookie. */
export const authed = (init = {}) => ({ ...init, headers: { ...(init.headers || {}), cookie: SESSION_COOKIE } });

/** Stop a spawned server and resolve once it has exited, so its port is free. */
export async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((r) => child.once('exit', r));
  child.kill();
  await gone;
}

/** Wait for a spawned server's /api/health; fail at once if it exits (port taken, bad workspace). */
export async function waitForServer(child, base, name) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error(`the ${name} server exited (code ${child.exitCode}); is ${base} taken?`);
    try {
      if ((await fetch(`${base}/api/health`, authed())).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`the ${name} server did not start`);
}

// ------------------------------------------------------------------ a spec's own pristine server
//
// A spec that needs a server nobody else has touched (the first-run welcome, Delete everything)
// starts its own instead of relying on file order on the shared server (e2e/README.md). Its port
// comes from its own HUD_*_PORT variable, which scripts/e2e-shards.mjs sets inside each shard's block.


export const ROOT = new URL('..', import.meta.url).pathname;
export const MAIN_PORT = Number(process.env.HUD_PORT || 7979);
export const FIXTURE_PORT = Number(process.env.HUD_FIXTURE_PORT || 7981);

/** The environment of the shared HUD server (playwright.config.js), for a server on these fixtures. */
export function hudEnv(fixtureOrigin = `http://127.0.0.1:${FIXTURE_PORT}`) {
  return {
    RESUME_SCHEDULER: 'off',
    // Test-only: let the fetcher reach the loopback fixture server; never open a real browser tab.
    // No background scheduler (no nightly retrain, no timed runs): saved searches run with Run now.
    RESUME_ALLOW_PRIVATE_FETCH: '1',
    RESUME_NO_BROWSER_FETCH: '1',
    RESUME_FAKE_MAIL: '1',
    RESUME_FAKE_ASSISTANT: '1',
    RESUME_FAKE_ASSISTANT_DELAY_MS: '2500',
    // RESUME_RERANK_DEFAULT=off (improve-job-search D15): new users keep the Claude ranking off and
    // see no offer, so the suite keeps today's flow; new specs turn it on through Preferences.
    RESUME_RERANK_DEFAULT: 'off',
    RESUME_CLAUDE_BIN: join(ROOT, 'e2e/fake-claude.sh'),
    RESUME_JOBSEARCH_BASE: `${fixtureOrigin}/search`,
  };
}

/** A new workspace seeded with the test fixtures (never data/). */
export function seedWorkspace(prefix = 'bm-own-') {
  const ws = mkdtempSync(join(tmpdir(), prefix));
  for (const f of ['profile.toml', 'lexicon.txt']) copyFileSync(join(ROOT, 'tests/fixtures', f), join(ws, f));
  return ws;
}

/**
 * Give this spec FILE its own pristine `resume serve` (no account, empty store) on `port`, with the
 * shared server's environment: every test's `page` and `request` use it as baseURL. The server starts
 * in beforeAll and is stopped (and its port freed) in afterAll. Returns `{ base, ws() }`; `ws()` is the
 * workspace, which also holds the fake Claude's `.signed-out` marker (FAKE_CLAUDE_STATE_DIR).
 * Call at the top level of the spec file.
 */
export function useOwnServer(test, { port, name, env = {} }) {
  const base = `http://127.0.0.1:${port}`;
  let child = null;
  let ws = null;
  test.use({ baseURL: base });
  test.beforeAll(async () => {
    ws = seedWorkspace(`bm-${name}-`);
    child = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(port), '--workspace', ws], {
      env: { ...process.env, ...hudEnv(), FAKE_CLAUDE_STATE_DIR: ws, ...env },
      stdio: 'ignore',
    });
    await waitForServer(child, base, name);
  });
  test.afterAll(async () => {
    await stopServer(child);
    if (ws) rmSync(ws, { recursive: true, force: true });
  });
  return { base, ws: () => ws };
}
