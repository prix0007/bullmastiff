// job-index phase E (task 5.3): Settings → Job sources → Aggregators. Per provider: masked key
// fields, Save (green), Remove (red), Test connection (blue), a status line and the sign-up link;
// the place the searches name; errors at the field; nothing echoes a key. Jobs cards from an
// aggregator carry the provider's attribution ("Jobs by Adzuna" linked to its local site).
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/stages/settings/hud-settings-aggregators';
import '../src/stages/jobs/hud-stage-jobs';
import { sandbox } from '../src/tutorials/sandbox';
import { fakeFetch, until, type Call } from './fake-fetch';

const provider = (id: 'adzuna' | 'jooble', over: Record<string, unknown> = {}) => ({
  id,
  label: id === 'adzuna' ? 'Adzuna' : 'Jooble',
  signup_url: id === 'adzuna' ? 'https://developer.adzuna.com/signup' : 'https://in.jooble.org/api/about',
  fields: id === 'adzuna' ? [{ name: 'app_id', label: 'Application ID' }, { name: 'app_key', label: 'Application key' }] : [{ name: 'api_key', label: 'API key' }],
  configured: false,
  status: 'off',
  message: null,
  last_ok_ms: null,
  retry_at_ms: null,
  listings: 0,
  used_today: 0,
  daily_budget: id === 'adzuna' ? 100 : 50,
  attribution: id === 'adzuna' ? { text: 'Jobs by Adzuna', url: 'https://www.adzuna.in' } : { text: 'Jobs via Jooble', url: 'https://in.jooble.org' },
  ...over,
});

type El = HTMLElement & { active: boolean };

function mount(): El {
  const el = document.createElement('hud-settings-aggregators') as El;
  el.active = true;
  document.body.append(el);
  return el;
}

const q = <T extends Element = HTMLElement>(el: Element, sel: string) => el.querySelector<T>(sel);
const card = (el: Element, id: string) => q(el, `[data-testid="agg-${id}"]`)!;
const writes = (calls: Call[]) => calls.filter((c) => c.method !== 'GET');

