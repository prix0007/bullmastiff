// desktop-ai-provider 8.1 and 9.1: Settings → Connections → AI. The provider is a radio group
// (API key, Claude Code (your own install), Off) in a fieldset; the key row reads
// "Key ending …a1F2 · saved in keychain" with Replace, Check and Remove; a cost line with its
// detail in an info tip; an optional monthly limit.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normaliseUsage, type AiStatus } from '../src/lib/ai-api';
import { aiOn, aiStatus } from '../src/lib/ai-state';
import { checkResult, costLine, keyActions, keyRowText, parseCap, providerOptions, providerRefusal, trimKey, CHECK_CANCEL_AFTER_MS } from '../src/stages/settings/ai-card-model';
import '../src/stages/settings/hud-settings-ai';
import { fakeFetch, until, type Call, type Handler } from './fake-fetch';
import { ensureSrStatus } from './helpers';

const base = (over: Partial<AiStatus> = {}): AiStatus => ({
  provider: 'api',
  model: 'claude-opus-5-5',
  key: { stored: true, last4: 'a1F2', source: 'keychain', unchecked: false },
  cli: { found: true, signed_in: true, version: '2.1.0', plan: 'max', outdated: false },
  state: 'ok',
  ...over,
});

const USAGE_TODAY = { api_usd_estimate: 0.42, calls: 3, tokens: 12000, cli_equivalent_usd: null, as_of: '2026-11-03', cap: 10 };
const USAGE_MONTH = { api_usd_estimate: 6.1, calls: 40, tokens: 300000, cli_equivalent_usd: 1.25, as_of: '2026-11-03', cap: 10 };

