// p4 T5: UI audit round 5 (docs/ux-audits/2026-12-06-round-5.md). The state and wiring findings
// (T2, T3, T5, T6, T8, T9, T10, T11, T12). The layout findings are measured in Brave by
// e2e/round5.spec.js.
import { afterEach, describe, expect, it } from 'vitest';
import { api, ApiError, NETWORK_MESSAGE } from '../src/api';
import '../src/components/hud-error';
import '../src/components/hud-confirm-delete';
import '../src/shell/hud-bell';
import '../src/stages/pipeline/hud-stage-pipeline';
import '../src/stages/settings/tab-learning';
import { learning } from '../src/stages/settings/learning-store';
import { switchHint } from '../src/stages/settings/learning-model';
import { funnelView, lineEditorLabel } from '../src/stages/resumes/resumes-model';
import { sendConfirmParts } from '../src/stages/outreach/logic';
import { reviewConfirmParts } from '../src/stages/letters/logic';
import { TOUR_STEPS } from '../src/shell/tour-steps';
import { TOAST_TIMEOUTS } from '../src/lib/toast';
import { deep, deepText, fakeFetch, until } from './fake-fetch';

type El = HTMLElement & { updateComplete: Promise<boolean>; route?: readonly string[]; active?: boolean };

const fail = () => ({ status: 500, body: { error: 'tracker locked (injected)' } });

afterEach(() => {
  document.body.innerHTML = '';
});

async function mountEl(tag: string, attrs: Record<string, string> = {}): Promise<El> {
  const el = document.createElement(tag) as El;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.append(el);
  await el.updateComplete;
  return el;
}

describe('T2: one error component, two variants', () => {
  it('block: an alert with the title, the cause and Retry (fires hud-retry); no Dismiss', async () => {
    const el = await mountEl('hud-error', { variant: 'block', heading: "Couldn't load your applications", message: 'tracker locked' });
    expect(el.getAttribute('role')).toBe('alert');
    const root = el.shadowRoot!;
    expect(root.querySelector('h3')?.textContent).toContain("Couldn't load your applications");
    expect(root.querySelector('.cause')?.textContent).toContain('Tracker locked'); // a sentence (round 9, W3)
    let retried = 0;
    el.addEventListener('hud-retry', () => retried++);
    root.querySelector<HTMLButtonElement>('button.retry')!.click();
    expect(retried).toBe(1);
    expect(root.querySelector('button.dismiss')).toBeNull();
  });

  it('banner: one line with Retry and Dismiss; Dismiss hides it and fires hud-dismiss; a new message shows it again', async () => {
    const el = await mountEl('hud-error', { variant: 'banner', heading: "Couldn't refresh the board", message: 'tracker locked', note: 'Showing what was loaded before.' });
    const root = el.shadowRoot!;
    expect(deepText(root)).toContain("Couldn't refresh the board: tracker locked. Showing what was loaded before.");
    expect(root.querySelector('button.retry')).not.toBeNull();
    let dismissed = 0;
    el.addEventListener('hud-dismiss', () => dismissed++);
    root.querySelector<HTMLButtonElement>('button.dismiss')!.click();
    await el.updateComplete;
    expect(dismissed).toBe(1);
    expect(el.hidden).toBe(true);
    el.setAttribute('message', 'disk full');
    await el.updateComplete;
    expect(el.hidden).toBe(false);
  });

  it('the Retry button can carry a test id and take focus', async () => {
    const el = (await mountEl('hud-error', { variant: 'banner', heading: 'x', message: 'y', 'retry-testid': 'learning-error-retry' })) as El & { focusRetry: () => void };
    expect(el.shadowRoot!.querySelector('[data-testid="learning-error-retry"]')).not.toBeNull();
    expect(typeof el.focusRetry).toBe('function');
  });

  it('server errors read as the plain cause: no "HUD server" prefix', async () => {
    fakeFetch({ 'GET /api/applications': fail, 'GET /api/stats': () => ({ status: 502 }) });
    const e = await api.applications.list().catch((x: unknown) => x as ApiError);
    expect(e).toBeInstanceOf(ApiError);
    expect((e as ApiError).message).toBe('tracker locked (injected)');
    const e2 = await api.stats().catch((x: unknown) => x as ApiError);
    expect((e2 as ApiError).message).not.toMatch(/HUD/);
    expect((e2 as ApiError).message).toContain('HTTP 502');
    expect(NETWORK_MESSAGE).not.toMatch(/HUD/);
  });

  it('Pipeline: a failed first load is the block variant; a failed refresh is the banner', async () => {
    const f = fakeFetch({ 'GET /api/applications': fail });
    const el = await mountEl('hud-stage-pipeline');
    el.route = [];
    await until(() => expect(deep(el.shadowRoot!, 'hud-error[variant="block"]')).not.toBeNull());
    expect(deep(el.shadowRoot!, 'hud-state[kind="error"]')).toBeNull();
    f.set('GET /api/applications', () => [{ id: 'a', job: 'Nova Labs', slug: 'a', status: 'applied', notes: '', created_ms: 1, updated_ms: Date.now(), builds: 1, downloads: 0, last_download_ms: null, report: { match_pct: 80 }, events: [] }]);
    deep<HTMLElement>(el.shadowRoot!, 'hud-error')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(deep(el.shadowRoot!, '[data-app-id="a"]')).not.toBeNull());
    f.set('GET /api/applications', fail);
    el.route = ['again'];
    await until(() => expect(deep(el.shadowRoot!, 'hud-error[variant="banner"][data-testid="refresh-error"]')).not.toBeNull());
  });
});

