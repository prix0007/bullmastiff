// add-auto-apply B4 (design D14, D18.6, D22): Settings → Preferences → "Application answers" and
// the Privacy copy line. The model mirrors the server's D14 validation; the panel round-trips the
// defaults, shows invalid_defaults at the field, offers Retry, and has exactly one primary.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplyDefaults } from '../src/api';
import {
  checkDefaults,
  cloneDefaults,
  defaultsDirty,
  eeoFromSelect,
  eeoToSelect,
  emptyDefaults,
  fieldErrors,
  radioToBool,
  boolToRadio,
} from '../src/stages/settings/apply-defaults-model';
import '../src/stages/settings/hud-apply-answers';
import { applyContract } from './apply-contract';
import { fakeFetch, until } from './fake-fetch';

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('apply-defaults-model (D14)', () => {
  it('empty defaults are all null, and match the contract', () => {
    expect(emptyDefaults()).toEqual(applyContract('defaults-empty.json'));
  });

  it('clone is deep and dirty compares values', () => {
    const d = applyContract<ApplyDefaults>('defaults.json');
    const c = cloneDefaults(d);
    expect(c).toEqual(d);
    expect(defaultsDirty(c, d)).toBe(false);
    (c.eeo.disability as { label: string }).label = 'x';
    expect(defaultsDirty(c, d)).toBe(true);
    expect((d.eeo.disability as { label: string }).label).toBe('I do not want to answer');
  });

  it('validates notice period and salary as one line of 1-60 characters with no link or email', () => {
    const d = emptyDefaults();
    expect(checkDefaults(d)).toEqual({});
    expect(checkDefaults({ ...d, notice_period: '4 weeks' })).toEqual({});
    expect(checkDefaults({ ...d, salary_expectation: 'x'.repeat(61) }).salary_expectation).toBe('Keep it to 60 characters or fewer.');
    expect(checkDefaults({ ...d, notice_period: 'a\nb' }).notice_period).toBe('Keep it to one line.');
    expect(checkDefaults({ ...d, notice_period: 'me@example.com' }).notice_period).toBe('Leave out links and email addresses.');
    expect(checkDefaults({ ...d, notice_period: 'see https://x.example.com' }).notice_period).toBe('Leave out links and email addresses.');
  });

  it('validates an EEO label as 1-80 characters', () => {
    const d = emptyDefaults();
    d.eeo.race = { label: '' };
    d.eeo.gender = { label: 'y'.repeat(81) };
    const e = checkDefaults(d);
    expect(e['eeo.race']).toBe('Type the option exactly as the site shows it.');
    expect(e['eeo.gender']).toBe('Keep it to 80 characters or fewer, on one line.');
  });

  it('maps the server errors[] to field messages', () => {
    const body = applyContract<{ invalid_defaults: { body: unknown } }>('errors.json').invalid_defaults.body;
    expect(fieldErrors(body)).toEqual({ salary_expectation: 'Keep it to 60 characters or fewer.' });
    expect(fieldErrors(null)).toEqual({});
  });

  it('maps EEO choices and booleans to control values and back', () => {
    expect(eeoToSelect(null)).toBe('');
    expect(eeoToSelect('decline')).toBe('decline');
    expect(eeoToSelect({ label: 'Woman' })).toBe('label');
    expect(eeoFromSelect('', 'x')).toBeNull();
    expect(eeoFromSelect('decline', 'x')).toBe('decline');
    expect(eeoFromSelect('label', 'Woman')).toEqual({ label: 'Woman' });
    expect(boolToRadio(true)).toBe('yes');
    expect(boolToRadio(false)).toBe('no');
    expect(boolToRadio(null)).toBe('unset');
    expect(radioToBool('yes')).toBe(true);
    expect(radioToBool('no')).toBe(false);
    expect(radioToBool('unset')).toBeNull();
  });
});

type El = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

