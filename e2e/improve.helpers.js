// Helpers for the assistant E2E specs (from ask-claude-improve C4; the improve panel's helpers left
// with remove-ask-claude-entry-points). Not a spec file.
// - spawnServer: an extra `resume serve` on a temp workspace seeded from tests/fixtures, for the
//   cases the shared server cannot show (no Claude connected; a daily cap of 1).
// - ensureLetter: a recommender who witnessed two profile bullets, and their general letter.
import { expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authed } from './servers.helpers.js';

const ROOT = new URL('..', import.meta.url).pathname;

/** The fictional recommender every improve spec uses (reserved example domain). */
export const IMPROVE_REC = { name: 'Alex Improve', email: 'alex.improve@demo.example.com', title: 'Engineering lead', org: 'Demo Robotics', relationship: 'their manager on the web team', known_since: '2023', notes: '' };

/**
 * Start a server on `port`. `claude`: 'fake' (the fake assistant), or 'none' (no Claude: a signed-out
 * CLI double and no API key, so nothing real is ever asked). `env` adds variables.
 */
export async function spawnServer(port, { claude = 'fake', env = {} } = {}) {
  const ws = mkdtempSync(join(tmpdir(), 'bm-improve-'));
  for (const name of ['profile.toml', 'lexicon.txt']) copyFileSync(join(ROOT, 'tests/fixtures', name), join(ws, name));
  const base = { ...process.env, RESUME_SCHEDULER: 'off', RESUME_FAKE_MAIL: '1', RESUME_NO_BROWSER_FETCH: '1', ...env };
  delete base.ANTHROPIC_API_KEY;
  if (claude === 'fake') {
    base.RESUME_FAKE_ASSISTANT = '1';
    base.RESUME_CLAUDE_BIN = join(ROOT, 'e2e/fake-claude.sh');
  } else {
    delete base.RESUME_FAKE_ASSISTANT;
    const bin = join(ws, 'claude-signed-out.sh');
    writeFileSync(bin, '#!/bin/sh\necho \'{"loggedIn":false}\'\n');
    chmodSync(bin, 0o755);
    base.RESUME_CLAUDE_BIN = bin;
  }
  const server = spawn(join(ROOT, 'target/release/resume'), ['serve', '--port', String(port), '--workspace', ws], { env: base, stdio: 'ignore' });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`${url}/api/health`, authed())).ok) {
        return {
          url,
          stop: () => {
            server.kill();
            rmSync(ws, { recursive: true, force: true });
          },
        };
      }
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  server.kill();
  throw new Error(`the improve server on ${port} did not start`);
}

/** An account with the tour done (no onboarding), through the API of `base` ('' = the shared server). */
export async function readyAccount(request, base = '') {
  const a = await (await request.get(`${base}/api/account`)).json();
  if (!a.account) expect((await request.put(`${base}/api/account`, { data: { name: 'Test User', email: 'test.user@example.com', setup_done: true } })).ok()).toBeTruthy();
  await request.post(`${base}/api/account/tour`, { data: { done: true } });
  await request.put(`${base}/api/tutorials/progress`, { data: { v: 1, progress: {}, nudges: [] } });
}

/** The improve recommender (made once) and a fresh general letter of theirs. Returns the letter. */
export async function ensureLetter(request, base = '') {
  const ov = await (await request.get(`${base}/api/letters`)).json();
  let rec = (ov.recommenders ?? []).find((r) => r.email === IMPROVE_REC.email);
  if (!rec) {
    const bullets = await (await request.get(`${base}/api/profile/bullets`)).json();
    const res = await request.post(`${base}/api/recommenders`, { data: { ...IMPROVE_REC, evidence: bullets.slice(0, 2).map((b) => b.id) } });
    expect(res.ok(), await res.text()).toBeTruthy();
    const body = await res.json();
    rec = body.recommender ?? body;
  }
  for (const l of ov.letters ?? []) if (l.recommender_id === rec.id) await request.delete(`${base}/api/letters/${l.id}`);
  const res = await request.post(`${base}/api/letters/generate`, { data: { recommender_id: rec.id, app_id: null } });
  expect(res.ok(), await res.text()).toBeTruthy();
  return res.json();
}

/** Remove the improve recommender and their letters. */
export async function removeImproveRec(request, base = '') {
  const ov = await (await request.get(`${base}/api/letters`)).json();
  for (const r of ov.recommenders ?? []) if (r.email === IMPROVE_REC.email) await request.delete(`${base}/api/recommenders/${r.id}`);
}

/** Open Letters on `letter` and wait for its editor. */
export async function openLetter(page, letter, url = '') {
  await page.goto(`${url}/#letters`);
  await expect(page.locator('hud-app')).toHaveAttribute('data-ready', 'true');
  await page.locator(`[data-letter-id="${letter.id}"]`).click();
  await expect(page.getByTestId('letter-body')).toHaveValue(letter.body);
}

/** Press Tab until the focused element (through shadow roots) has this test id. */
export async function tabTo(page, testid, max = 60) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const id = await page.evaluate(() => {
      let a = document.activeElement;
      while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      return a ? a.getAttribute('data-testid') : null;
    });
    if (id === testid) return;
  }
  throw new Error(`Tab never reached ${testid}`);
}

/** Request paths the page sent, for the "nothing reached the server" checks. */
export function requestLog(page) {
  const seen = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith('/api/')) seen.push(`${r.method()} ${u.pathname}`);
  });
  return seen;
}