describe('T9: the notifications drawer error is the banner', () => {
  it('a failed load shows hud-error (banner) with Retry', async () => {
    fakeFetch({ 'GET /api/notifications': fail });
    const el = await mountEl('hud-bell');
    await until(() => expect(el.querySelector('[data-testid="notif-error"]')).not.toBeNull());
    const err = el.querySelector('[data-testid="notif-error"]')!;
    expect(err.localName).toBe('hud-error');
    expect(err.getAttribute('variant')).toBe('banner');
  });
});

describe('T3 + T11: Intel counts', () => {
  const by = (o: Record<string, number>) => ({ generated: 0, applied: 0, interview: 0, offer: 0, rejected: 0, archived: 0, ...o });
  it('while missions load or failed, Intel shows no numbers', () => {
    expect(funnelView(by({ generated: 2 }), false)).toEqual({ mode: 'pending' });
    expect(funnelView(null, true)).toEqual({ mode: 'pending' });
  });
  it('below 3 applications the counts are text, not bars', () => {
    expect(funnelView(by({ generated: 1, interview: 1 }), true)).toEqual({ mode: 'text', text: '1 generated · 1 interview' });
    expect(funnelView(by({}), true)).toEqual({ mode: 'text', text: 'No missions yet' });
  });
  it('from 3 up, bars', () => {
    expect(funnelView(by({ generated: 2, applied: 1 }), true)).toEqual({ mode: 'bars', max: 2 });
  });
});

describe('T5: Learning', () => {
  it('the switch hint describes the current state of the switch', () => {
    const st = { labelled: 1, min_events: 30, in_use: 'weights', use_learned: true };
    expect(switchHint(true, st)).toBe('On: a learned model ranks only after it beats your weights by 0.03 AUC. Now: your weights.');
    expect(switchHint(true, { ...st, labelled: 40 })).toBe('On: a learned model ranks only after it beats your weights by 0.03 AUC. Now: your weights.');
    expect(switchHint(true, { ...st, labelled: 40, in_use: 'learned' })).toBe('On: a learned model ranks only after it beats your weights by 0.03 AUC. Now: the learned model.');
    expect(switchHint(false, st)).toBe('Off: your weights always rank, whatever the model learns.');
  });

  it('on a load error, only the alert shows (no switch, no Retrain, no second "Not loaded")', async () => {
    learning.status.set(null);
    learning.loadError.set('');
    fakeFetch({ 'GET /api/learning/status': fail });
    const el = await mountEl('hud-settings-learning');
    el.active = true;
    await until(() => expect(el.querySelector('hud-error')).not.toBeNull());
    await el.updateComplete;
    expect(el.querySelector('[data-testid="learning-use"]')).toBeNull();
    expect(el.querySelector('[data-testid="learning-retrain"]')).toBeNull();
    expect((el.textContent ?? '').match(/Not loaded/g)).toBeNull();
  });

  it('with data and the switch on, the hint starts with "On:"', async () => {
    fakeFetch({ 'GET /api/learning/status': () => ({ labelled: 1, min_events: 30, in_use: 'weights', use_learned: true, decision: null }) });
    learning.status.set(null);
    const el = await mountEl('hud-settings-learning');
    el.active = true;
    await until(() => expect(el.querySelector<HTMLInputElement>('[data-testid="learning-use"]')?.checked).toBe(true));
    expect(el.querySelector('#learning-use-hint')?.textContent).toMatch(/^On:/);
  });

  it('while loading: a spinner, and the switch and Retrain are disabled', async () => {
    learning.status.set(null);
    learning.loadError.set('');
    fakeFetch({ 'GET /api/learning/status': () => new Promise(() => {}) });
    const el = await mountEl('hud-settings-learning');
    el.active = true;
    await el.updateComplete;
    await el.updateComplete;
    expect(el.querySelector('[data-testid="learning-loading"] .spin')).not.toBeNull();
    expect(el.querySelector('[data-testid="learning-loading"]')?.getAttribute('aria-busy')).toBe('true');
    expect(el.querySelector<HTMLInputElement>('[data-testid="learning-use"]')!.disabled).toBe(true);
    expect(el.querySelector<HTMLButtonElement>('[data-testid="learning-retrain"]')!.disabled).toBe(true);
  });
});

