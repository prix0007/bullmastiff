// ai-model-picker: Settings → Connections → AI shows a Model select and a Background tasks select
// whenever a provider is on, read from GET /api/ai/settings and saved on change through
// PUT /api/ai/settings (busy, announced, inline error with revert). Hidden when AI is off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiStatus } from '../src/lib/ai-api';
import { aiStatus } from '../src/lib/ai-state';
import { BACKGROUND_OPTIONS, MODEL_OPTIONS, MODEL_TIP, modelSaved, modelSaveError } from '../src/stages/settings/ai-card-model';
import { normaliseModels } from '../src/stages/settings/ai-model-api';
import '../src/stages/settings/hud-settings-ai';
import { fakeFetch, until, type Call, type Handler } from './fake-fetch';
import { ensureSrStatus, srStatus } from './helpers';

const OPUS = 'claude-opus-5-5';
const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';

const base = (over: Partial<AiStatus> = {}): AiStatus => ({
  provider: 'api',
  model: OPUS,
  key: { stored: true, last4: 'a1F2', source: 'keychain', unchecked: false },
  cli: { found: true, signed_in: true, version: '2.1.0', plan: 'max', outdated: false },
  state: 'ok',
  ...over,
});
const USAGE = { api_usd_estimate: 0.42, calls: 3, tokens: 12000, cli_equivalent_usd: null, as_of: '2026-11-03', cap: null };

beforeEach(() => ensureSrStatus());
afterEach(() => {
  document.body.innerHTML = '';
  aiStatus.set(undefined);
  vi.unstubAllGlobals();
});

type El = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };
const q = <T extends HTMLElement = HTMLElement>(el: Element, id: string) => el.querySelector<T>(`[data-testid="${id}"]`);
const sent = (calls: Call[], key: string) => calls.filter((c) => `${c.method} ${c.path}` === key);

function routes(status: AiStatus, settings: { model: string; background_model: string | null }, extra: Record<string, Handler> = {}) {
  let s = settings;
  return fakeFetch({
    'GET /api/ai/status': () => status,
    'GET /api/ai/usage': () => USAGE,
    'GET /api/ai/settings': () => ({ ...s, offered: [OPUS, SONNET, HAIKU], monthly_cap_usd: null }),
    'PUT /api/ai/settings': (b) => {
      s = { ...s, ...(b as object) };
      return { ...s, offered: [OPUS, SONNET, HAIKU], monthly_cap_usd: null };
    },
    ...extra,
  });
}

