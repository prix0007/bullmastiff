// wizard-w2 (round-15 audit d10): the setup wizard writes the name and email typed in step 1
// (d10-2), the Skip question's Keep button agrees in number (d10-7), and the step indicator marks
// done steps with a check (d10-8). Fake fetch and XHR, the contract JSON, fictional data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ImportDoc, SourcesDoc } from '../src/api';
import { account } from '../src/lib/account';
import { resetAnnouncements } from '../src/lib/announce';
import { toasts } from '../src/lib/toast';
import '../src/shell/hud-onboarding';
import type { HudOnboarding } from '../src/shell/hud-onboarding';
import { buildApplyRequest, stepOneTyped } from '../src/sources/import-model';
import { contract } from './contract';
import { fakeFetch, until, type Handler } from './fake-fetch';
import { FakeXhr, installFakeXhr } from './fake-xhr';
import { ensureSrStatus } from './helpers';

const IMP = 'imp-1765065600000-a1b2c3';
const importDoc = () => contract<ImportDoc>('import-doc.json');
/** The blank profile (tests/fixtures/sources/blank-profile.toml): placeholder name and email, no links. */
const blankSources = (): SourcesDoc => ({ ...contract<SourcesDoc>('sources-doc.json'), links: { linkedin: null, github: null, x: null, portfolio: null, other: [] }, imports: [] });

let wiz: HudOnboarding;
let net: ReturnType<typeof fakeFetch>;
const onboarded = vi.fn();
const q = <T extends HTMLElement = HTMLElement>(id: string) => wiz.querySelector<T>(`[data-testid="${id}"]`);
const input = (id: string) => q<HTMLInputElement>(id)!;
const stepTitle = () => q('onboard-step-title')!.textContent?.trim();

async function settle(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await wiz.updateComplete;
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await wiz.updateComplete;
}
async function type(id: string, value: string): Promise<void> {
  const el = input(id);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await wiz.updateComplete;
}
async function press(id: string): Promise<void> {
  q<HTMLButtonElement>(id)!.click();
  await settle();
}

async function open(extra: Record<string, Handler> = {}): Promise<void> {
  net = fakeFetch({
    'PUT /api/account': (b) => ({ ok: true, account: { ...(b as object), tour_done: false } }),
    'GET /api/profile/sources': () => blankSources(),
    [`GET /api/profile/imports/${IMP}`]: () => importDoc(),
    [`DELETE /api/profile/imports/${IMP}`]: () => ({ ok: true }),
    'PUT /api/profile/sources': () => contract('sources-put-response.json'),
    [`POST /api/profile/imports/${IMP}/apply`]: () => contract('apply-response.json'),
    ...extra,
  });
  wiz = document.createElement('hud-onboarding');
  wiz.suggested = { name: 'Your Name', email: 'you@example.com' };
  wiz.addEventListener('hud-onboarded', (e) => onboarded((e as CustomEvent).detail));
  document.body.append(wiz);
  await wiz.show();
  await settle();
  // desktop-first-run: a new install opens on Welcome; Get started leads to About you.
  if (q('onboard-start')) await press('onboard-start');
}

async function toStep2(name = 'Jordan Sample', email = 'jordan.sample@example.com'): Promise<void> {
  await type('onboard-name', name);
  await type('onboard-email', email);
  await press('onboard-save');
  await until(() => expect(stepTitle()).toBe('Your resume (optional)'));
}

async function uploadDemo(): Promise<void> {
  const fi = input('resume-file');
  Object.defineProperty(fi, 'files', { value: [new File(['%PDF-1.4'], 'demo-resume.pdf', { type: 'application/pdf' })], configurable: true });
  fi.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  FakeXhr.last!.uploadDone();
  FakeXhr.last!.respond(201, importDoc());
  await until(() => expect(q('resume-chip')).toBeTruthy());
}

beforeEach(() => {
  document.body.innerHTML = '';
  sessionStorage.clear();
  ensureSrStatus();
  resetAnnouncements();
  installFakeXhr();
  toasts.clear();
  onboarded.mockReset();
  account.set(null);
});