beforeEach(() => ensureSrStatus());
afterEach(() => {
  document.body.innerHTML = '';
  aiStatus.set(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('ai-card-model', () => {
  it('offers three providers, Claude Code labelled as your own install with its state in words', () => {
    const o = providerOptions(base());
    expect(o.map((x) => x.value)).toEqual(['api', 'claude-code', 'off']);
    expect(o.map((x) => x.label)).toEqual(['API key', 'Claude Code (your own install)', 'Off']);
    expect(o[1]!.note).toBe('Signed in · 2.1.0');
    expect(o[1]!.disabled).toBe(false);
    expect(providerOptions(base({ cli: { found: false, signed_in: false, version: null, plan: null, outdated: false } }))[1]).toMatchObject({ note: 'Not found on this computer', disabled: true });
    expect(providerOptions(base({ cli: { found: true, signed_in: false, version: '2.1.0', plan: null, outdated: false } }))[1]!.note).toBe('Signed out');
    expect(providerOptions(base({ cli: { found: true, signed_in: true, version: '0.9.0', plan: null, outdated: true } }))[1]!.note).toBe('Update Claude Code');
  });

  it('shows only the last four characters of the key, and where it is kept', () => {
    expect(keyRowText(base().key)).toBe('Key ending …a1F2 · saved in keychain');
    expect(keyRowText({ stored: true, last4: 'a1F2', source: 'keychain', unchecked: true })).toBe('Key ending …a1F2 · saved in keychain · not checked yet');
    expect(keyRowText({ stored: true, last4: 'zz99', source: 'env', unchecked: false })).toBe('Key ending …zz99 · developer override');
    expect(keyRowText({ stored: false, last4: null, source: null, unchecked: false })).toBeNull();
  });

  it('offers Replace, Check and Remove for a saved key, Check only for an override, nothing without a key', () => {
    expect(keyActions(base())).toEqual(['replace', 'check', 'remove']);
    expect(keyActions(base({ key: { stored: true, last4: 'zz99', source: 'env', unchecked: false } }))).toEqual(['check']);
    expect(keyActions(base({ key: { stored: false, last4: null, source: null, unchecked: false } }))).toEqual([]);
  });

  it('maps every check result to short copy, never colour alone', () => {
    expect(checkResult('ok')).toMatchObject({ text: 'Key works.', tone: 'ok' });
    expect(checkResult('invalid_key')).toMatchObject({ text: 'Anthropic rejected this key. Check you copied all of it.', tone: 'bad', invalid: true });
    expect(checkResult('no_credit').text).toBe('This key has no credit. Add credit in the Anthropic console.');
    expect(checkResult('rate_limited').text).toBe('Anthropic is busy. Try again in a minute.');
    expect(checkResult('offline')).toMatchObject({ text: "Can't reach Anthropic. Check your connection.", saveUnchecked: true });
    expect(checkResult('timeout')).toMatchObject({ text: 'Anthropic took too long to answer.', saveUnchecked: true });
    expect(checkResult('weird').text).toBe("Couldn't check the key.");
  });

  it('explains a refused provider switch', () => {
    expect(providerRefusal('no_key')).toBe('Add a key first.');
    expect(providerRefusal('cli_missing')).toBe("Claude Code wasn't found on this computer.");
    expect(providerRefusal('cli_signed_out')).toBe('Claude Code is signed out. Open it, sign in, then try again.');
    expect(providerRefusal('cli_outdated')).toBe('Update Claude Code, then try again.');
  });

  it('writes the cost line as an estimate', () => {
    expect(costLine(USAGE_TODAY, USAGE_MONTH)).toBe('≈ $0.42 today · $6.10 this month');
    expect(costLine(null, null)).toBeNull();
    expect(costLine({ ...USAGE_TODAY, api_usd_estimate: 0, calls: 0 }, { ...USAGE_MONTH, api_usd_estimate: 0, calls: 0 })).toBe('No AI use this month.');
  });

  it('reads the monthly limit in dollars, empty meaning none', () => {
    expect(parseCap('')).toEqual({ value: null, error: '' });
    expect(parseCap(' 10 ')).toEqual({ value: 10, error: '' });
    expect(parseCap('12.5')).toEqual({ value: 12.5, error: '' });
    expect(parseCap('-1').error).toBe('Enter an amount from 1 to 10,000 dollars, or leave it empty.');
    expect(parseCap('abc').error).toBe('Enter an amount from 1 to 10,000 dollars, or leave it empty.');
    expect(parseCap('0.5').error).toBe('Enter an amount from 1 to 10,000 dollars, or leave it empty.');
  });

  it('trims a pasted key', () => {
    expect(trimKey('  sk-ant-abc\n')).toBe('sk-ant-abc');
    expect(trimKey('"sk-ant-abc"')).toBe('sk-ant-abc');
  });
});

type El = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };
const q = <T extends HTMLElement = HTMLElement>(el: Element, id: string) => el.querySelector<T>(`[data-testid="${id}"]`);

async function mount(): Promise<El> {
  const el = document.createElement('hud-settings-ai') as El;
  el.active = true;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

function routes(initial: AiStatus, extra: Record<string, Handler> = {}) {
  let s = initial;
  const f = fakeFetch({
    'GET /api/ai/status': () => s,
    'GET /api/ai/usage': (_b, _p, full) => (full.includes('range=month') ? USAGE_MONTH : USAGE_TODAY),
    'PUT /api/ai/provider': (b) => {
      const p = (b as { provider: AiStatus['provider'] }).provider;
      if (p === 'api' && !s.key.stored) return { status: 409, body: { code: 'no_key', error: 'Add a key first.' } };
      s = { ...s, provider: p };
      return s;
    },
    ...extra,
  });
  return { ...f, now: () => s, put: (n: AiStatus) => (s = n) };
}

const sent = (calls: Call[], key: string) => calls.filter((c) => `${c.method} ${c.path}` === key);

describe('hud-settings-ai', () => {
  it('shows a loader, then the AI card with the provider radio group in a fieldset with a legend', async () => {
    routes(base());
    const el = await mount();
    expect(el.querySelector('hud-state[kind="loading"]')!.getAttribute('heading')).toBe('Checking AI…');
    await until(() => expect(el.querySelector('fieldset')).not.toBeNull());
    expect(q(el, 'settings-ai')!.querySelector('h2')!.textContent).toBe('AI');
    expect(el.querySelector('fieldset legend')!.textContent).toContain('Provider');
    const radios = [...el.querySelectorAll<HTMLInputElement>('fieldset input[type="radio"]')];
    expect(radios.map((r) => r.value)).toEqual(['api', 'claude-code', 'off']);
    expect(radios.every((r) => r.name === radios[0]!.name)).toBe(true);
    expect(radios.find((r) => r.checked)!.value).toBe('api');
    expect(q(el, 'ai-key-row')!.textContent).toContain('Key ending …a1F2 · saved in keychain');
    for (const id of ['ai-key-replace', 'ai-key-check', 'ai-key-remove']) expect(q(el, id)).not.toBeNull();
    // Status in words, never colour alone.
    expect(q(el, 'ai-status')!.textContent).toContain('On · API key');
  });

  it('shows an error with Retry when the status cannot load', async () => {
    const f = fakeFetch({ 'GET /api/ai/status': () => ({ status: 500, body: { error: 'boom' } }), 'GET /api/chat/status': () => ({ status: 500, body: { error: 'boom' } }) });
    const el = await mount();
    await until(() => expect(el.querySelector('hud-error')).not.toBeNull());
    expect(el.querySelector('hud-error')!.getAttribute('heading')).toBe("Couldn't load the AI settings");
    f.set('GET /api/ai/status', () => base());
    f.set('GET /api/ai/usage', () => USAGE_TODAY);
    el.querySelector('hud-error')!.dispatchEvent(new CustomEvent('hud-retry'));
    await until(() => expect(el.querySelector('fieldset')).not.toBeNull());
  });

  it('switching to Off updates every AI button without a reload, and back again', async () => {
    const f = routes(base());
    const el = await mount();
    await until(() => expect(el.querySelector('fieldset')).not.toBeNull());
    expect(aiOn()).toBe(true);
    const off = el.querySelector<HTMLInputElement>('input[value="off"]')!;
    off.checked = true;
    off.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => expect(sent(f.calls, 'PUT /api/ai/provider').map((c) => c.body)).toEqual([{ provider: 'off' }]));
    await until(() => expect(aiOn()).toBe(false));
    await until(() => expect(q(el, 'ai-status')!.textContent).toContain('Off'));
    const api = el.querySelector<HTMLInputElement>('input[value="api"]')!;
    api.checked = true;
    api.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => expect(aiOn()).toBe(true));
  });

  it('a refused switch puts the radio back and says why', async () => {
    const f = routes(base({ provider: 'off', cli: { found: true, signed_in: false, version: '2.1.0', plan: null, outdated: false } }), {
      'PUT /api/ai/provider': () => ({ status: 409, body: { code: 'cli_signed_out', error: 'x' } }),
    });
    const el = await mount();
    await until(() => expect(el.querySelector('fieldset')).not.toBeNull());
    const cc = el.querySelector<HTMLInputElement>('input[value="claude-code"]')!;
    cc.checked = true;
    cc.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => expect(q(el, 'ai-provider-error')!.textContent).toContain('Claude Code is signed out. Open it, sign in, then try again.'));
    expect(q(el, 'ai-provider-error')!.getAttribute('role')).toBe('alert');
    expect(el.querySelector<HTMLInputElement>('input[value="off"]')!.checked).toBe(true);
    expect(sent(f.calls, 'PUT /api/ai/provider')).toHaveLength(1);
  });

  it('picking API key with no key opens the key field and focuses it, sending nothing', async () => {
    const f = routes(base({ provider: 'off', key: { stored: false, last4: null, source: null, unchecked: false } }));
    const el = await mount();
    await until(() => expect(el.querySelector('fieldset')).not.toBeNull());
    const api = el.querySelector<HTMLInputElement>('input[value="api"]')!;
    api.checked = true;
    api.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => expect(document.activeElement).toBe(el.querySelector('#ai-key')));
    expect(sent(f.calls, 'PUT /api/ai/provider')).toHaveLength(0);
  });

  it('with no stored key but the API ready (env key or stand-in), Claude Code back to API key really switches', async () => {
    // The server's raw status: no stored key, yet `api_ready` says the API works without one.
    let s: Record<string, unknown> = {
      ...base({ provider: 'claude-code', key: { stored: false, last4: null, source: null, unchecked: false } }),
      api_ready: true,
    };
    const f = fakeFetch({
      'GET /api/ai/status': () => s,
      'GET /api/ai/usage': (_b, _p, full) => (full.includes('range=month') ? USAGE_MONTH : USAGE_TODAY),
      'PUT /api/ai/provider': (b) => {
        s = { ...s, provider: (b as { provider: string }).provider };
        return s;
      },
    });
    const el = await mount();
    await until(() => expect(el.querySelector('fieldset')).not.toBeNull());
    const api = el.querySelector<HTMLInputElement>('input[value="api"]')!;
    api.focus();
    api.checked = true;
    api.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => expect(sent(f.calls, 'PUT /api/ai/provider').map((c) => c.body)).toEqual([{ provider: 'api' }]));
    await until(() => expect(q(el, 'ai-status')!.textContent).toContain('On · API key'));
    // The status the switch answers keeps `api_ready`, so a later pick still switches.
    expect(aiStatus.get()?.api_ready).toBe(true);
    await until(() => expect(document.activeElement).toBe(el.querySelector('input[value="api"]')));
  });

  it('the key field is a password with a Show toggle', async () => {
    routes(base({ provider: 'off', key: { stored: false, last4: null, source: null, unchecked: false } }));
    const el = await mount();
    await until(() => expect(el.querySelector('#ai-key')).not.toBeNull());
    const input = el.querySelector<HTMLInputElement>('#ai-key')!;
    expect(input.type).toBe('password');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(el.querySelector(`label[for="ai-key"]`)).not.toBeNull();
    const show = q<HTMLButtonElement>(el, 'ai-key-show')!;
    expect(show.getAttribute('aria-pressed')).toBe('false');
    show.click();
    await el.updateComplete;
    expect(input.type).toBe('text');
    expect(show.getAttribute('aria-pressed')).toBe('true');
  });

  it('a rejected key is not saved: the field is marked invalid, focused and described by the short copy', async () => {
    const f = routes(base({ provider: 'off', key: { stored: false, last4: null, source: null, unchecked: false } }), {
      'PUT /api/ai/key': () => ({ status: 400, body: { code: 'invalid_key', error: 'invalid' } }),
    });
    const el = await mount();
    await until(() => expect(el.querySelector('#ai-key')).not.toBeNull());
    const input = el.querySelector<HTMLInputElement>('#ai-key')!;
    input.value = '  sk-ant-wrong  ';
    input.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>(el, 'ai-key-save')!.click();
    await until(() => expect(input.getAttribute('aria-invalid')).toBe('true'));
    expect(sent(f.calls, 'PUT /api/ai/key').map((c) => c.body)).toEqual([{ key: 'sk-ant-wrong' }]);
    const err = el.querySelector(`#${input.getAttribute('aria-describedby')!.split(' ').find((x) => x.endsWith('err'))}`)!;
    expect(err.textContent).toContain('Anthropic rejected this key. Check you copied all of it.');
    await until(() => expect(document.activeElement).toBe(input));
  });

  it('saving a good key selects the API key and shows only its last four characters', async () => {
    const f = routes(base({ provider: 'off', key: { stored: false, last4: null, source: null, unchecked: false } }));
    f.set('PUT /api/ai/key', () => {
      f.put(base());
      return { ok: true, check: 'ok', unchecked: false };
    });
    const el = await mount();
    await until(() => expect(el.querySelector('#ai-key')).not.toBeNull());
    const input = el.querySelector<HTMLInputElement>('#ai-key')!;
    input.value = 'sk-ant-api03-xxxxa1F2';
    input.dispatchEvent(new Event('input'));
    q<HTMLButtonElement>(el, 'ai-key-save')!.click();
    await until(() => expect(q(el, 'ai-key-row')!.textContent).toContain('Key ending …a1F2'));
    expect(el.textContent).not.toContain('sk-ant-api03');
    expect(aiOn()).toBe(true);
  });

  it('Check is a busy button with elapsed time and Cancel after 3 s, and its result is a status', async () => {
    let release!: (v: unknown) => void;
    const f = routes(base(), { 'POST /api/ai/key/validate': () => new Promise((r) => (release = r)) });
    const el = await mount();
    await until(() => expect(q(el, 'ai-key-check')).not.toBeNull());
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    q<HTMLButtonElement>(el, 'ai-key-check')!.click();
    await el.updateComplete;
    const btn = q<HTMLButtonElement>(el, 'ai-key-check')!;
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(q(el, 'ai-check-cancel')).toBeNull();
    vi.advanceTimersByTime(CHECK_CANCEL_AFTER_MS + 100);
    await el.updateComplete;
    expect(q(el, 'ai-check-cancel')).not.toBeNull();
    expect(q(el, 'ai-check-elapsed')!.textContent).toMatch(/3/);
    vi.useRealTimers();
    expect(sent(f.calls, 'POST /api/ai/key/validate').map((c) => c.body)).toEqual([{}]);
    release({ code: 'ok', models: ['claude-opus-5-5'] });
    await until(() => expect(q(el, 'ai-check-result')!.textContent).toContain('Key works.'));
    expect(q(el, 'ai-check-result')!.getAttribute('role')).toBe('status');
    expect(btn.getAttribute('aria-busy')).toBe('false');
  });

  it('Cancel stops a check', async () => {
    routes(base(), { 'POST /api/ai/key/validate': () => new Promise(() => {}) });
    const el = await mount();
    await until(() => expect(q(el, 'ai-key-check')).not.toBeNull());
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    q<HTMLButtonElement>(el, 'ai-key-check')!.click();
    vi.advanceTimersByTime(CHECK_CANCEL_AFTER_MS + 100);
    await el.updateComplete;
    vi.useRealTimers();
    q<HTMLButtonElement>(el, 'ai-check-cancel')!.click();
    await until(() => expect(q(el, 'ai-check-result')!.textContent).toContain('Check cancelled.'));
    expect(q(el, 'ai-key-check')!.getAttribute('aria-busy')).toBe('false');
  });

  it('Remove asks once more, then forgets the key and turns AI off', async () => {
    const f = routes(base());
    f.set('DELETE /api/ai/key', () => {
      f.put(base({ provider: 'off', key: { stored: false, last4: null, source: null, unchecked: false } }));
      return { ok: true };
    });
    const el = await mount();
    await until(() => expect(q(el, 'ai-key-remove')).not.toBeNull());
    q<HTMLButtonElement>(el, 'ai-key-remove')!.click();
    await el.updateComplete;
    expect(sent(f.calls, 'DELETE /api/ai/key')).toHaveLength(0);
    expect(q(el, 'ai-key-remove')!.getAttribute('aria-label')).toBe('Confirm: remove the API key');
    q<HTMLButtonElement>(el, 'ai-key-remove')!.click();
    await until(() => expect(sent(f.calls, 'DELETE /api/ai/key')).toHaveLength(1));
    await until(() => expect(aiOn()).toBe(false));
    await until(() => expect(q(el, 'ai-key-row')).toBeNull());
  });

  it('shows the cost line with its detail in an info tip', async () => {
    routes(base());
    const el = await mount();
    await until(() => expect(q(el, 'ai-cost')).not.toBeNull());
    expect(q(el, 'ai-cost')!.textContent).toContain('≈ $0.42 today · $6.10 this month');
    const tip = q(el, 'ai-cost')!.querySelector('hud-info-tip')!;
    expect(tip.getAttribute('text')).toContain('estimate');
    expect(tip.getAttribute('text')).toContain('2026-11-03');
  });

  it('the monthly limit has a unit and an example, refuses a bad amount and saves a good one', async () => {
    const f = routes(base(), { 'PUT /api/ai/settings': (b) => ({ ok: true, ...(b as object) }) });
    const el = await mount();
    await until(() => expect(el.querySelector('#ai-cap')).not.toBeNull());
    const cap = el.querySelector<HTMLInputElement>('#ai-cap')!;
    expect(cap.value).toBe('10');
    expect(el.querySelector('label[for="ai-cap"]')!.textContent).toContain('Monthly AI limit');
    expect(q(el, 'ai-cap-unit')!.textContent).toContain('USD');
    expect(el.querySelector('#ai-cap-help')!.textContent).toContain('e.g.');
    cap.value = '-3';
    cap.dispatchEvent(new Event('blur'));
    await until(() => expect(cap.getAttribute('aria-invalid')).toBe('true'));
    expect(sent(f.calls, 'PUT /api/ai/settings')).toHaveLength(0);
    cap.value = '25';
    cap.dispatchEvent(new Event('blur'));
    await until(() => expect(sent(f.calls, 'PUT /api/ai/settings').map((c) => c.body)).toEqual([{ monthly_cap_usd: 25 }]));
    expect(cap.getAttribute('aria-invalid')).toBe('false');
  });

  it('every action button is a 24px target or larger (the .btn class)', async () => {
    routes(base());
    const el = await mount();
    await until(() => expect(q(el, 'ai-key-remove')).not.toBeNull());
    for (const b of el.querySelectorAll('button')) expect(b.className).toMatch(/\bbtn\b/);
  });
});

describe('usage from the server (merge of ai-usage and ai-ui)', () => {
  it('reads the cap from the server shape {usd, reached, resumes}', () => {
    const flat = { api_usd_estimate: 6.1, calls: 40, tokens: 300000, cli_equivalent_usd: 1.25, as_of: '2026-12-13', cap: { usd: 10, reached: false, resumes: '2027-01-01' } };
    expect(normaliseUsage(flat).cap).toBe(10);
    expect(normaliseUsage({ ...flat, cap: { usd: null, reached: false, resumes: '2027-01-01' } }).cap).toBeNull();
    expect(normaliseUsage({ ...flat, cap: 10 }).cap).toBe(10);
  });
});
