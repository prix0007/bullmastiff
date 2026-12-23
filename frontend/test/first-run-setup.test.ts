// desktop-first-run 7.1: the six-step first-run setup (design D1, D3, D7, D8), its model, the Ready
// checklist, Settings → Account → Setup, and the tour and nudge timing. Fake fetch and XHR only;
// the endpoints other streams add (mail test, browser, warm-up) answer 404 here unless a test fakes them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SetupStatus } from '../src/api';
import { account, setupDismissed } from '../src/lib/account';
import { resetAnnouncements } from '../src/lib/announce';
import { HUD_EVENTS } from '../src/lib/events';
import { toasts } from '../src/lib/toast';
import {
  SESSION_KEY,
  STEPS,
  TOTAL_STEPS,
  checklistRows,
  clearSkip,
  firstStep,
  loadSession,
  needsWizard,
  nextStep,
  nudgesAllowed,
  prevStep,
  readyPrimary,
  recordSkip,
  saveSession,
  stepAnnouncement,
  stepNumber,
  stepTitle,
} from '../src/shell/onboarding-model';
import '../src/shell/hud-onboarding';
import type { HudOnboarding } from '../src/shell/hud-onboarding';
import { emptyDraft } from '../src/sources/links-model';
import { contract } from './contract';
import { fakeFetch, until, type Handler } from './fake-fetch';
import { FakeXhr, installFakeXhr } from './fake-xhr';
import { ensureSrStatus, srStatus } from './helpers';

const status = (over: Partial<SetupStatus> = {}): SetupStatus => ({
  account: { done: true },
  profile: { roles: 0, schools: 0, skills: 0, empty: true },
  ai: { provider: 'off', state: 'off' },
  gmail: { state: 'not_set', last_check: null },
  browser: { state: 'selected', name: 'Chrome' },
  tools: { latex: { state: 'ready', bytes: 0, total: 0 }, pdf_reader: 'pdfium' },
  network: { online: null },
  setup_done: false,
  ...over,
});

// ------------------------------------------------------------------ the model

