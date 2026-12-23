import { defineConfig } from '@playwright/test';
import { copyFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hudEnv as sharedHudEnv, sessionState } from './servers.helpers.js';

// Throwaway workspace so E2E never touches your real tracker or output/.
const workspace = process.env.HUD_WORKSPACE || mkdtempSync(join(tmpdir(), 'resume-hud-e2e-'));
// Seed the workspace with the test fixtures so `serve --workspace` never copies the real profile
// from data/ (it only copies a file the workspace lacks).
for (const name of ['profile.toml', 'lexicon.txt']) {
  if (!existsSync(join(workspace, name))) copyFileSync(new URL(`../tests/fixtures/${name}`, import.meta.url), join(workspace, name));
}
const port = process.env.HUD_PORT || '7979';
export const fixturePort = process.env.HUD_FIXTURE_PORT || '7981';
const fixtureOrigin = `http://127.0.0.1:${fixturePort}`;

// add-auto-apply (D29): auto-apply drives its own Brave against the fake ATS pages under /ats/ on the
// fixture server. Headless in the run, unless HUD_APPLY_HEADED=1 (to watch it fill locally).
const braveBin = process.env.HUD_BROWSER || '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser';
const applyEnv = {
  RESUME_APPLY_FIXTURE_ORIGIN: fixtureOrigin,
  RESUME_APPLY_BROWSER: braveBin,
  ...(process.env.HUD_APPLY_HEADED === '1' ? {} : { RESUME_APPLY_HEADLESS: '1' }),
};

// The shared server's environment (fake mail and assistant, loopback fixtures; servers.helpers.js).
const hudEnv = sharedHudEnv(fixtureOrigin);

// The auto-apply journeys (e2e/auto-apply.spec.js) run on their own HUD server and workspace, seeded
// with the FICTIONAL profile tests/fixtures/apply/profile.toml (Jordan Sample), so no fill ever uses
// tests/fixtures/profile.toml. Started unless HUD_APPLY_E2E=0 (Tracks A and B have landed; the specs
// run by default). Port: HUD_APPLY_PORT, else HUD_PORT + 5 (see e2e/apply.helpers.js).
// Only this server gets the RESUME_APPLY_* env: the main HUD runs on tests/fixtures/profile.toml, so
// there the fixture ATS pages stay unsupported sites and nothing can be filled from that profile.
const applyE2E = process.env.HUD_APPLY_E2E !== '0';
const applyPort = process.env.HUD_APPLY_PORT || String(Number(port) + 5);
const applyServers = [];
if (applyE2E) {
  const applyWorkspace = mkdtempSync(join(tmpdir(), 'resume-hud-apply-e2e-'));
  copyFileSync(new URL('../tests/fixtures/apply/profile.toml', import.meta.url), join(applyWorkspace, 'profile.toml'));
  copyFileSync(new URL('../tests/fixtures/lexicon.txt', import.meta.url), join(applyWorkspace, 'lexicon.txt'));
  applyServers.push({
    command: `../target/release/resume serve --port ${applyPort} --workspace ${applyWorkspace}`,
    url: `http://127.0.0.1:${applyPort}/api/health`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: { ...hudEnv, ...applyEnv },
  });
}

export default defineConfig({
  testDir: '.',
  timeout: 120_000,
  expect: { timeout: 60_000 },
  workers: 1,
  reporter: 'list',
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    // The per-run session cookie (servers.helpers.js): every page and request starts signed in, as
    // after opening the tokenised URL. e2e/session-auth.spec.js covers the URL and its absence.
    storageState: sessionState(),
    acceptDownloads: true,
    launchOptions: {
      executablePath: braveBin,
    },
  },
  webServer: [
    {
      command: `../target/release/resume serve --port ${port} --workspace ${workspace}`,
      url: `http://127.0.0.1:${port}/api/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: hudEnv,
    },
    {
      // Static job-listing fixtures for the job-link journey, and the fake ATS pages under /ats/
      // (add-auto-apply D29), which record their submissions in memory.
      command: `python3 fixture-server.py ${fixturePort} ../tests/fixtures/jobs`,
      url: `${fixtureOrigin}/jsonld.html`,
      reuseExistingServer: false,
      timeout: 15_000,
    },
    ...applyServers,
  ],
});
