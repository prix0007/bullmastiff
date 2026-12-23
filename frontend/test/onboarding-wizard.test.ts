// add-onboarding-sources, task 2.3: the wizard's About you, Your resume and Review steps (D1-D4,
// D12, D14, D21), now steps 1 and 2 of the six-step first-run setup (desktop-first-run D1): the
// Review saves and setup goes on to Choose your AI. The new steps are in first-run-setup.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplyResponse, ImportDoc, SourcesDoc } from '../src/api';
import { account } from '../src/lib/account';
import { resetAnnouncements } from '../src/lib/announce';
import { HUD_EVENTS } from '../src/lib/events';
import { toasts } from '../src/lib/toast';
import {
  SESSION_KEY,
  STEPS,
  canSkipDirect,
  clearSession,
  loadSession,
  needsWizard,
  nextStep,
  prevStep,
  saveSession,
  skipQuestion,
  stepNumber,
  validateAccount,
} from '../src/shell/onboarding-model';
import '../src/shell/hud-onboarding';
import type { HudOnboarding } from '../src/shell/hud-onboarding';
import { emptyDraft } from '../src/sources/links-model';
import { sandbox } from '../src/tutorials/sandbox';
import { contract } from './contract';
import { fakeFetch, until, type Handler } from './fake-fetch';
import { FakeXhr, installFakeXhr } from './fake-xhr';
import { ensureSrStatus, srStatus } from './helpers';

const IMP = 'imp-1765065600000-a1b2c3';
const sourcesDoc = () => contract<SourcesDoc>('sources-doc.json');
const importDoc = () => contract<ImportDoc>('import-doc.json');
// The profile already holds the name and email these tests type in step 1 (Test User), so they test
// the other details only; writing a new name and email is covered in wizard-w2.test.ts (d10-2).
const blankSources = (): SourcesDoc => ({
  ...sourcesDoc(),
  basics: { ...sourcesDoc().basics, name: 'Test User', email: 'test.user@example.com' },
  links: { linkedin: null, github: null, x: null, portfolio: null, other: [] },
  imports: [],
});

// ------------------------------------------------------------------ the model

describe('onboarding-model: steps and session (D3, D4)', () => {
  beforeEach(() => sessionStorage.clear());

  it('About you → Your resume → Review are steps 1 and 2 of six', () => {
    expect(STEPS.slice(0, 2).map((s) => [s.id, s.title])).toEqual([
      ['about', 'About you'],
      ['resume', 'Your resume (optional)'],
    ]);
    expect(nextStep('about')).toBe('resume');
    expect(nextStep('resume')).toBe('review');
    expect(nextStep('review')).toBe('ai');
    expect(prevStep('resume')).toBe('about');
    expect(stepNumber('review')).toBe(2);
  });

  it('keeps validateAccount as it was', () => {
    expect(validateAccount('', 'a@b.co')).toEqual({ name: 'Enter your name.' });
    expect(validateAccount('Test User', 'not-an-email').email).toBe('Enter a valid email, like you@example.com.');
  });

  it('skip goes straight on when nothing was added, else asks with counts', () => {
    expect(canSkipDirect(emptyDraft(), emptyDraft(), null)).toBe(true);
    const typed = { ...emptyDraft(), portfolio: 'https://jordan.example.com' };
    expect(canSkipDirect(typed, emptyDraft(), null)).toBe(false);
    expect(canSkipDirect(emptyDraft(), emptyDraft(), IMP)).toBe(false);
    expect(canSkipDirect(typed, typed, null)).toBe(true);
    expect(skipQuestion(1, true)).toBe('Discard the 1 link and the resume you added?');
    expect(skipQuestion(2, true)).toBe('Discard the 2 links and the resume you added?');
    expect(skipQuestion(2, false)).toBe('Discard the 2 links you added?');
    expect(skipQuestion(0, true)).toBe('Discard the resume you added?');
  });

  it('the session round-trips under bm.onboarding.v1 and never holds the file, its text or the proposals', () => {
    const s = { v: 2 as const, mode: 'first-run' as const, step: 'review' as const, about: { phone: '', location: 'Springfield, Illinois', headline: '' }, links: emptyDraft(), import_id: IMP, ticked: ['p3', 'p4', 'p9'], skipped: [] };
    saveSession(s);
    expect(Object.keys(JSON.parse(sessionStorage.getItem(SESSION_KEY)!)).sort()).toEqual(['about', 'import_id', 'links', 'mode', 'skipped', 'step', 'ticked', 'v']);
    expect(loadSession()).toEqual(s);
    clearSession();
    expect(loadSession()).toBeNull();
    sessionStorage.setItem(SESSION_KEY, '{"v":2}');
    expect(loadSession()).toBeNull();
    sessionStorage.setItem(SESSION_KEY, 'not json');
    expect(loadSession()).toBeNull();
  });

  it('the wizard shows for no account, or for an unfinished wizard in this tab', () => {
    expect(needsWizard(null)).toBe(true);
    expect(needsWizard({ name: 'A', email: 'a@example.com', tour_done: true })).toBe(false);
    saveSession({ v: 2, mode: 'first-run', step: 'resume', about: { phone: '', location: '', headline: '' }, links: emptyDraft(), import_id: null, ticked: [], skipped: [] });
    expect(needsWizard({ name: 'A', email: 'a@example.com', tour_done: false })).toBe(true);
  });
});