function type(input: HTMLInputElement, value: string) {
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('hud-settings-aggregators', () => {
  it('lists Adzuna and Jooble, off without a key, with masked fields and sign-up links', async () => {
    fakeFetch({ 'GET /api/aggregators': () => ({ providers: [provider('adzuna'), provider('jooble')], config: { location: 'Bengaluru', country: 'in' }, countries: ['in', 'gb'] }) });
    const el = mount();
    await until(() => expect(card(el, 'adzuna')).not.toBeNull());
    expect(card(el, 'jooble')).not.toBeNull();
    expect(q(el, '[data-testid="agg-careerjet"]')).toBeNull();
    const inputs = [...card(el, 'adzuna').querySelectorAll<HTMLInputElement>('input')];
    expect(inputs).toHaveLength(2);
    expect(inputs.every((i) => i.type === 'password' && i.autocomplete === 'off')).toBe(true);
    expect(inputs.every((i) => !!el.querySelector(`label[for="${i.id}"]`))).toBe(true);
    const link = card(el, 'adzuna').querySelector<HTMLAnchorElement>('[data-testid="agg-signup"]')!;
    expect(link.href).toBe('https://developer.adzuna.com/signup');
    expect(link.rel).toContain('noopener');
    expect(card(el, 'adzuna').querySelector('[data-testid="agg-status"]')!.textContent).toContain('Off');
    const save = card(el, 'adzuna').querySelector<HTMLButtonElement>('[data-testid="agg-save"]')!;
    expect(save.className).toContain('success');
    expect(save.disabled).toBe(true);
    expect(card(el, 'adzuna').querySelector('[data-testid="agg-remove"]')).toBeNull();
    expect((q<HTMLInputElement>(el, '[data-testid="agg-location"]')!).value).toBe('Bengaluru');
    expect(q(el, 'hud-info-tip')).not.toBeNull();
  });

  it('saves a key (cleared from the field), tests it, and removes it with a red button', async () => {
    let configured = false;
    const f = fakeFetch({
      'GET /api/aggregators': () => ({ providers: [provider('adzuna'), provider('jooble', configured ? { configured: true, status: 'ready' } : {})], config: { location: 'Bengaluru', country: 'in' }, countries: ['in'] }),
      'PUT /api/aggregators/jooble/key': () => {
        configured = true;
        return { ok: true, provider: provider('jooble', { configured: true, status: 'ready' }) };
      },
      'POST /api/aggregators/jooble/test': () => ({ ok: true, listings: 2, new: 2, provider: provider('jooble', { configured: true, status: 'ok', listings: 2 }) }),
      'DELETE /api/aggregators/jooble/key': () => {
        configured = false;
        return { ok: true, closed: 2, provider: provider('jooble') };
      },
    });
    const el = mount();
    await until(() => expect(card(el, 'jooble')).not.toBeNull());
    const input = card(el, 'jooble').querySelector<HTMLInputElement>('input')!;
    type(input, 'fake-jooble-key-4567');
    const save = card(el, 'jooble').querySelector<HTMLButtonElement>('[data-testid="agg-save"]')!;
    await until(() => expect(save.disabled).toBe(false));
    save.click();
    await until(() => expect(writes(f.calls).map((c) => `${c.method} ${c.path}`)).toContain('PUT /api/aggregators/jooble/key'));
    expect(writes(f.calls)[0]!.body).toEqual({ api_key: 'fake-jooble-key-4567' });
    await until(() => expect(card(el, 'jooble').querySelector('[data-testid="agg-status"]')!.textContent).toContain('system keychain'));
    expect(card(el, 'jooble').querySelector<HTMLInputElement>('input')!.value).toBe('');
    expect(el.textContent).not.toContain('fake-jooble-key-4567');

    const test = card(el, 'jooble').querySelector<HTMLButtonElement>('[data-testid="agg-test"]')!;
    expect(test.className).toContain('info');
    test.click();
    await until(() => expect(card(el, 'jooble').querySelector('[data-testid="agg-result"]')?.textContent).toContain('2 listings'));

    const remove = card(el, 'jooble').querySelector<HTMLButtonElement>('[data-testid="agg-remove"]')!;
    expect(remove.className).toContain('danger');
    remove.click();
    // Remove asks first (it closes the provider's listings).
    await until(() => expect(card(el, 'jooble').querySelector('[data-testid="agg-remove-confirm"]')).not.toBeNull());
    expect(writes(f.calls).some((c) => c.method === 'DELETE')).toBe(false);
    card(el, 'jooble').querySelector<HTMLButtonElement>('[data-testid="agg-remove-confirm"]')!.click();
    await until(() => expect(writes(f.calls).some((c) => c.method === 'DELETE')).toBe(true));
    await until(() => expect(card(el, 'jooble').querySelector('[data-testid="agg-status"]')!.textContent).toContain('Off'));
  });

  it('shows a refused field at the field, and a rejected key with what to do', async () => {
    fakeFetch({
      'GET /api/aggregators': () => ({ providers: [provider('adzuna', { configured: true, status: 'key_rejected', message: 'Adzuna rejected the key (HTTP 410). Check it, or get a new one.' }), provider('jooble')], config: { location: 'Bengaluru', country: 'in' }, countries: ['in'] }),
      'PUT /api/aggregators/jooble/key': () => ({ status: 400, body: { error: 'Paste the api key from your Jooble account (no spaces).', field: 'api_key' } }),
    });
    const el = mount();
    await until(() => expect(card(el, 'adzuna')).not.toBeNull());
    expect(card(el, 'adzuna').querySelector('[data-testid="agg-status"]')!.textContent).toContain('rejected');
    const input = card(el, 'jooble').querySelector<HTMLInputElement>('input')!;
    type(input, 'bad key');
    const save = card(el, 'jooble').querySelector<HTMLButtonElement>('[data-testid="agg-save"]')!;
    await until(() => expect(save.disabled).toBe(false));
    save.click();
    await until(() => expect(card(el, 'jooble').querySelector('[data-testid="agg-error"]')?.textContent).toContain('no spaces'));
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });
});

describe('Jobs: aggregator attribution', () => {
  it('an Adzuna card says Jobs by Adzuna, linked to its local site', async () => {
    const plan = { will_run: false, skipped: 'off', top_n: 20, cached: 0, to_send: 0, timeout_ms: 20000, usage: { used: 0, cap: 20 }, applied: null };
    fakeFetch({
      'GET /api/preferences': () => ({ preferences: { work_regions: [] }, saved: true }),
      'GET /api/jobs/filter-options': () => ({ regions: [], posted_within: ['any'], work_modes: [], employment_types: [], sources: [], currencies: ['USD'], levels: [] }),
      'GET /api/jobs/shortlist': () => ({ items: [] }),
      'GET /api/portals': () => ({ portals: [] }),
      'POST /api/jobs/search': () => ({
        search_id: 's1',
        results: [{ id: 'a', title: 'React Developer', company: 'Acme Demo', url: 'https://www.adzuna.in/land/ad/1', source: 'adzuna', fit: 60 }, { id: 'b', title: 'UI Engineer', company: 'Umbrella Demo', url: 'https://in.jooble.org/desc/2', source: 'jooble', fit: 50 }],
        filtered: [], filtered_counts: {}, active_filters: [], dismissed: [], feedback: {}, searched: [], errors: [], waiting: [], has_more: false, rank_step: plan, rerank: { enabled: false, connected: true, top_n: 20 }, mode: 'index', new_ids: [],
      }),
    });
    const el = document.createElement('hud-stage-jobs') as HTMLElement & { updateComplete: Promise<boolean> };
    document.body.append(el);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const input = root.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!;
    input.value = 'react';
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    root.querySelector<HTMLFormElement>('form.bar')!.requestSubmit();
    await until(() => expect(root.querySelectorAll('[data-testid="job-attribution"]')).toHaveLength(2));
    const a = root.querySelector<HTMLAnchorElement>('.job-row[data-job-id="a"] [data-testid="job-attribution"]')!;
    expect(a.textContent).toContain('Jobs by Adzuna');
    expect(a.href).toBe('https://www.adzuna.in/');
    expect(a.rel).toContain('noopener');
  });
});
