// desktop-oss-release 6.2 and 8.1: Settings → Privacy & data → About. The version and license come
// from GET /api/about; the card links the third-party notices (/licenses), names the source link
// (or says the repo is not public yet) and gives the security contact as text, never an email.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { HudSettingsAbout } from '../src/stages/settings/about-card';
import '../src/stages/settings/about-card';
import { fakeFetch, until } from './fake-fetch';

const ABOUT = {
  version: '0.1.0',
  license: 'Apache-2.0',
  notices: '/licenses',
  source: '',
  security: 'Report security issues through GitHub private vulnerability reporting, never in a public issue.',
};

async function mount(): Promise<HudSettingsAbout> {
  const el = document.createElement('hud-settings-about');
  document.body.append(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('Settings → Privacy & data → About', () => {
  it('shows a loader, then the version, license, notices link, source and security contact', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    fakeFetch({ 'GET /api/about': async () => (await gate, ABOUT) });
    const el = await mount();
    const section = el.querySelector('section[aria-labelledby="h-about"]');
    expect(section).not.toBeNull();
    expect(el.querySelector('#h-about')?.textContent?.trim()).toBe('About');
    expect(el.querySelector('hud-state[kind="loading"]')).not.toBeNull();
    release();
    await until(() => expect(el.querySelector('[data-testid="about-version"]')).not.toBeNull());
    expect(el.querySelector('[data-testid="about-version"]')?.textContent).toContain('0.1.0');
    expect(el.querySelector('[data-testid="about-license"]')?.textContent).toContain('Apache-2.0');
    const notices = el.querySelector<HTMLAnchorElement>('a[data-testid="about-notices"]')!;
    expect(notices.getAttribute('href')).toBe('/licenses');
    expect(notices.getAttribute('target')).toBe('_blank');
    expect(notices.getAttribute('rel')).toContain('noopener');
    expect(notices.textContent?.trim()).toBe('Third-party notices');
    expect(el.querySelector('[data-testid="about-source"]')?.textContent).toContain('Not public yet');
    const security = el.querySelector('[data-testid="about-security"]')!.textContent ?? '';
    expect(security).toContain('private vulnerability reporting');
    expect(security).not.toMatch(/@/);
    expect(el.querySelector('hud-state[kind="loading"]')).toBeNull();
  });

  it('links the source when the public repo exists', async () => {
    fakeFetch({ 'GET /api/about': () => ({ ...ABOUT, source: 'https://github.com/example/bullmastiff' }) });
    const el = await mount();
    await until(() => expect(el.querySelector('a[data-testid="about-source-link"]')).not.toBeNull());
    expect(el.querySelector('a[data-testid="about-source-link"]')?.getAttribute('href')).toBe('https://github.com/example/bullmastiff');
  });

  it('shows an error with Retry, and Retry loads again', async () => {
    let fail = true;
    const f = fakeFetch({ 'GET /api/about': () => (fail ? { status: 500, body: { error: 'boom' } } : ABOUT) });
    const el = await mount();
    await until(() => expect(el.querySelector('hud-error[data-testid="about-error"]')).not.toBeNull());
    expect(el.querySelector('hud-error')?.getAttribute('heading')).toBe("Couldn't load app details");
    fail = false;
    el.querySelector('hud-error')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(el.querySelector('[data-testid="about-version"]')).not.toBeNull());
    expect(f.calls.filter((c) => c.path === '/api/about').length).toBe(2);
  });

  it('is placed in the Privacy & data tab', () => {
    const src = readFileSync(join(process.cwd(), 'src/stages/settings/tab-privacy.ts'), 'utf8');
    expect(src).toContain("import './about-card';");
    expect(src).toContain('<hud-settings-about></hud-settings-about>');
  });
});