// ------------------------------------------------------------------ the component

let wiz: HudOnboarding;
let net: ReturnType<typeof fakeFetch>;
const onboarded = vi.fn();

const q = <T extends HTMLElement = HTMLElement>(id: string) => wiz.querySelector<T>(`[data-testid="${id}"]`);
const input = (id: string) => q<HTMLInputElement>(id)!;
const dialog = () => wiz.querySelector('dialog') as HTMLDialogElement;
const stepTitle = () => q('onboard-step-title')!.textContent?.trim();

async function type(id: string, value: string, blur = false): Promise<void> {
  const el = input(id);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  if (blur) el.dispatchEvent(new Event('blur'));
  await wiz.updateComplete;
}
async function press(id: string): Promise<void> {
  q<HTMLButtonElement>(id)!.click();
  await settle();
}
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await wiz.updateComplete;
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await wiz.updateComplete;
}

function routes(extra: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    'PUT /api/account': (b) => ({ ok: true, account: { ...(b as object), tour_done: false } }),
    'GET /api/profile/sources': () => blankSources(),
    'GET /api/profile/imports/imp-1765065600000-a1b2c3': () => importDoc(),
    'DELETE /api/profile/imports/imp-1765065600000-a1b2c3': () => ({ ok: true }),
    'PUT /api/profile/sources': () => contract('sources-put-response.json'),
    'POST /api/profile/undo': () => ({ undone: true }),
    ...extra,
  };
}

async function open(extra: Record<string, Handler> = {}, opts: { mode?: 'first-run' | 'replay' } = {}): Promise<boolean> {
  net = fakeFetch(routes(extra));
  wiz = document.createElement('hud-onboarding');
  wiz.suggested = { name: 'Your Name', email: 'you@example.com' };
  wiz.addEventListener('hud-onboarded', (e) => onboarded((e as CustomEvent).detail));
  document.body.append(wiz);
  const shown = await wiz.show(opts);
  await settle();
  // desktop-first-run: a new install opens on Welcome; Get started leads to About you.
  if (shown && q('onboard-start')) await press('onboard-start');
  return shown;
}

async function toStep2(): Promise<void> {
  await type('onboard-name', 'Test User');
  await type('onboard-email', 'test.user@example.com');
  await press('onboard-save');
  await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
}

async function uploadDemo(): Promise<void> {
  const file = new File(['%PDF-1.4'], 'demo-resume.pdf', { type: 'application/pdf' });
  const fi = input('resume-file');
  Object.defineProperty(fi, 'files', { value: [file], configurable: true });
  fi.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  FakeXhr.last!.uploadDone();
  FakeXhr.last!.respond(201, importDoc());
  await until(() => expect(q('resume-chip')).toBeTruthy());
}

const writes = () => net.calls.filter((c) => c.method !== 'GET');