describe('onboarding-model: six steps (D1)', () => {
  beforeEach(() => sessionStorage.clear());

  it('six numbered steps; the welcome step is not counted; the review is part of step 2', () => {
    expect(TOTAL_STEPS).toBe(6);
    expect(STEPS.map((s) => s.id)).toEqual(['about', 'resume', 'ai', 'gmail', 'browser', 'ready']);
    expect(stepNumber('welcome')).toBe(0);
    expect(stepNumber('about')).toBe(1);
    expect(stepNumber('resume')).toBe(2);
    expect(stepNumber('review')).toBe(2);
    expect(stepNumber('ai')).toBe(3);
    expect(stepNumber('ready')).toBe(6);
  });

  it('optional steps say so in the label; the announcement uses the short name', () => {
    expect(stepTitle('about')).toBe('About you');
    expect(stepTitle('resume')).toBe('Your resume (optional)');
    expect(stepTitle('ai')).toBe('Choose your AI (optional)');
    expect(stepTitle('gmail')).toBe('Gmail (optional)');
    expect(stepTitle('browser')).toBe('Auto-apply browser (optional)');
    expect(stepTitle('ready')).toBe('Ready');
    expect(stepAnnouncement('ai')).toBe('Step 3 of 6: Choose your AI');
    expect(stepAnnouncement('welcome')).toBe('Welcome');
    expect(STEPS.filter((s) => s.optional).map((s) => s.id)).toEqual(['resume', 'ai', 'gmail', 'browser']);
  });

  it('the flow runs welcome → about → resume → review → ai → gmail → browser → ready', () => {
    const flow = ['welcome'];
    for (let i = 0; i < 8; i++) flow.push(nextStep(flow.at(-1) as never));
    expect(flow).toEqual(['welcome', 'about', 'resume', 'review', 'ai', 'gmail', 'browser', 'ready', 'ready']);
    expect(prevStep('ai')).toBe('review');
    expect(prevStep('about')).toBe('welcome');
    expect(prevStep('welcome')).toBe('welcome');
  });

  it('a skipped step is recorded once, and cleared when it is done after all', () => {
    expect(recordSkip([], 'ai')).toEqual(['ai']);
    expect(recordSkip(['ai'], 'ai')).toEqual(['ai']);
    expect(recordSkip(['ai'], 'gmail')).toEqual(['ai', 'gmail']);
    expect(clearSkip(['ai', 'gmail'], 'ai')).toEqual(['gmail']);
  });

  it('the session keeps the step and the skipped steps; an older session still resumes', () => {
    saveSession({ v: 2, mode: 'first-run', step: 'gmail', about: { phone: '', location: '', headline: '' }, links: emptyDraft(), import_id: null, ticked: [], skipped: ['ai'] });
    expect(loadSession()).toMatchObject({ step: 'gmail', skipped: ['ai'], mode: 'first-run' });
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ v: 1, step: 'sources', about: { phone: '', location: '', headline: '' }, links: emptyDraft(), import_id: null, ticked: [] }));
    expect(loadSession()).toMatchObject({ v: 2, step: 'resume', skipped: [] });
    sessionStorage.setItem(SESSION_KEY, '{"v":3}');
    expect(loadSession()).toBeNull();
  });

  it('first-run starts on Welcome; an account mid-setup and Run setup again start on step 2', () => {
    expect(firstStep('first-run', false)).toBe('welcome');
    expect(firstStep('first-run', true)).toBe('resume');
    expect(firstStep('replay-real', true)).toBe('resume');
  });

  it('the wizard shows for no account or an unfinished setup; never for an account set up (or from before setup existed)', () => {
    expect(needsWizard(null)).toBe(true);
    expect(needsWizard({ name: 'A', email: 'a@example.com', tour_done: false, setup_done: false })).toBe(true);
    expect(needsWizard({ name: 'A', email: 'a@example.com', tour_done: true, setup_done: true })).toBe(false);
    expect(needsWizard({ name: 'A', email: 'a@example.com', tour_done: false, setup_done: true })).toBe(false);
    // An older server sends no flag: set up.
    expect(needsWizard({ name: 'A', email: 'a@example.com', tour_done: false })).toBe(false);
  });

  it('nudges wait for setup, or for the Ready step being dismissed this session', () => {
    const pending = { name: 'A', email: 'a@example.com', tour_done: true, setup_done: false };
    expect(nudgesAllowed(pending, false)).toBe(false);
    expect(nudgesAllowed(pending, true)).toBe(true);
    expect(nudgesAllowed({ ...pending, setup_done: true }, false)).toBe(true);
    expect(nudgesAllowed(null, false)).toBe(false);
  });

  it('Ready: Complete your profile while the profile has no experience, else Find jobs', () => {
    expect(readyPrimary(status())).toEqual({ id: 'profile', label: 'Complete your profile' });
    expect(readyPrimary(status({ profile: { roles: 2, schools: 1, skills: 9, empty: false } }))).toEqual({ id: 'jobs', label: 'Find jobs' });
  });

  it('checklist rows: text status plus one action each; skipped items are unchecked with Set up', () => {
    const rows = checklistRows(status({ gmail: { state: 'connected', last_check: null }, tools: { latex: { state: 'downloading', bytes: 3, total: 12 }, pdf_reader: 'pdfium' } }), ['ai']);
    expect(rows.map((r) => r.id)).toEqual(['profile', 'ai', 'gmail', 'browser', 'latex']);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.ai).toMatchObject({ done: false, text: 'Skipped: AI is off', action: 'Set up' });
    expect(by.gmail).toMatchObject({ done: true, text: 'Connected' });
    expect(by.browser).toMatchObject({ done: true, text: 'Chrome' });
    expect(by.profile).toMatchObject({ done: false, action: 'Complete' });
    expect(by.latex).toMatchObject({ done: false, progress: { value: 3, max: 12 } });
    expect(by.latex!.text).toContain('Downloading');
    for (const r of rows) expect(r.text.length).toBeGreaterThan(0);
  });

  it('the PDF engine row reads the warm-up job: files of total, idle offers Download now, offline offers Retry', () => {
    const row = (latex: SetupStatus['tools']['latex']) => checklistRows(status({ tools: { latex, pdf_reader: 'pdfium' } })).find((r) => r.id === 'latex')!;
    expect(row({ state: 'downloading', files: 40, bytes: 9_000_000, total: 120 }).progress).toEqual({ value: 40, max: 120 });
    expect(row({ state: 'idle', files: 0, bytes: 0, total: 0 })).toMatchObject({ done: false, action: 'Download now' });
    expect(row({ state: 'error', files: 3, bytes: 0, total: 120, code: 'offline' })).toMatchObject({ text: 'Needs the internet once to download fonts', action: 'Retry' });
    expect(row({ state: 'ready', files: 0, bytes: 0, total: 0 })).toMatchObject({ done: true, text: 'Ready' });
  });
});

