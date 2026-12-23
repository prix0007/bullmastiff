import { afterEach, describe, expect, it } from 'vitest';
import { api, ApiError, onSessionEnded, resetSessionEnded } from '../api';
import { deep, deepText, fakeFetch, until } from '../../test/fake-fetch';
import './hud-session-banner';
import '../components/hud-error';

// desktop-security-hardening 2.3 / 9.1: a 401 from the API client means this window's session cookie
// is gone (the server restarted, or the page was opened without the one-time link). One app-wide
// banner says so, with no Retry: a retry cannot succeed.

const TEXT = "This window's session ended. Reopen Bullmastiff.";
const ended = { status: 401, body: { error: TEXT } };

async function mount() {
  const el = document.createElement('hud-session-banner');
  document.body.append(el);
  await (el as unknown as { updateComplete: Promise<unknown> }).updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
  resetSessionEnded();
  onSessionEnded(null);
});

describe('session ended (401)', () => {
  it('a 401 rejects the call and runs the session-ended handler once', async () => {
    fakeFetch({ 'GET /api/health': () => ended, 'GET /api/outreach': () => ended });
    let calls = 0;
    onSessionEnded(() => calls++);
    const first = await api.health().catch((e: unknown) => e);
    expect(first).toBeInstanceOf(ApiError);
    expect((first as ApiError).status).toBe(401);
    expect((first as ApiError).retryable).toBe(false);
    await api.health().catch(() => undefined);
    expect(calls).toBe(1);
  });

  it('shows one status banner with the copy and no Retry', async () => {
    fakeFetch({ 'GET /api/health': () => ended });
    const el = await mount();
    expect(deep(el.shadowRoot!, '[data-testid="session-ended"]')).toBeNull();
    await api.health().catch(() => undefined);
    await api.health().catch(() => undefined);
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="session-ended"]')).not.toBeNull());
    const banner = deep<HTMLElement>(el.shadowRoot!, '[data-testid="session-ended"]')!;
    expect(banner.getAttribute('role')).toBe('status');
    expect(deepText(banner)).toContain(TEXT);
    expect(deep(banner.shadowRoot!, 'button.retry')).toBeNull();
    expect(deep(banner.shadowRoot!, 'button.dismiss')).toBeNull();
    expect(el.shadowRoot!.querySelectorAll('[data-testid="session-ended"]').length).toBe(1);
  });

  it('after a 401 no error on screen offers a dead Retry', async () => {
    fakeFetch({ 'GET /api/health': () => ended });
    const before = document.createElement('hud-error');
    before.heading = "Couldn't load your missions";
    document.body.append(before);
    await before.updateComplete;
    expect(before.shadowRoot!.querySelector('button.retry')).not.toBeNull();
    await api.health().catch(() => undefined);
    const after = document.createElement('hud-error');
    after.heading = "Couldn't load your missions";
    after.message = TEXT;
    document.body.append(after);
    await after.updateComplete;
    expect(after.shadowRoot!.querySelector('button.retry')).toBeNull();
  });

  it('other errors never show it', async () => {
    fakeFetch({ 'GET /api/health': () => ({ status: 500, body: { error: 'boom' } }) });
    const el = await mount();
    await api.health().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 20));
    expect(deep(el.shadowRoot!, '[data-testid="session-ended"]')).toBeNull();
  });
});
