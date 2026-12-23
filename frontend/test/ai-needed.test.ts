// desktop-ai-provider 7.1 (hud spec "AI-gated actions share one pattern"): with AI off, an action
// that needs AI stays visible and focusable, carries aria-disabled, and is described by
// "Needs AI · Turn on in Settings" with a link to Settings → Connections.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AI_OFF, NEEDS_AI, TURN_ON_IN_SETTINGS, AI_SETTINGS_HREF, FOR_DEVELOPERS_TIP } from '../src/lib/ai-copy';
import { aiOn, aiStatus, loadAiStatus } from '../src/lib/ai-state';
import type { AiStatus } from '../src/lib/ai-api';
import '../src/components/hud-ai-needed';
import { fakeFetch } from './fake-fetch';
import { ensureSrStatus } from './helpers';

const status = (provider: AiStatus['provider']): AiStatus => ({
  provider,
  model: 'claude-opus-5-5',
  key: { stored: false, last4: null, source: null, unchecked: false },
  cli: { found: false, signed_in: false, version: null, plan: null, outdated: false },
  state: 'ok',
});

beforeEach(() => ensureSrStatus());
afterEach(() => {
  document.body.innerHTML = '';
  aiStatus.set(undefined);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type El = HTMLElement & { updateComplete: Promise<boolean> };

async function mount(attrs: string): Promise<El> {
  const host = document.createElement('div');
  host.innerHTML = `<hud-ai-needed ${attrs}></hud-ai-needed>`;
  document.body.append(host);
  const el = host.firstElementChild as El;
  await el.updateComplete;
  return el;
}

describe('ai copy', () => {
  it('says AI is off in plain words, with no developer instruction', () => {
    expect(AI_OFF).toBe('AI is off. Turn it on in Settings → Connections.');
    expect(NEEDS_AI).toBe('Needs AI');
    expect(TURN_ON_IN_SETTINGS).toBe('Turn on in Settings');
    expect(AI_SETTINGS_HREF).toBe('#settings-connections');
    expect(FOR_DEVELOPERS_TIP).toMatch(/^For developers/);
  });
});

describe('hud-ai-needed', () => {
  it('renders the action aria-disabled (still focusable) and described by the needs-AI note with a Settings link', async () => {
    const el = await mount('label="Polish with Claude" icon="stars" button-testid="draft-polish"');
    const root = el.shadowRoot!;
    const btn = root.querySelector<HTMLButtonElement>('button')!;
    expect(btn.dataset.testid).toBe('draft-polish');
    expect(btn.textContent).toContain('Polish with Claude');
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(btn.disabled).toBe(false);
    const id = btn.getAttribute('aria-describedby')!;
    expect(id).toBeTruthy();
    const note = root.getElementById(id)!;
    expect(note.textContent?.replace(/\s+/g, ' ').trim()).toBe('Needs AI · Turn on in Settings');
    const link = note.querySelector<HTMLAnchorElement>('a')!;
    expect(link.getAttribute('href')).toBe('#settings-connections');
    expect(link.textContent?.trim()).toBe('Turn on in Settings');
    btn.focus();
    expect(root.activeElement).toBe(btn);
  });

  it('pressing it does nothing but say AI is off', async () => {
    const el = await mount('label="Rank with Claude" button-testid="jobs-rank-with-claude"');
    const fired = vi.fn();
    el.addEventListener('click', fired);
    el.shadowRoot!.querySelector<HTMLButtonElement>('button')!.click();
    await vi.waitFor(() => expect(document.getElementById('sr-status')!.textContent).toBe(AI_OFF));
  });

  it('two on one page never share a description id', async () => {
    const a = await mount('label="A"');
    const b = await mount('label="B"');
    const ida = a.shadowRoot!.querySelector('button')!.getAttribute('aria-describedby');
    const idb = b.shadowRoot!.querySelector('button')!.getAttribute('aria-describedby');
    expect(a.shadowRoot!.getElementById(ida!)).not.toBeNull();
    expect(b.shadowRoot!.getElementById(idb!)).not.toBeNull();
  });
});

describe('ai-state', () => {
  it('is unknown until loaded, then follows the provider', async () => {
    expect(aiOn()).toBeNull();
    aiStatus.set(status('off'));
    expect(aiOn()).toBe(false);
    aiStatus.set(status('api'));
    expect(aiOn()).toBe(true);
    aiStatus.set(status('claude-code'));
    expect(aiOn()).toBe(true);
    // A tutorial's demo provider counts as on: its answers are canned.
    aiStatus.set(status('tutorial'));
    expect(aiOn()).toBe(true);
  });

  it('loads GET /api/ai/status', async () => {
    fakeFetch({ 'GET /api/ai/status': () => ({ provider: 'off', model: 'claude-opus-5-5', key: { stored: true, last4: 'a1F2', source: 'keychain' }, cli: { found: true, signed_in: false, version: '2.1.0' } }) });
    const s = await loadAiStatus();
    expect(s?.provider).toBe('off');
    expect(s?.key.last4).toBe('a1F2');
    expect(aiOn()).toBe(false);
  });

  it('before the AI endpoints exist, falls back to the chat status', async () => {
    fakeFetch({
      'GET /api/ai/status': () => ({ status: 404, body: { error: 'not found' } }),
      'GET /api/chat/status': () => ({ available: true, provider: 'claude-code', plan: 'max', can_connect: true }),
    });
    const s = await loadAiStatus();
    expect(s?.provider).toBe('claude-code');
    expect(s?.cli.found).toBe(true);
    expect(aiOn()).toBe(true);
  });
});