async function mount(): Promise<El> {
  const el = document.createElement('hud-settings-ai') as El;
  el.active = true;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

function pick(sel: HTMLSelectElement, value: string): void {
  sel.value = value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('model picker copy', () => {
  it('offers Opus (the default), Sonnet and Haiku, and Same as model for background tasks', () => {
    expect(MODEL_OPTIONS.map((o) => o.value)).toEqual([OPUS, SONNET, HAIKU]);
    expect(MODEL_OPTIONS.map((o) => o.label)).toEqual(['Claude Opus 5.5 · default', 'Claude Sonnet 5.5', 'Claude Haiku 5.5']);
    expect(BACKGROUND_OPTIONS.map((o) => o.value)).toEqual(['', OPUS, SONNET, HAIKU]);
    expect(BACKGROUND_OPTIONS.map((o) => o.label)).toEqual(['Same as model', 'Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Haiku 5.5']);
  });

  it('explains background tasks and cost behind the tip', () => {
    expect(MODEL_TIP).toContain('Gmail');
    expect(MODEL_TIP).toContain('mission companies');
    expect(MODEL_TIP).toContain('job search');
    expect(MODEL_TIP).toContain('cost less');
    expect(MODEL_TIP).toContain('Opus is the default');
  });

  it('says what was saved, and what to do when it was not', () => {
    expect(modelSaved('model', SONNET)).toBe('Model saved: Claude Sonnet 5.5.');
    expect(modelSaved('background_model', HAIKU)).toBe('Background tasks now use Claude Haiku 5.5.');
    expect(modelSaved('background_model', '')).toBe('Background tasks now use the same model.');
    expect(modelSaveError('boom')).toBe('Not saved (boom). Your previous choice is kept; pick again to retry.');
  });

  it('reads the settings leniently: unknown models fall back to Opus and same as model', () => {
    expect(normaliseModels({ model: SONNET, background_model: HAIKU })).toEqual({ model: SONNET, background_model: HAIKU });
    expect(normaliseModels({ model: 'gpt', background_model: 'none' })).toEqual({ model: OPUS, background_model: '' });
    expect(normaliseModels({})).toEqual({ model: OPUS, background_model: '' });
  });
});

describe('hud-settings-ai model picker', () => {
  it('loads the saved choice into two labelled selects with an info tip', async () => {
    const f = routes(base(), { model: SONNET, background_model: null });
    const el = await mount();
    await until(() => expect(q<HTMLSelectElement>(el, 'ai-model')).not.toBeNull());
    const model = q<HTMLSelectElement>(el, 'ai-model')!;
    const bg = q<HTMLSelectElement>(el, 'ai-background-model')!;
    await until(() => expect(model.value).toBe(SONNET));
    expect(bg.value).toBe('');
    expect(el.querySelector(`label[for="${model.id}"]`)!.textContent).toContain('Model');
    expect(el.querySelector(`label[for="${bg.id}"]`)!.textContent).toContain('Background tasks');
    expect([...model.options].map((o) => o.textContent!.trim())).toEqual(['Claude Opus 5.5 · default', 'Claude Sonnet 5.5', 'Claude Haiku 5.5']);
    expect(model.className).toMatch(/\bfield-input\b/);
    expect(q(el, 'ai-models')!.querySelector('hud-info-tip')!.getAttribute('text')).toBe(MODEL_TIP);
    expect(sent(f.calls, 'GET /api/ai/settings')).toHaveLength(1);
  });

  it('shows the picker for Claude Code too', async () => {
    routes(base({ provider: 'claude-code' }), { model: OPUS, background_model: HAIKU });
    const el = await mount();
    await until(() => expect(q<HTMLSelectElement>(el, 'ai-background-model')?.value).toBe(HAIKU));
  });

  it('saves the model on change with a busy state, then announces it', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const f = routes(base(), { model: OPUS, background_model: null });
    f.set('PUT /api/ai/settings', async (b) => {
      await gate;
      return { model: (b as { model: string }).model, background_model: null, offered: [OPUS, SONNET, HAIKU], monthly_cap_usd: null };
    });
    const el = await mount();
    await until(() => expect(q<HTMLSelectElement>(el, 'ai-model')?.value).toBe(OPUS));
    const model = q<HTMLSelectElement>(el, 'ai-model')!;
    pick(model, SONNET);
    await until(() => expect(model.getAttribute('aria-busy')).toBe('true'));
    expect(q(el, 'ai-models')!.querySelector('.spin')).not.toBeNull();
    expect(sent(f.calls, 'PUT /api/ai/settings').map((c) => c.body)).toEqual([{ model: SONNET }]);
    release();
    await until(() => expect(model.getAttribute('aria-busy')).toBe('false'));
    await until(() => expect(srStatus()).toBe('Model saved: Claude Sonnet 5.5.'));
    expect(model.value).toBe(SONNET);
  });

  it('Same as model sends null; a background model sends its id', async () => {
    const f = routes(base(), { model: OPUS, background_model: HAIKU });
    const el = await mount();
    await until(() => expect(q<HTMLSelectElement>(el, 'ai-background-model')?.value).toBe(HAIKU));
    const bg = q<HTMLSelectElement>(el, 'ai-background-model')!;
    pick(bg, '');
    await until(() => expect(sent(f.calls, 'PUT /api/ai/settings').map((c) => c.body)).toEqual([{ background_model: null }]));
    await until(() => expect(srStatus()).toBe('Background tasks now use the same model.'));
    pick(bg, SONNET);
    await until(() => expect(sent(f.calls, 'PUT /api/ai/settings').map((c) => c.body)).toEqual([{ background_model: null }, { background_model: SONNET }]));
  });

  it('a refused save shows an inline error and puts the select back', async () => {
    routes(base(), { model: OPUS, background_model: null }, { 'PUT /api/ai/settings': () => ({ status: 500, body: { error: 'disk full' } }) });
    const el = await mount();
    await until(() => expect(q<HTMLSelectElement>(el, 'ai-model')?.value).toBe(OPUS));
    const model = q<HTMLSelectElement>(el, 'ai-model')!;
    pick(model, HAIKU);
    await until(() => expect(q(el, 'ai-model-error')).not.toBeNull());
    const err = q(el, 'ai-model-error')!;
    expect(err.getAttribute('role')).toBe('alert');
    expect(err.textContent).toContain('Not saved');
    expect(err.textContent).toContain('pick again');
    expect(model.value).toBe(OPUS);
    expect(model.getAttribute('aria-invalid')).toBe('true');
    expect(model.getAttribute('aria-describedby')).toContain(err.id);
  });

  it('a failed load shows an error with Retry instead of the selects', async () => {
    const f = routes(base(), { model: OPUS, background_model: null }, { 'GET /api/ai/settings': () => ({ status: 500, body: { error: 'boom' } }) });
    const el = await mount();
    await until(() => expect(q(el, 'ai-models-error')).not.toBeNull());
    expect(q(el, 'ai-model')).toBeNull();
    f.set('GET /api/ai/settings', () => ({ model: HAIKU, background_model: null, offered: [OPUS, SONNET, HAIKU], monthly_cap_usd: null }));
    q<HTMLButtonElement>(el, 'ai-models-retry')!.click();
    await until(() => expect(q<HTMLSelectElement>(el, 'ai-model')?.value).toBe(HAIKU));
  });

  it('is hidden when AI is off, and asks nothing', async () => {
    const f = routes(base({ provider: 'off' }), { model: OPUS, background_model: null });
    const el = await mount();
    await until(() => expect(q(el, 'ai-status')).not.toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(q(el, 'ai-models')).toBeNull();
    expect(sent(f.calls, 'GET /api/ai/settings')).toHaveLength(0);
  });
});