// ------------------------------------------------------------------ the wizard

let wiz: HudOnboarding;
let net: ReturnType<typeof fakeFetch>;
const onboarded = vi.fn();
const closed = vi.fn();

const q = <T extends HTMLElement = HTMLElement>(id: string) => wiz.querySelector<T>(`[data-testid="${id}"]`);
const input = (id: string) => q<HTMLInputElement>(id)!;
const dialog = () => wiz.querySelector('dialog') as HTMLDialogElement;
const title = () => q('onboard-step-title')!.textContent?.trim();
let clicks = 0;

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await wiz.updateComplete;
  for (let i = 0; i < 8; i++) await Promise.resolve();
  await wiz.updateComplete;
}
async function type(id: string, value: string): Promise<void> {
  const el = input(id);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}
async function press(id: string): Promise<void> {
  const b = q<HTMLButtonElement>(id);
  if (!b) throw new Error(`no ${id}`);
  clicks++;
  b.click();
  await settle();
}

function routes(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'PUT /api/account': (b) => ({ ok: true, account: { name: 'Jordan Sample', email: 'jordan.sample@gmail.com', tour_done: false, setup_done: false, ...(b as object) } }),
    'GET /api/profile/sources': () => ({ ...contract<Record<string, unknown>>('sources-doc.json'), basics: { name: 'Jordan Sample', email: 'jordan.sample@gmail.com', phone: null, location: null }, links: { linkedin: null, github: null, x: null, portfolio: null, other: [] }, imports: [] }),
    'PUT /api/profile/sources': () => contract('sources-put-response.json'),
    'GET /api/setup/status': () => status(),
    'GET /api/ai/status': () => ({ provider: 'off', key: { present: false, stored: false }, cli: { found: false, signed_in: null } }),
    'GET /api/system': () => ({ data_dir: '/Users/jordan/Library/Application Support/Bullmastiff' }),
    ...extra,
  };
}

async function open(extra: Record<string, Handler> = {}, opts: { mode?: 'first-run' | 'replay-real' } = {}): Promise<void> {
  net = fakeFetch(routes(extra));
  wiz = document.createElement('hud-onboarding');
  wiz.addEventListener('hud-onboarded', (e) => onboarded((e as CustomEvent).detail));
  wiz.addEventListener('hud-onboarding-closed', () => closed());
  document.body.append(wiz);
  await wiz.show(opts);
  await settle();
  clicks = 0;
}

async function toAbout(): Promise<void> {
  await press('onboard-start');
  await until(() => expect(title()).toBe('About you'));
}

async function toResume(email = 'jordan.sample@gmail.com'): Promise<void> {
  await toAbout();
  await type('onboard-name', 'Jordan Sample');
  await type('onboard-email', email);
  await press('onboard-save');
  await until(() => expect(title()).toBe('Your resume (optional)'));
}

async function toAi(): Promise<void> {
  await toResume();
  await press('onboard-skip');
  await until(() => expect(title()).toBe('Review'));
  await press('onboard-finish');
  await until(() => expect(title()).toBe('Choose your AI (optional)'));
}

beforeEach(() => {
  document.body.innerHTML = '';
  sessionStorage.clear();
  ensureSrStatus();
  resetAnnouncements();
  installFakeXhr();
  toasts.clear();
  onboarded.mockReset();
  closed.mockReset();
  account.set(null);
  setupDismissed.set(false);
});
afterEach(() => vi.unstubAllGlobals());