async function mount(): Promise<El> {
  const el = document.createElement('hud-apply-answers') as El;
  el.active = true;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const q = <T extends Element = HTMLElement>(el: Element, sel: string) => el.querySelector<T>(sel);

/** Press the busy button's own button. */
async function save(el: Element): Promise<void> {
  const host = q(el, '[data-testid="apply-answers-save"]') as HTMLElement & { updateComplete: Promise<boolean> };
  await host.updateComplete;
  host.shadowRoot!.querySelector<HTMLButtonElement>('button')!.click();
}

function typeInto(el: Element, sel: string, value: string): void {
  const input = q<HTMLInputElement>(el, sel)!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('hud-apply-answers (D18.6)', () => {
  it('loads, edits and saves: the PUT body is the ApplyDefaults shape', async () => {
    const want = applyContract<ApplyDefaults>('defaults.json');
    const f = fakeFetch({ 'GET /api/apply/defaults': () => ({ ...want, notice_period: null }), 'PUT /api/apply/defaults': (b) => b });
    const el = await mount();
    await until(() => expect(q(el, '[data-testid="apply-answers"]')).not.toBeNull());
    await until(() => expect(q(el, '#apply-notice')).not.toBeNull());
    expect(el.textContent).toContain('Application answers');
    expect(el.textContent).toContain('Used only by Auto-apply, and only for these questions. Never guessed.');
    typeInto(el, '#apply-notice', '4 weeks');
    await el.updateComplete;
    await save(el);
    await until(() => expect(f.calls.some((c) => c.method === 'PUT')).toBe(true));
    const put = f.calls.find((c) => c.method === 'PUT')!;
    expect(put.path).toBe('/api/apply/defaults');
    expect(put.body).toEqual(want);
  });

  it('shows a server invalid_defaults error at its field with aria-invalid', async () => {
    const bad = applyContract<{ invalid_defaults: { status: number; body: unknown } }>('errors.json').invalid_defaults;
    fakeFetch({ 'GET /api/apply/defaults': () => applyContract('defaults-empty.json'), 'PUT /api/apply/defaults': () => ({ status: 400, body: bad.body }) });
    const el = await mount();
    await until(() => expect(q(el, '#apply-salary')).not.toBeNull());
    typeInto(el, '#apply-salary', 'USD 70,000 per year');
    await el.updateComplete;
    await save(el);
    await until(() => expect(q(el, '#apply-salary')!.getAttribute('aria-invalid')).toBe('true'));
    const err = q(el, '#apply-salary-error')!;
    expect(err.textContent).toContain('Keep it to 60 characters or fewer.');
    expect(q(el, '#apply-salary')!.getAttribute('aria-describedby')).toContain('apply-salary-error');
  });

  it('a client-side check refuses before sending', async () => {
    const f = fakeFetch({ 'GET /api/apply/defaults': () => applyContract('defaults-empty.json'), 'PUT /api/apply/defaults': (b) => b });
    const el = await mount();
    await until(() => expect(q(el, '#apply-notice')).not.toBeNull());
    typeInto(el, '#apply-notice', 'me@example.com');
    await el.updateComplete;
    await save(el);
    await until(() => expect(q(el, '#apply-notice')!.getAttribute('aria-invalid')).toBe('true'));
    expect(f.calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('a failed save offers Retry, and Retry sends again', async () => {
    let n = 0;
    const f = fakeFetch({
      'GET /api/apply/defaults': () => applyContract('defaults-empty.json'),
      'PUT /api/apply/defaults': (b) => (++n === 1 ? { status: 500, body: { error: 'The disk is full.', code: 'internal' } } : b),
    });
    const el = await mount();
    await until(() => expect(q(el, '#apply-notice')).not.toBeNull());
    typeInto(el, '#apply-notice', '4 weeks');
    await el.updateComplete;
    await save(el);
    await until(() => expect(q(el, '[data-testid="apply-answers-error"]')).not.toBeNull());
    q(el, '[data-testid="apply-answers-error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(f.calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
    await until(() => expect(q(el, '[data-testid="apply-answers-error"]')).toBeNull());
  });

  it('a failed load shows the error with Retry', async () => {
    let n = 0;
    const f = fakeFetch({ 'GET /api/apply/defaults': () => (++n === 1 ? { status: 500, body: { error: 'Away.' } } : applyContract('defaults-empty.json')) });
    const el = await mount();
    await until(() => expect(q(el, '[data-testid="apply-answers-load-error"]')).not.toBeNull());
    q(el, '[data-testid="apply-answers-load-error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(q(el, '#apply-notice')).not.toBeNull());
    expect(f.calls.filter((c) => c.path === '/api/apply/defaults')).toHaveLength(2);
  });

  it('has one primary (Save), the radio groups, the EEO disclosure and a label field for "Use this answer"', async () => {
    const d = applyContract<ApplyDefaults>('defaults.json');
    fakeFetch({ 'GET /api/apply/defaults': () => d });
    const el = await mount();
    await until(() => expect(q(el, '#apply-notice')).not.toBeNull());
    const primaries = [...el.querySelectorAll('.btn.primary, hud-busy-button[variant="primary"]')];
    expect(primaries).toHaveLength(1);
    expect(primaries[0]!.getAttribute('data-testid')).toBe('apply-answers-save');
    expect(el.querySelectorAll('sl-radio-group')).toHaveLength(2);
    expect(q(el, 'details.disclosure summary')!.textContent).toContain('Voluntary self-identification');
    expect(el.querySelectorAll('details.disclosure sl-select')).toHaveLength(5);
    // disability is {label}: its exact-label field shows the label.
    expect(q<HTMLInputElement>(el, '#apply-eeo-disability-label')!.value).toBe('I do not want to answer');
    expect(q(el, '#apply-eeo-gender-label')).toBeNull();
  });
});

describe('Privacy & data copy (D22)', () => {
  it('lists the auto-apply browser profile and confirmation screenshots among what Delete everything removes', () => {
    const src = readFileSync(join(process.cwd(), 'src/stages/settings/tab-privacy.ts'), 'utf8');
    expect(src).toMatch(/<li>[^<]*the auto-apply browser profile and confirmation screenshots[^<]*<\/li>/);
  });
});
