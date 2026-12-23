// add-feature-tutorials T2a: the Jobs-area stages around a tutorial sandbox. The bell and the
// Pipeline show demo data while the sandbox is on and the real data again when it turns off; demo
// "Also search on" links are shown but never followed; the stages emit the typed signals the
// tutorials advance on, after the outcome is on screen.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Application, AppStatus } from '../src/api';
import { HUD_EVENTS } from '../src/lib/events';
import { toasts } from '../src/lib/toast';
import '../src/shell/hud-bell';
import '../src/stages/pipeline/hud-stage-pipeline';
import '../src/stages/jobs/hud-stage-jobs';
import '../src/palette/hud-palette';
import { sandbox } from '../src/tutorials/sandbox';
import { jobsDemo } from '../src/tutorials/demo-data';
import type { Signal } from '../src/tutorials/types';
import { deep, fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';

type El = HTMLElement & { updateComplete: Promise<boolean> };

const realApp = (id: string, status: AppStatus, job: string): Application =>
  ({ id, job, slug: id, status, notes: '', created_ms: 1, updated_ms: Date.now(), builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: '', tex: '', report: { match_pct: 70, source: null }, events: [] }) as unknown as Application;

const signals: Signal[] = [];
const onSignal = (e: Event) => signals.push((e as CustomEvent<{ name: Signal }>).detail.name);

beforeEach(() => {
  ensureSrStatus();
  sandbox.delayMs = 0;
  signals.length = 0;
  window.addEventListener(HUD_EVENTS.tutorialSignal, onSignal);
});

afterEach(() => {
  sandbox.stop();
  window.removeEventListener(HUD_EVENTS.tutorialSignal, onSignal);
  document.body.innerHTML = '';
  toasts.clear();
});

async function mount(tag: string): Promise<El> {
  const el = document.createElement(tag) as El;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

describe('the bell around a tutorial', () => {
  it('shows the demo notifications while the sandbox is on and the real ones again after', async () => {
    fakeFetch({
      'GET /api/notifications': () => ({ items: [{ id: 'r1', read: false, count: 1, query: 'real search', created_ms: Date.now(), run_id: 1, top: null }], unread: 1 }),
      'GET /api/saved-searches': () => ({ items: [], limit: 10 }),
    });
    const el = await mount('hud-bell');
    await until(() => expect(el.querySelector('[data-testid="notif-count"]')?.textContent?.trim()).toBe('1'));
    sandbox.start();
    jobsDemo.seedNotifications();
    window.dispatchEvent(new CustomEvent(HUD_EVENTS.notificationsRefresh));
    await until(() => expect(el.querySelector('[data-testid="notif-count"]')?.textContent?.trim()).toBe('2'));
    expect(signals).toContain('bell:updated');
    sandbox.stop();
    await until(() => expect(el.querySelector('[data-testid="notif-count"]')?.textContent?.trim()).toBe('1'));
  });

  it('opening it, Mark read and Mark all read each signal once their outcome shows', async () => {
    sandbox.start();
    jobsDemo.seedNotifications();
    const el = await mount('hud-bell');
    await until(() => expect(el.querySelector('[data-testid="notif-count"]')?.textContent?.trim()).toBe('2'));
    el.querySelector<HTMLElement>('[data-testid="notif-bell"]')!.click();
    await until(() => expect(signals).toContain('bell:opened'));
    await until(() => expect(el.querySelector('[data-testid="notif-item-read"]')).not.toBeNull());
    expect(el.querySelector('[data-tutorial="notif-item-read"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="notif-tutorial-chip"]')?.textContent).toBe('Tutorial');
    el.querySelector<HTMLElement>('[data-testid="notif-item-read"]')!.click();
    await until(() => expect(signals).toContain('bell:read-one'));
    el.querySelector<HTMLElement>('[data-testid="notif-read-all"]')!.click();
    await until(() => expect(signals).toContain('bell:read-all'));
    expect(el.querySelector('[data-testid="notif-count"]')?.hasAttribute('hidden')).toBe(true);
  });
});

describe('the Pipeline around a tutorial', () => {
  it('shows the demo cards while the sandbox is on and the real board again after', async () => {
    fakeFetch({ 'GET /api/applications': () => [realApp('real-1', 'applied', 'Real Role')] });
    const el = await mount('hud-stage-pipeline');
    await until(() => expect(deep(el.shadowRoot!, '[data-app-id="real-1"]')).not.toBeNull());
    sandbox.start();
    jobsDemo.seedApplications();
    window.dispatchEvent(new CustomEvent(HUD_EVENTS.refresh));
    await until(() => expect(deep(el.shadowRoot!, '[data-app-id^="tutorial-app-"]')).not.toBeNull());
    expect(deep(el.shadowRoot!, '[data-app-id="real-1"]')).toBeNull();
    expect(deep(el.shadowRoot!, '[data-testid="card-tutorial-chip"]')?.textContent).toBe('Tutorial');
    sandbox.stop();
    await until(() => expect(deep(el.shadowRoot!, '[data-app-id="real-1"]')).not.toBeNull());
    expect(deep(el.shadowRoot!, '[data-app-id^="tutorial-app-"]')).toBeNull();
  });

  it('a keyboard pick-up and a move signal the tutorial; the carried card is its own anchor', async () => {
    fakeFetch({});
    sandbox.start();
    jobsDemo.seedApplications();
    const el = await mount('hud-stage-pipeline');
    await until(() => expect(deep(el.shadowRoot!, '[data-tutorial="pipeline-card"]')).not.toBeNull());
    const card = deep<HTMLElement>(el.shadowRoot!, '[data-tutorial="pipeline-card"]')!;
    card.focus();
    card.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, composed: true, cancelable: true }));
    await until(() => expect(signals).toContain('pipeline:picked'));
    const carried = deep<HTMLElement>(el.shadowRoot!, '[data-tutorial="pipeline-carried"]')!;
    expect(carried).not.toBeNull();
    carried.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true, cancelable: true }));
    await el.updateComplete;
    carried.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true }));
    await until(() => expect(signals).toContain('pipeline:moved'));
  });
});