describe('S0 Welcome (D3)', () => {
  it('opens on Welcome: the privacy promise as visible text, one primary Get started, focus on the heading', async () => {
    await open();
    expect(dialog().open).toBe(true);
    expect(title()).toBe('Welcome');
    expect(q('setup-privacy')?.textContent).toContain('Everything stays on this computer.');
    const primaries = wiz.querySelectorAll('.wiz-foot .btn.primary');
    expect(primaries).toHaveLength(1);
    expect(primaries[0]!.textContent?.trim()).toBe('Get started');
    expect(document.activeElement).toBe(q('onboard-step-title'));
    // Esc never dismisses first-run.
    const ev = new Event('cancel', { cancelable: true });
    dialog().dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(dialog().open).toBe(true);
    // The welcome step is not counted in the progress.
    expect(q('onboard-steps')!.querySelectorAll('li')).toHaveLength(6);
  });

  it('Restore a backup uploads the zip, then shows Ready', async () => {
    await open({ 'GET /api/account': () => ({ account: { name: 'Jordan Sample', email: 'jordan.sample@gmail.com', tour_done: true, setup_done: false }, suggested: null }) });
    await press('setup-restore');
    const fi = input('setup-restore-file');
    expect(fi.accept).toContain('.zip');
    Object.defineProperty(fi, 'files', { value: [new File(['PK'], 'backup.zip', { type: 'application/zip' })], configurable: true });
    fi.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(FakeXhr.last!.url).toBe('/api/import');
    expect(q('setup-restore-cancel')).toBeTruthy();
    FakeXhr.last!.uploadDone();
    FakeXhr.last!.respond(200, { ok: true, restored: { applications: 2 }, account: { name: 'Jordan Sample', email: 'jordan.sample@gmail.com', tour_done: true, setup_done: false }, profile: true, sources: 1, dry_run: { tables: {} } });
    await until(() => expect(title()).toBe('Ready'));
  });

  it('a refused backup says why and stays on Welcome', async () => {
    await open();
    await press('setup-restore');
    const fi = input('setup-restore-file');
    Object.defineProperty(fi, 'files', { value: [new File(['x'], 'backup.zip')], configurable: true });
    fi.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    FakeXhr.last!.respond(400, { error: "This file isn't a backup zip.", code: 'bad_zip' });
    await until(() => expect(q('setup-restore-error')?.textContent).toContain("isn't a backup zip"));
    expect(title()).toBe('Welcome');
  });
});

describe('the skip-all path (D1, spec "Skipping everything optional")', () => {
  it('takes 7 clicks to Ready, which lists the skipped items unchecked with Set up and Complete your profile first', async () => {
    await open();
    await press('onboard-start');
    await type('onboard-name', 'Jordan Sample');
    await type('onboard-email', 'jordan.sample@example.com');
    await press('onboard-save');
    await until(() => expect(title()).toBe('Your resume (optional)'));
    await press('onboard-skip');
    await press('onboard-finish');
    await until(() => expect(title()).toBe('Choose your AI (optional)'));
    await press('onboard-skip');
    await until(() => expect(title()).toBe('Gmail (optional)'));
    await press('onboard-skip');
    await until(() => expect(title()).toBe('Auto-apply browser (optional)'));
    await press('onboard-skip');
    await until(() => expect(title()).toBe('Ready'));
    expect(clicks).toBe(7);
    await until(() => expect(q('setup-checklist')).toBeTruthy());
    for (const id of ['ai', 'gmail']) {
      const row = q(`setup-row-${id}`)!;
      expect(row.getAttribute('data-done')).toBe('false');
      expect(q(`setup-row-${id}-action`)?.textContent?.trim()).toBe('Set up');
    }
    expect(q('onboard-done')?.textContent?.trim()).toContain('Complete your profile');
    expect(q('setup-ready-jobs')?.textContent).toContain('Find jobs');
    expect(q('setup-ready-tour')).toBeTruthy();
    expect(wiz.querySelectorAll('.wiz-foot .btn.primary')).toHaveLength(1);
  });

  it('moving to the AI step focuses its heading and announces "Step 3 of 6: Choose your AI"', async () => {
    await open();
    await toAi();
    expect(document.activeElement).toBe(q('onboard-step-title'));
    expect(srStatus()).toBe('Step 3 of 6: Choose your AI');
  });

  it('the PDF engine warm-up starts once About you is saved', async () => {
    await open({ 'POST /api/tools/latex/warmup': () => ({ state: 'downloading' }) });
    await toResume();
    expect(net.calls.some((c) => c.method === 'POST' && c.path === '/api/tools/latex/warmup')).toBe(true);
  });
});

describe('S2 Your resume', () => {
  it('Start from scratch skips the review and opens the AI step', async () => {
    await open();
    await toResume();
    await press('onboard-scratch');
    await until(() => expect(title()).toBe('Choose your AI (optional)'));
  });

  it('offers Import from an existing Bullmastiff folder with a path field', async () => {
    await open();
    await toResume();
    expect(q('setup-folder')).toBeTruthy();
    expect(wiz.querySelector('label[for="setup-folder-path"]')).toBeTruthy();
  });
});