describe('wizard-w2 d10-2: the step-1 name and email reach the profile', () => {
  it('import-model: step-1 values make the resume name and email conflicts, even when not sent', () => {
    const doc = importDoc();
    const ticked = new Set(['p1', 'p2', 'p15']);
    const typed = stepOneTyped(undefined, { name: 'Jordan Sample', email: 'jordan.sample@example.com' });
    expect(typed).toEqual({ basics: { name: 'Jordan Sample', email: 'jordan.sample@example.com' } });
    const req = buildApplyRequest(doc, ticked, undefined, typed);
    expect(req.accepted).toEqual(['p15']);
    expect(req.sources).toBeUndefined();
  });

  it('Review lists Name and Email under From you with what they replace; the resume ones are disabled', async () => {
    await open();
    await toStep2();
    await uploadDemo();
    await press('onboard-next');
    expect(stepTitle()).toBe('Review');
    const typed = q('review-typed')!.textContent!;
    expect(typed).toContain('Name');
    expect(typed).toContain('Jordan Sample');
    // The blank profile's stand-ins are not named as replaced (polish G8, w2-3).
    expect(typed).not.toContain('Replaces: Your Name');
    expect(typed).toContain('jordan.sample@example.com');
    expect(typed).not.toContain('Replaces: you@example.com');
    for (const id of ['p1', 'p2']) {
      expect(input(`import-check-${id}`).disabled).toBe(true);
      expect(input(`import-check-${id}`).checked).toBe(false);
      const item = wiz.querySelector(`[data-testid="import-item"][data-id="${id}"]`)!;
      expect(item.textContent).toContain('You typed this in step 1');
    }
  });

  it('the single apply carries the name and email, never p1 or p2, and the toast keeps Undo', async () => {
    let body: { accepted: string[]; sources?: { basics?: Record<string, unknown> } } | undefined;
    await open({ [`POST /api/profile/imports/${IMP}/apply`]: (b) => ((body = b as typeof body), contract('apply-response.json')) });
    await toStep2();
    await uploadDemo();
    await press('onboard-next');
    await press('onboard-finish');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
    expect(body!.sources!.basics).toEqual({ name: 'Jordan Sample', email: 'jordan.sample@example.com' });
    expect(body!.accepted).not.toContain('p1');
    expect(body!.accepted).not.toContain('p2');
    expect(net.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/api/profile'))).toHaveLength(1);
    expect(q('onboard-saved')?.textContent).toContain('Saved to your profile');
    expect(q('onboard-undo')?.textContent?.trim()).toBe('Undo');
  });

  it('without an import, Save to profile PUTs the name and email', async () => {
    await open();
    await toStep2();
    await press('onboard-skip');
    expect(q('onboard-finish')!.textContent).toContain('Save and continue');
    await press('onboard-finish');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
    const put = net.calls.find((c) => c.method === 'PUT' && c.path === '/api/profile/sources');
    expect(put?.body).toEqual({ basics: { name: 'Jordan Sample', email: 'jordan.sample@example.com' }, profile_rev: '3f9a1c0d5e7b2a64' });
    expect(q('onboard-saved')?.querySelector('span')?.textContent).toBe('Saved to your profile: 2 entries');
  });

  it('a name and email equal to the profile (spacing and email case aside) are not sent, and Finish makes no write', async () => {
    await open({ 'GET /api/profile/sources': () => ({ ...blankSources(), basics: { ...blankSources().basics, name: 'Jordan Sample', email: 'jordan.sample@example.com' } }) });
    await toStep2('  Jordan   Sample ', 'Jordan.Sample@Example.com');
    await press('onboard-skip');
    expect(q('review-typed')!.textContent).toContain('Nothing new from steps 1 and 2.');
    expect(q('onboard-finish')!.textContent).toContain('Continue');
    await press('onboard-finish');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
    expect(net.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/api/profile'))).toHaveLength(0);
  });

  it('with the profile unread, Save reads it first and compares the name with it', async () => {
    let fail = true;
    await open({ 'GET /api/profile/sources': () => (fail ? { status: 500, body: { error: 'x' } } : blankSources()) });
    await toStep2();
    fail = false;
    await press('onboard-skip');
    await press('onboard-finish');
    await until(() => expect(stepTitle()).toBe('Choose your AI (optional)'));
    const put = net.calls.find((c) => c.method === 'PUT' && c.path === '/api/profile/sources');
    expect(put?.body).toEqual({ basics: { name: 'Jordan Sample', email: 'jordan.sample@example.com' }, profile_rev: '3f9a1c0d5e7b2a64' });
  });
});

describe('wizard-w2 d10-7: the Skip question agrees in number', () => {
  it('one item: Keep it', async () => {
    await open();
    await toStep2();
    await uploadDemo();
    await press('onboard-skip');
    expect(q('onboard-skip-ask')!.textContent).toContain('Discard the resume you added?');
    expect(q('onboard-skip-keep')!.textContent!.trim()).toBe('Keep it');
  });

  it('one link: Keep it; a link and the resume: Keep them', async () => {
    await open();
    await toStep2();
    await type('src-portfolio', 'https://jordan.example.com');
    await press('onboard-skip');
    expect(q('onboard-skip-keep')!.textContent!.trim()).toBe('Keep it');
    await press('onboard-skip-keep');
    await uploadDemo();
    await press('onboard-skip');
    expect(q('onboard-skip-keep')!.textContent!.trim()).toBe('Keep them');
  });
});

describe('wizard-w2 d10-8: the step indicator', () => {
  it('done steps show a check and are not current; only the current step is marked current', async () => {
    await open();
    const items = () => [...q('onboard-steps')!.querySelectorAll('li')];
    expect(items()[0]!.querySelector('sl-icon')).toBeNull();
    await toStep2();
    await press('onboard-next');
    expect(stepTitle()).toBe('Review');
    // The review is part of step 2 (desktop-first-run D1): About you is done, Your resume current.
    const [about, review] = items();
    for (const li of [about!]) {
      expect(li.classList.contains('done')).toBe(true);
      expect(li.getAttribute('aria-current')).toBeNull();
      expect(li.querySelector('sl-icon')?.getAttribute('name')).toBe('check2');
      expect(li.querySelector('.dot')).toBeNull();
      expect(li.textContent).toContain('(done)');
    }
    expect(review!.getAttribute('aria-current')).toBe('step');
    expect(review!.querySelector('.dot')).toBeTruthy();
    expect(review!.querySelector('sl-icon')).toBeNull();
  });
});