beforeEach(() => {
  document.body.innerHTML = '';
  sessionStorage.clear();
  ensureSrStatus();
  resetAnnouncements();
  installFakeXhr();
  toasts.clear();
  onboarded.mockReset();
  account.set(null);
  sandbox.delayMs = 0;
});
afterEach(() => {
  sandbox.stop();
  vi.unstubAllGlobals();
});

describe('the wizard: first load (onboarding-wizard spec)', () => {
  it('opens on About you as a modal dialog with the step indicator, the name prefilled and focused', async () => {
    await open();
    expect(dialog().open).toBe(true);
    expect(dialog().dataset.testid).toBe('onboarding');
    const items = [...q('onboard-steps')!.querySelectorAll('li')];
    expect(items.map((li) => li.querySelector('.label')?.textContent?.trim())).toEqual(['About you', 'Your resume (optional)', 'Choose your AI (optional)', 'Gmail (optional)', 'Auto-apply browser (optional)', 'Ready']);
    expect(items[0]!.getAttribute('aria-current')).toBe('step');
    expect(q('onboard-steps')!.getAttribute('aria-label')).toBe('Setup progress');
    // The blank profile's stand-ins are not values (polish G8, w2-3), and not placeholders either:
    // a stand-in in the field reads as a filled value (desktop-first-run 8.1).
    expect(input('onboard-name').value).toBe('');
    expect(input('onboard-name').hasAttribute('placeholder')).toBe(false);
    expect(input('onboard-email').value).toBe('');
    expect(input('onboard-email').hasAttribute('placeholder')).toBe(false);
    // From Welcome, focus moves to the step's heading (desktop-first-run D1).
    expect(document.activeElement).toBe(q('onboard-step-title'));
    expect(wiz.textContent).toContain('Bullmastiff');
  });

  it('Esc does not dismiss it in first-run mode', async () => {
    await open();
    const ev = new Event('cancel', { cancelable: true });
    dialog().dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(dialog().open).toBe(true);
  });

  it('exactly one primary button per step', async () => {
    await open();
    expect(wiz.querySelectorAll('.wiz-foot .btn.primary')).toHaveLength(1);
    await toStep2();
    expect(wiz.querySelectorAll('.wiz-foot .btn.primary')).toHaveLength(1);
    await press('onboard-next');
    expect(wiz.querySelectorAll('.wiz-foot .btn.primary')).toHaveLength(1);
  });
});