describe('S3 Choose your AI (D4)', () => {
  it('a rejected key marks the field invalid, focuses it and describes it with the copy', async () => {
    await open({ 'PUT /api/ai/key': () => ({ status: 422, body: { error: 'Anthropic rejected this key. Check you copied all of it.', code: 'invalid_key', saved: false } }) });
    await toAi();
    await type('setup-ai-key', 'sk-ant-test-0000000000wxyz');
    await press('onboard-next');
    const key = input('setup-ai-key');
    await until(() => expect(key.getAttribute('aria-invalid')).toBe('true'));
    expect(document.activeElement).toBe(key);
    const desc = (key.getAttribute('aria-describedby') ?? '').split(/\s+/).map((id) => wiz.querySelector(`#${id}`)?.textContent ?? '').join(' ');
    expect(desc).toContain('Anthropic rejected this key. Check you copied all of it.');
    expect(title()).toBe('Choose your AI (optional)');
  });

  it('No AI lists what needs AI', async () => {
    await open();
    await toAi();
    await press('setup-ai-off');
    expect(q('setup-ai-needs')?.textContent).toMatch(/assistant/i);
  });
});

describe('S4 Gmail', () => {
  it('prefills the Gmail address from About you, and Back keeps what was typed', async () => {
    await open();
    await toAi();
    await press('onboard-skip');
    await until(() => expect(title()).toBe('Gmail (optional)'));
    expect(input('setup-gmail-email').value).toBe('jordan.sample@gmail.com');
    expect(wiz.querySelectorAll('[data-testid="setup-gmail-walkthrough"] li')).toHaveLength(3);
    await type('setup-gmail-password', 'abcd efgh ijkl mnop');
    await press('onboard-back');
    await until(() => expect(title()).toBe('Choose your AI (optional)'));
    await press('onboard-skip');
    await until(() => expect(title()).toBe('Gmail (optional)'));
    expect(input('setup-gmail-password').value).toBe('abcd efgh ijkl mnop');
  });
});