describe('Jobs around a tutorial', () => {
  const searchDemo = async (el: El) => {
    const root = el.shadowRoot!;
    const q = root.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!;
    q.value = 'demo';
    q.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    root.querySelector<HTMLFormElement>('form.bar')!.requestSubmit();
    await until(() => expect(signals).toContain('jobs:results'));
    await el.updateComplete;
  };

  beforeEach(() => {
    fakeFetch({ 'GET /api/portals': () => ({ portals: [] }), 'GET /api/jobs/shortlist': () => ({ items: [] }) });
  });

  it('a demo "Also search on" link is shown but not followed, and says so', async () => {
    sandbox.start();
    const el = await mount('hud-stage-jobs');
    await searchDemo(el);
    const link = deep<HTMLAnchorElement>(el.shadowRoot!, '[data-testid="jobs-also-link"]')!;
    expect(link).not.toBeNull();
    const click = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(toasts.items.get().some((t) => /demo link/i.test(t.message))).toBe(true);
  });

  it('Show dismissed, Show hidden and the browse list each signal; the restore button is its own anchor', async () => {
    sandbox.start();
    const prefs = { remote_ok: true, remote_only: true, locations: [], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null, weights: {} };
    const { api } = await import('../src/api');
    await api.preferences.save(prefs);
    const el = await mount('hud-stage-jobs');
    await searchDemo(el);
    const root = el.shadowRoot!;
    root.querySelector<HTMLElement>('[data-tutorial="jobs-show-hidden"]')!.click();
    await until(() => expect(signals).toContain('jobs:hidden-shown'));
    expect(root.querySelector('[data-tutorial="job-hidden-reason"]')).not.toBeNull();
    root.querySelector<HTMLElement>('[data-tutorial="job-dismiss"]')!.click();
    await until(() => expect(signals).toContain('jobs:dismissed'));
    root.querySelector<HTMLElement>('[data-tutorial="jobs-show-dismissed"]')!.click();
    await until(() => expect(signals).toContain('jobs:dismissed-shown'));
    expect(root.querySelector('#jobs-dismissed [data-tutorial="job-restore"]')).not.toBeNull();
    const summary = root.querySelector<HTMLElement>('[data-tutorial="jobs-also-more"]')!;
    const details = summary.parentElement as HTMLDetailsElement;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    await until(() => expect(signals).toContain('jobs:also-expanded'));
  });

  it('j in the feed moves to the next listing and signals it', async () => {
    sandbox.start();
    const el = await mount('hud-stage-jobs');
    await searchDemo(el);
    const rows = [...el.shadowRoot!.querySelectorAll<HTMLElement>('#jobs-results .job-row')];
    rows[0]!.focus();
    rows[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true, composed: true, cancelable: true }));
    await until(() => expect(signals).toContain('jobs:feed-moved'));
  });

  it('has the anchors its tutorials point at', async () => {
    sandbox.start();
    const el = await mount('hud-stage-jobs');
    await searchDemo(el);
    for (const id of ['jobs-save-search', 'jobs-prefs-open', 'jobs-ranking', 'jobs-learning-link', 'jobs-also', 'jobs-also-choose', 'jobs-results']) {
      expect(el.shadowRoot!.querySelector(`[data-tutorial="${id}"]`), id).not.toBeNull();
    }
  });
});

describe('the palette', () => {
  it('signals when it opens and when it closes', async () => {
    fakeFetch({ 'GET /api/applications': () => [], 'GET /api/jobs/shortlist': () => ({ items: [] }), 'GET /api/saved-searches': () => ({ items: [], limit: 10 }) });
    const el = (await mount('hud-palette')) as El & { show(): void; close(): void };
    expect(el.querySelector('[data-tutorial="palette-open"]')).not.toBeNull();
    el.show();
    await until(() => expect(signals).toContain('palette:opened'));
    expect(el.querySelector('[data-tutorial="palette-input"]')).not.toBeNull();
    el.close();
    await until(() => expect(signals).toContain('palette:closed'));
  });
});