describe('the wizard: About you', () => {
  it('an invalid email blocks Next, with the error under the field and focus on it; no account is saved', async () => {
    await open();
    await type('onboard-name', 'Test User');
    await type('onboard-email', 'not-an-email');
    await press('onboard-save');
    expect(stepTitle()).toBe('About you');
    expect(writes()).toEqual([]);
    expect(wiz.querySelector('#onboard-email-error')?.textContent).toBe('Enter a valid email, like you@example.com.');
    expect(input('onboard-email').getAttribute('aria-invalid')).toBe('true');
    expect(input('onboard-email').getAttribute('aria-describedby')).toBe('onboard-email-error');
    expect(document.activeElement).toBe(input('onboard-email'));
  });

  it('an invalid optional phone blocks Next too', async () => {
    await open();
    await type('onboard-name', 'Test User');
    await type('onboard-email', 'test.user@example.com');
    await type('onboard-phone', '12ab');
    await press('onboard-save');
    expect(wiz.querySelector('#onboard-phone-error')?.textContent).toBe('Enter a phone number with 7 to 15 digits, like +1 555 010 0199.');
    expect(document.activeElement).toBe(input('onboard-phone'));
    expect(writes()).toEqual([]);
  });

  it('several errors: both shown, the first focused, one announcement', async () => {
    await open();
    await type('onboard-name', '');
    await type('onboard-email', 'test.user@example.com');
    await type('onboard-phone', '12ab');
    await press('onboard-save');
    expect(wiz.querySelector('#onboard-name-error')).toBeTruthy();
    expect(wiz.querySelector('#onboard-phone-error')).toBeTruthy();
    expect(document.activeElement).toBe(input('onboard-name'));
    expect(srStatus()).toBe('2 fields need attention');
  });

  it('an error clears while typing', async () => {
    await open();
    await type('onboard-email', 'nope');
    await press('onboard-save');
    expect(input('onboard-email').getAttribute('aria-invalid')).toBe('true');
    await type('onboard-email', 'nope@');
    expect(input('onboard-email').getAttribute('aria-invalid')).toBe('false');
    expect(wiz.querySelector('#onboard-email-error')).toBeNull();
  });

  it('valid details save the account, then step 2 shows with its title focused and announced; the location is not written yet', async () => {
    await open();
    await type('onboard-location', 'Springfield, Illinois');
    await toStep2();
    expect(net.calls.find((c) => c.method === 'PUT' && c.path === '/api/account')?.body).toEqual({ name: 'Test User', email: 'test.user@example.com' });
    expect(net.calls.some((c) => c.path === '/api/profile/sources' && c.method === 'PUT')).toBe(false);
    expect(document.activeElement).toBe(q('onboard-step-title'));
    expect(srStatus()).toBe('Step 2 of 6: Your resume');
    expect(q('onboard-steps')!.querySelectorAll('li')[0]!.textContent).toContain('(done)');
  });

  it('a failed account save shows the error with Retry, and stays on step 1', async () => {
    await open({ 'PUT /api/account': () => ({ status: 500, body: { error: 'The store is locked' } }) });
    await type('onboard-name', 'Test User');
    await type('onboard-email', 'test.user@example.com');
    await press('onboard-save');
    await until(() => expect(q('onboard-error')?.textContent).toContain('The store is locked'));
    expect(stepTitle()).toBe('About you');
    net.set('PUT /api/account', (b) => ({ ok: true, account: { ...(b as object), tour_done: false } }));
    await press('onboard-retry');
    await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
  });

  it('Back then Next without changes does not save the account again', async () => {
    await open();
    await toStep2();
    await press('onboard-back');
    expect(document.activeElement).toBe(q('onboard-step-title'));
    await press('onboard-save');
    await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
    expect(net.calls.filter((c) => c.path === '/api/account' && c.method === 'PUT')).toHaveLength(1);
  });

  it('Enter in a text field acts as Next (the step is a form whose default button is Next)', async () => {
    await open();
    await type('onboard-name', 'Test User');
    await type('onboard-email', 'test.user@example.com');
    const form = input('onboard-email').form!;
    expect(form.querySelector('button[type="submit"]')?.getAttribute('data-testid')).toBe('onboard-save');
    form.requestSubmit();
    await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
  });
});