describe('S5 browser', () => {
  it('lists the browsers found, selects the first, and names it on the primary', async () => {
    await open({ 'GET /api/apply/browser': () => ({ found: [{ id: 'chrome', name: 'Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', version: '131.0' }], selected: null }) });
    await toAi();
    await press('onboard-skip');
    await press('onboard-skip');
    await until(() => expect(title()).toBe('Auto-apply browser (optional)'));
    await until(() => expect(input('setup-browser-chrome').checked).toBe(true));
    expect(q('onboard-next')?.textContent?.trim()).toBe('Use Chrome');
  });

  it('preselects the browser auto-apply launches and saves a new choice by its path only (the PUT takes {path})', async () => {
    const brave = { id: 'brave', name: 'Brave', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', version: '131.1' };
    const edge = { id: 'edge', name: 'Edge', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', version: '131.0' };
    const doc = (sel: typeof brave) => ({ state: 'selected', found: [brave, edge], selected: { ...sel, source: 'chosen' }, overridden: false, message: null });
    await open({ 'GET /api/apply/browser': () => doc(brave), 'PUT /api/apply/browser': (b) => doc((b as { path: string }).path === edge.path ? edge : brave) });
    await toAi();
    await press('onboard-skip');
    await press('onboard-skip');
    await until(() => expect(title()).toBe('Auto-apply browser (optional)'));
    await until(() => expect(input('setup-browser-brave').checked).toBe(true));
    expect(q('onboard-next')?.textContent?.trim()).toBe('Use Brave');
    input('setup-browser-edge').click();
    await until(() => expect(q('onboard-next')?.textContent?.trim()).toBe('Use Edge'));
    await press('onboard-next');
    await until(() => expect(title()).toBe('Ready'));
    const puts = net.calls.filter((c) => c.method === 'PUT' && c.path === '/api/apply/browser');
    expect(puts.map((c) => c.body)).toEqual([{ path: edge.path }]);
  });

  it('keeping the browser in use saves nothing (an owner with Brave keeps it untouched)', async () => {
    const brave = { id: 'brave', name: 'Brave', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', version: null };
    await open({ 'GET /api/apply/browser': () => ({ state: 'selected', found: [brave], selected: { ...brave, source: 'detected' }, overridden: false, message: null }) });
    await toAi();
    await press('onboard-skip');
    await press('onboard-skip');
    await until(() => expect(q('onboard-next')?.textContent?.trim()).toBe('Use Brave'));
    await press('onboard-next');
    await until(() => expect(title()).toBe('Ready'));
    expect(net.calls.some((c) => c.method === 'PUT' && c.path === '/api/apply/browser')).toBe(false);
  });

  it('with auto-apply off (no browser routes), names the browser from the setup status or says it is off', async () => {
    await open({ 'GET /api/setup/status': () => status({ browser: { state: 'none_found', name: null } }) });
    await toAi();
    await press('onboard-skip');
    await press('onboard-skip');
    await until(() => expect(title()).toBe('Auto-apply browser (optional)'));
    await until(() => expect(q('setup-browser-current')?.textContent).toContain('Auto-apply is turned off'));
  });
});

describe('S6 Ready (D7)', () => {
  it('Find jobs finishes setup (setup_done) and opens Jobs; no tour opens', async () => {
    await open({ 'GET /api/setup/status': () => status({ profile: { roles: 2, schools: 1, skills: 8, empty: false } }) });
    await toAi();
    for (let i = 0; i < 3; i++) await press('onboard-skip');
    await until(() => expect(q('onboard-done')?.textContent?.trim()).toContain('Find jobs'));
    await press('onboard-done');
    await until(() => expect(onboarded).toHaveBeenCalled());
    expect(net.calls.find((c) => c.method === 'PUT' && c.path === '/api/account' && (c.body as { setup_done?: boolean }).setup_done === true)).toBeTruthy();
    expect(onboarded.mock.calls[0]![0].next).toBe('jobs');
    expect(dialog().open).toBe(false);
  });
});

describe('reload and Run setup again (D1)', () => {
  it('a reload resumes on the same step with the skipped steps kept', async () => {
    account.set({ name: 'Jordan Sample', email: 'jordan.sample@gmail.com', tour_done: false, setup_done: false });
    saveSession({ v: 2, mode: 'first-run', step: 'gmail', about: { phone: '', location: '', headline: '' }, links: emptyDraft(), import_id: null, ticked: [], skipped: ['ai'] });
    await open();
    expect(title()).toBe('Gmail (optional)');
  });

  it('replay-real starts at Your resume, and Esc closes it', async () => {
    account.set({ name: 'Jordan Sample', email: 'jordan.sample@gmail.com', tour_done: true, setup_done: true });
    await open({}, { mode: 'replay-real' });
    expect(title()).toBe('Your resume (optional)');
    const ev = new Event('cancel', { cancelable: true });
    dialog().dispatchEvent(ev);
    await settle();
    expect(dialog().open).toBe(false);
    expect(closed).toHaveBeenCalled();
  });
});

// ------------------------------------------------------------------ nudges and Settings

describe('the tutorial nudge waits for setup (D8)', () => {
  it('renders nothing while setup is not done', async () => {
    const { progressStore } = await import('../src/tutorials/progress');
    fakeFetch({ 'GET /api/tutorials/progress': () => ({ v: 1, progress: {}, nudges: [] }) });
    await progressStore.load();
    account.set({ name: 'A', email: 'a@example.com', tour_done: true, setup_done: false });
    const el = document.createElement('hud-tutorial-nudge') as HTMLElement & { area: string; updateComplete: Promise<unknown> };
    await import('../src/tutorials/hud-learn-this');
    el.area = 'jobs';
    document.body.append(el);
    await el.updateComplete;
    expect(el.shadowRoot!.querySelector('[data-testid="tutorial-nudge"]')).toBeNull();
    account.set({ name: 'A', email: 'a@example.com', tour_done: true, setup_done: true });
    await el.updateComplete;
    await until(() => expect(el.shadowRoot!.querySelector('[data-testid="tutorial-nudge"]')).toBeTruthy());
  });
});

describe('Settings → Account → Setup (hud spec)', () => {
  it('shows the checklist rows with a status each, and Run setup again', async () => {
    fakeFetch({ 'GET /api/setup/status': () => status({ setup_done: true }) });
    account.set({ name: 'A', email: 'a@example.com', tour_done: true, setup_done: true });
    await import('../src/stages/settings/tab-account');
    const el = document.createElement('hud-settings-account');
    document.body.append(el);
    await until(() => expect(el.querySelector('[data-testid="setup-checklist"]')).toBeTruthy());
    expect(el.querySelectorAll('[data-testid^="setup-row-"][data-done]')).toHaveLength(5);
    const again = vi.fn();
    window.addEventListener(HUD_EVENTS.setupAgain, again);
    el.querySelector<HTMLButtonElement>('[data-testid="setup-again"]')!.click();
    expect(again).toHaveBeenCalled();
    window.removeEventListener(HUD_EVENTS.setupAgain, again);
  });
});