// button-intents: a resting delete is a red ghost (quiet: no border, no fill); armed it is solid red.
describe('T6: a resting delete is quiet; only the armed state is filled red', () => {
  it('resting: a red ghost; armed: solid danger + armed', async () => {
    const el = await mountEl('hud-confirm-delete', { item: 'mission Nova Labs', label: 'Delete' });
    const btn = () => el.shadowRoot!.querySelector<HTMLButtonElement>('button[part="button"]')!;
    expect(btn().classList.contains('ghost')).toBe(true);
    expect(btn().classList.contains('solid')).toBe(false);
    btn().click();
    await el.updateComplete;
    expect(btn().classList.contains('danger')).toBe(true);
    expect(btn().classList.contains('solid')).toBe(true);
    expect(btn().classList.contains('armed')).toBe(true);
  });

  it('icon-only: the trash icon with no visible label, named by aria-label', async () => {
    const el = await mountEl('hud-confirm-delete', { item: 'mission Nova Labs', label: 'Delete', 'icon-only': '' });
    const btn = el.shadowRoot!.querySelector('button')!;
    expect(btn.classList.contains('icon-only')).toBe(true);
    expect((btn.textContent ?? '').trim()).toBe('');
    expect(btn.getAttribute('aria-label')).toBe('Delete mission Nova Labs');
    btn.click();
    await el.updateComplete;
    // Armed (polish p7-1): the question, Cancel, then the named action last.
    expect(el.shadowRoot!.querySelector('.q')!.textContent).toBe('Delete?');
    expect([...el.shadowRoot!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Cancel: keep mission Nova Labs', 'Confirm: delete mission Nova Labs']);
  });
});

describe('T8: confirm labels keep the address as typed', () => {
  it('outreach: the object (the email) is separate from the lead, so it is not upper-cased', () => {
    const c = { id: 'c', app_id: 'a', name: 'Rita', email: 'rita@novalabs.example', role: '' } as never;
    expect(sendConfirmParts(c, { attach_pdf: true } as never)).toEqual({ lead: 'Confirm: send to ', object: 'rita@novalabs.example', tail: ' with resume' });
    expect(sendConfirmParts(undefined, { attach_pdf: false } as never)).toEqual({ lead: 'Confirm: send to ', object: 'this contact', tail: '' });
  });
  it('letters: the same for the review email', () => {
    expect(reviewConfirmParts({ name: 'Alex', email: 'alex@x.example' } as never)).toEqual({ lead: 'Confirm: email the draft to ', object: 'alex@x.example', tail: '' });
  });
});

describe('T10: the tour card for step 3 is placed clear of the whole command panel', () => {
  it('step 3 spotlights the job link and keeps clear of [data-tour="command"]', () => {
    const step = TOUR_STEPS.find((s) => s.title.startsWith('Paste a job'));
    expect(step?.target?.[0]).toBe('[data-testid="url-input"]');
    expect(step?.clear).toContain('[data-tour="command"]');
  });
});

describe('T12: smaller issues', () => {
  it('the line editor names the line in words, not by its internal id', () => {
    expect(lineEditorLabel({ id: 'skillgroup/3', section: 'Skills: Backend & APIs' })).toBe('Skills: Backend & APIs · comma-separated');
    expect(lineEditorLabel({ id: 'exp/0/b/2', section: 'Senior Data Analyst · Northwind Analytics' })).toBe('Senior Data Analyst · Northwind Analytics');
    expect(lineEditorLabel({ id: 'summary/0' })).toBe('Summary');
  });
  it('a plain success toast leaves after 4 s', () => {
    expect(TOAST_TIMEOUTS.ok).toBe(4_000);
  });
});