describe('the wizard: Your sources', () => {
  it('Skip with nothing entered goes straight to Review, which says no resume was added', async () => {
    await open();
    await toStep2();
    await press('onboard-skip');
    expect(stepTitle()).toBe('Review');
    expect(q('review-none')?.textContent).toContain('No resume added. You can import one later in Settings → Profile → Your links and resume.');
  });

  it('Skip after adding a link and a resume asks first; Keep them keeps; Discard deletes the upload', async () => {
    await open();
    await toStep2();
    await type('src-portfolio', 'https://jordan.example.com');
    await uploadDemo();
    await press('onboard-skip');
    expect(q('onboard-skip-ask')?.textContent).toContain('Discard the 1 link and the resume you added?');
    await until(() => expect(document.activeElement).toBe(q('onboard-skip-keep')));
    await press('onboard-skip-keep');
    expect(q('onboard-skip-ask')).toBeNull();
    expect(stepTitle()).toBe('Your resume (optional)');
    expect(input('src-portfolio').value).toBe('https://jordan.example.com');
    await press('onboard-skip');
    await press('onboard-skip-confirm');
    await until(() => expect(stepTitle()).toBe('Review'));
    expect(net.calls.some((c) => c.method === 'DELETE' && c.path === `/api/profile/imports/${IMP}`)).toBe(true);
    expect(q('review-typed')?.textContent ?? '').not.toContain('jordan.example.com');
  });

  it('Next with an invalid LinkedIn link stays, with the error and focus on the field', async () => {
    await open();
    await toStep2();
    await type('src-linkedin', 'https://www.linkedin.com/company/example');
    await press('onboard-next');
    expect(stepTitle()).toBe('Your resume (optional)');
    expect(input('src-linkedin').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(input('src-linkedin'));
  });

  it('Back keeps the typed link, and Next brings it back', async () => {
    await open();
    await toStep2();
    await type('src-github', 'https://github.com/demo-jordan-sample');
    await press('onboard-back');
    expect(stepTitle()).toBe('About you');
    await press('onboard-save');
    await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
    expect(input('src-github').value).toBe('https://github.com/demo-jordan-sample');
    expect(document.activeElement).toBe(q('onboard-step-title'));
  });

  it('prefills links from the profile (an invalid stored link marked Needs https)', async () => {
    await open({ 'GET /api/profile/sources': () => sourcesDoc() });
    await toStep2();
    expect(input('src-portfolio').value).toBe('https://jordan.example.com');
    expect(wiz.textContent).toContain('Needs https');
  });
});

describe('the wizard: Review and save', () => {
  it('Save writes typed details, links and ticked proposals in one apply, then goes on to the AI step with a toast and Undo', async () => {
    const applied: ApplyResponse = { ...contract<ApplyResponse>('apply-response.json'), applied: { basics: 1, links: 1, roles: 0, bullets: 0, education: 1, skills: 1, headlines: 0 } };
    let body: unknown;
    await open({ [`POST /api/profile/imports/${IMP}/apply`]: (b) => ((body = b), applied) });
    await type('onboard-location', 'Springfield, Illinois');
    await toStep2();
    await type('src-portfolio', 'https://jordan.example.com');
    await uploadDemo();
    await press('onboard-next');
    expect(stepTitle()).toBe('Review');
    expect(q('review-typed')?.textContent).toContain('Springfield, Illinois');
    expect(q('review-typed')?.textContent).toContain('https://jordan.example.com');
    // Keep two proposals ticked: education and one skills group (unticking a role unticks its bullets).
    for (const id of ['p3', 'p5', 'p6', 'p8', 'p9', 'p12', 'p17', 'p18']) {
      const b = input(`import-check-${id}`);
      if (b.checked) b.click();
    }
    await settle();
    expect(input('import-check-p4').disabled).toBe(true);
    expect(input('import-check-p7').disabled).toBe(true);
    const save = q<HTMLButtonElement>('onboard-finish')!;
    expect(save.textContent).toContain('Save and continue');
    save.click();
    await wiz.updateComplete;
    expect(save.getAttribute('aria-busy')).toBe('true');
    expect(save.textContent).toContain('Saving…');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
    expect(body).toEqual({
      accepted: ['p15', 'p16'],
      profile_rev: '3f9a1c0d5e7b2a64',
      sources: { basics: { location: 'Springfield, Illinois' }, links: { linkedin: null, github: null, x: null, portfolio: 'https://jordan.example.com', other: [] } },
    });
    expect(net.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/api/profile'))).toHaveLength(1);
    // In the dialog (the modal makes a toast's Undo unreachable), as a live region with Undo.
    expect(q('onboard-saved')?.textContent).toContain('Saved to your profile: 4 entries');
    expect(q('onboard-saved')?.getAttribute('role')).toBe('status');
    expect(q('onboard-undo')?.textContent?.trim()).toBe('Undo');
    // Setup goes on (desktop-first-run D1): the dialog stays, on the AI step.
    expect(dialog().open).toBe(true);
    expect(loadSession()?.step).toBe('ai');
  });

  it('without an import, Save uses PUT /api/profile/sources', async () => {
    await open();
    await type('onboard-headline', 'Data Analyst');
    await toStep2();
    await press('onboard-next');
    await press('onboard-finish');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
    const put = net.calls.find((c) => c.method === 'PUT' && c.path === '/api/profile/sources');
    expect(put?.body).toEqual({ basics: { headline: 'Data Analyst' }, profile_rev: '3f9a1c0d5e7b2a64' });
  });

  it('nothing to save: the button reads Continue and writes nothing', async () => {
    await open();
    await toStep2();
    await press('onboard-skip');
    expect(q('onboard-finish')?.textContent).toContain('Continue');
    const before = writes().length;
    await press('onboard-finish');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
    expect(writes().length).toBe(before);
  });

  it('a failed save shows the error with Retry above the footer, keeps the ticks, and Retry closes on success', async () => {
    await open({ 'PUT /api/profile/sources': () => ({ status: 500, body: { error: 'Disk full' } }) });
    await type('onboard-headline', 'Data Analyst');
    await toStep2();
    await press('onboard-next');
    await press('onboard-finish');
    await until(() => expect(q('review-error')).toBeTruthy());
    expect(q('review-error')!.getAttribute('message')).toContain('Disk full');
    expect(dialog().open).toBe(true);
    net.set('PUT /api/profile/sources', () => contract('sources-put-response.json'));
    q('review-error')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
  });

  it('a ticked role with no bullet: Save focuses the error and sends nothing', async () => {
    await open();
    await toStep2();
    await uploadDemo();
    await press('onboard-next');
    // The role starts ticked with its bullets: untick both bullets, keep the role.
    input('import-check-p10').click();
    input('import-check-p11').click();
    await settle();
    expect(input('import-check-p9').checked).toBe(true);
    const before = net.calls.length;
    await press('onboard-finish');
    expect(net.calls.length).toBe(before);
    await until(() => expect(document.activeElement?.getAttribute('data-testid')).toBe('import-role-error'));
  });

  it('profile_changed reloads the import, keeps the ticks that still exist, and says so', async () => {
    await open({ [`POST /api/profile/imports/${IMP}/apply`]: () => ({ status: 409, body: contract('error-profile-changed.json') }) });
    await toStep2();
    await uploadDemo();
    await press('onboard-next');
    await press('onboard-finish');
    await until(() => expect(q('review-error')?.getAttribute('message')).toContain('Your profile changed since this was read. Check the list and save again.'));
    expect(net.calls.filter((c) => c.method === 'GET' && c.path === `/api/profile/imports/${IMP}`)).toHaveLength(1);
    expect(input('import-check-p3').checked).toBe(true);
  });
});

describe('the wizard: reload in the same tab (D3)', () => {
  it('reopens on step 3 with the same proposals and ticks', async () => {
    saveSession({ v: 2, mode: 'first-run', skipped: [], step: 'review', about: { phone: '', location: '', headline: '' }, links: emptyDraft(), import_id: IMP, ticked: ['p3', 'p9', 'p10'] });
    account.set({ name: 'Test User', email: 'test.user@example.com', tour_done: false });
    await open();
    await until(() => expect(q('import-check-p9')).toBeTruthy());
    expect(stepTitle()).toBe('Review');
    expect(input('import-check-p9').checked).toBe(true);
    expect(input('import-check-p10').checked).toBe(true);
    expect(input('import-check-p3').checked).toBe(true);
    expect(input('import-check-p4').checked).toBe(false);
  });

  it('stores the step as the user moves, and clears it when finished', async () => {
    await open();
    await toStep2();
    expect(loadSession()?.step).toBe('resume');
    await press('onboard-skip');
    expect(loadSession()?.step).toBe('review');
    await press('onboard-finish');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
    expect(loadSession()?.step).toBe('ai');
  });
});

describe('the wizard: replay mode (D21)', () => {
  it('is refused outside the tutorial sandbox', async () => {
    expect(await open({}, { mode: 'replay' })).toBe(false);
    expect(dialog()?.open ?? false).toBe(false);
  });

  it('in the sandbox: demo person, the chip, Close; Esc closes, signals, and writes no session', async () => {
    sandbox.start();
    const help = document.createElement('button');
    help.dataset.testid = 'help-menu';
    document.body.append(help);
    const signals: string[] = [];
    window.addEventListener(HUD_EVENTS.tutorialSignal, (e) => signals.push((e as CustomEvent<{ name: string }>).detail.name));
    expect(await open({}, { mode: 'replay' })).toBe(true);
    expect(input('onboard-name').value).toBe('Jordan Sample');
    expect(wiz.textContent).toContain('Tutorial · demo data');
    expect(q('onboard-close')).toBeTruthy();
    await press('onboard-save');
    await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
    expect(net.calls.some((c) => c.path === '/api/account')).toBe(false);
    expect(sessionStorage.getItem(SESSION_KEY)).toBeNull();
    const ev = new Event('cancel', { cancelable: true });
    dialog().dispatchEvent(ev);
    await settle();
    expect(dialog()?.open ?? false).toBe(false);
    expect(signals).toContain('onboarding:replay-closed');
    expect(document.activeElement).toBe(help);
    expect(onboarded).not.toHaveBeenCalled();
  });

  it('Finish in replay closes without any write', async () => {
    sandbox.start();
    await open({}, { mode: 'replay' });
    await press('onboard-save');
    await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
    await press('onboard-next');
    expect(q('onboard-finish')?.textContent).toContain('Finish');
    await press('onboard-finish');
    expect(dialog()?.open ?? false).toBe(false);
    expect(net.calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });
});

describe('review round 1 (code and UX review findings)', () => {
  it('HIGH: the replay wizard closes when the tutorial sandbox stops, so it can never upload a real file', async () => {
    sandbox.start();
    await open({}, { mode: 'replay' });
    await press('onboard-save');
    await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
    sandbox.stop();
    await settle();
    expect(dialog()?.open ?? false).toBe(false);
    expect(q('resume-choose')).toBeNull();
  });

  it('HIGH: when the stored links could not be read, step 2 says so with Retry, and no links are sent until they are known', async () => {
    await open({ 'GET /api/profile/sources': () => ({ status: 500, body: { error: 'Profile unreadable' } }) });
    await toStep2();
    await until(() => expect(q('sources-load-error')).toBeTruthy());
    expect(q('src-portfolio')).toBeNull();
    // Next and Skip still work: nothing about links is sent.
    net.set('GET /api/profile/sources', () => sourcesDoc());
    q('sources-load-error')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(input('src-portfolio').value).toBe('https://jordan.example.com'));
  });

  it('HIGH: Save reads the profile first when it was not read, and compares the details with it', async () => {
    let fail = true;
    await open({ 'GET /api/profile/sources': () => (fail ? { status: 500, body: { error: 'x' } } : { ...blankSources(), basics: { ...blankSources().basics, phone: '+1 555 010 0199' } }) });
    await type('onboard-headline', 'Data Analyst');
    await toStep2();
    fail = false;
    await press('onboard-skip');
    await press('onboard-finish');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
    const put = net.calls.find((c) => c.method === 'PUT' && c.path === '/api/profile/sources');
    expect(put?.body).toEqual({ basics: { headline: 'Data Analyst' }, profile_rev: '3f9a1c0d5e7b2a64' });
  });

  it('MEDIUM: Save is not offered while the resume entries are loading or failed to load', async () => {
    saveSession({ v: 2, mode: 'first-run', skipped: [], step: 'review', about: { phone: '', location: '', headline: '' }, links: emptyDraft(), import_id: IMP, ticked: [] });
    account.set({ name: 'Test User', email: 'test.user@example.com', tour_done: false });
    await open({ [`GET /api/profile/imports/${IMP}`]: () => ({ status: 500, body: { error: 'Busy disk' } }) });
    await until(() => expect(q('review-load-error')).toBeTruthy());
    expect(q('onboard-finish')!.getAttribute('aria-disabled')).toBe('true');
    await press('onboard-finish');
    expect(onboarded).not.toHaveBeenCalled();
  });
});

describe('review round 1, follow-up', () => {
  it('with nothing typed or ticked, Finish closes even when the profile could not be read', async () => {
    await open({ 'GET /api/profile/sources': () => ({ status: 404, body: { error: 'Not found' } }) });
    // The profile's own name and email (the account's suggestion): nothing new to write (wizard-w2).
    await type('onboard-name', 'Your Name');
    await type('onboard-email', 'you@example.com');
    await press('onboard-save');
    await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
    await press('onboard-skip');
    await press('onboard-finish');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
  });
});
