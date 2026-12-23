// polish-ui-components F1 (round 17 leftovers): Jobs and the shared styles. The DOM checks a
// happy-dom render can show; layout (q1-1, q1-2, q1-3) is checked in e2e/polish-f1.spec.js.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HUD_EVENTS } from '../src/lib/events';
import { toasts } from '../src/lib/toast';
import * as stage from '../src/components/stage-styles';
import { controlStyles, panelStyles as sharedPanel } from '../src/components/styles';
import { formStyles } from '../src/components/form-styles';
import { HudBusyButton } from '../src/components/hud-busy-button';
import '../src/components/hud-button';
import '../src/stages/jobs/hud-stage-jobs';
import { sandbox } from '../src/tutorials/sandbox';
import type { Signal } from '../src/tutorials/types';
import { fakeFetch, until } from './fake-fetch';
import { $, ensureSrStatus, mount } from './helpers';
import type { HudButton } from '../src/components/hud-button';

type El = HTMLElement & { updateComplete: Promise<boolean> };
const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const cssText = (s: unknown): string =>
  Array.isArray(s) ? s.map(cssText).join('\n') : ((s as { cssText?: string })?.cssText ?? '');

const signals: Signal[] = [];
const onSignal = (e: Event) => signals.push((e as CustomEvent<{ name: Signal }>).detail.name);

beforeEach(() => {
  ensureSrStatus();
  sandbox.delayMs = 0;
  signals.length = 0;
  window.addEventListener(HUD_EVENTS.tutorialSignal, onSignal);
  fakeFetch({ 'GET /api/portals': () => ({ portals: [] }), 'GET /api/jobs/shortlist': () => ({ items: [] }) });
});

afterEach(() => {
  sandbox.stop();
  window.removeEventListener(HUD_EVENTS.tutorialSignal, onSignal);
  document.body.innerHTML = '';
  toasts.clear();
});

async function searched(): Promise<{ el: El; root: ShadowRoot }> {
  sandbox.start();
  const { api } = await import('../src/api');
  await api.preferences.save({ remote_ok: true, remote_only: true, locations: [], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null, weights: {} } as never);
  const el = document.createElement('hud-stage-jobs') as El;
  document.body.append(el);
  await el.updateComplete;
  const root = el.shadowRoot!;
  const q = root.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!;
  q.value = 'demo';
  q.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  root.querySelector<HTMLFormElement>('form.bar')!.requestSubmit();
  await until(() => expect(signals).toContain('jobs:results'));
  await el.updateComplete;
  return { el, root };
}

/** The element's nearest sl-tooltip ancestor, or null. */
const tipOf = (n: Element | null) => n?.closest('sl-tooltip') ?? null;

describe('q9-2: stage-styles re-exports the shared sheets and drops the legacy rules', () => {
  it('re-exports controlStyles and formStyles, and its panelStyles carries the shared panel', () => {
    expect((stage as Record<string, unknown>).controlStyles).toBe(controlStyles);
    expect((stage as Record<string, unknown>).formStyles).toBe(formStyles);
    expect(cssText(stage.panelStyles)).toContain(cssText(sharedPanel).trim());
  });

  it('no legacy focus ring, checkbox accent-color or .tag rule', () => {
    const t = cssText(stage.panelStyles);
    expect(t).not.toContain('--focus-ring');
    expect(t).not.toContain('accent-color');
    expect(t).not.toMatch(/\.tag\b/);
    expect(t).not.toMatch(/input\[type='checkbox'\]\s*\{/);
  });

  it('inputs and links still show the one focus treatment (the token outline)', () => {
    expect(cssText(stage.panelStyles)).toMatch(/:focus-visible[^{]*\{[^}]*outline:\s*var\(--focus-outline\)/);
  });
});

describe('q9-5: hud-busy-button composes controlStyles', () => {
  it('has no local .spin or keyframes', () => {
    const sheets = HudBusyButton.styles as unknown[];
    expect(sheets[0]).toBe(controlStyles);
    const local = sheets.slice(1).map(cssText).join('\n');
    expect(local).not.toMatch(/\.spin\b/);
    expect(local).not.toMatch(/@keyframes/);
  });
});

describe('q9-7: hints are sl-tooltip, not title=', () => {
  it('row Save, Dismiss and Fit, and the Preferences button, sit in a hover sl-tooltip with no title', async () => {
    const { root } = await searched();
    const row = root.querySelector('#jobs-results .job-row')!;
    for (const id of ['job-shortlist', 'job-dismiss', 'job-fit']) {
      const n = row.querySelector(`[data-testid="${id}"]`)!;
      expect(n.hasAttribute('title'), id).toBe(false);
      const tip = tipOf(n);
      expect(tip, id).not.toBeNull();
      expect(tip!.getAttribute('trigger'), id).toBe('hover');
      expect(tip!.getAttribute('content')?.length, id).toBeGreaterThan(10);
    }
    const prefs = root.querySelector('[data-testid="jobs-prefs-open"]')!;
    expect(prefs.hasAttribute('title')).toBe(false);
    expect(tipOf(prefs)?.getAttribute('content')).toMatch(/hard filters and weights/);
  });

  it('Save and Dismiss keep their explanation for screen readers (aria-describedby)', async () => {
    const { root } = await searched();
    const row = root.querySelector('#jobs-results .job-row')!;
    for (const id of ['job-shortlist', 'job-dismiss']) {
      const b = row.querySelector(`[data-testid="${id}"]`)!;
      const ref = b.getAttribute('aria-describedby');
      expect(ref, id).toBeTruthy();
      expect(root.getElementById(ref!)?.textContent, id).toMatch(/records a (Save|Dismiss)/);
    }
  });

  it('the Reranked and Learned taste tags use an sl-tooltip (source)', () => {
    const s = src('../src/stages/jobs/hud-stage-jobs.ts');
    expect(s).not.toMatch(/data-testid="job-reranked"[^>]*\stitle=/);
    expect(s).not.toMatch(/data-testid="job-learned"[^>]*\stitle=/);
    expect(s).toMatch(/<sl-tooltip trigger="hover" content=\$\{l\.rerank\.reason\}/);
    expect(s).toMatch(/<sl-tooltip trigger="hover" content="Ranked by the model learned[^"]*"[^>]*><span class="learned-tag"/);
  });

  it('an icon-only hud-button is named by an sl-tooltip, not title', async () => {
    const el = await mount<HudButton>('<hud-button icon-only icon="x-lg" label="Close"></hud-button>');
    const b = $(el, 'button');
    expect(b.hasAttribute('title')).toBe(false);
    expect(b.getAttribute('aria-label')).toBe('Close');
    expect(tipOf(b)?.getAttribute('content')).toBe('Close');
  });

  it('an icon-only hud-button already inside an sl-tooltip adds no second one', async () => {
    document.body.innerHTML = '<sl-tooltip content="Search jobs"><hud-button icon-only icon="search" label="Search jobs"></hud-button></sl-tooltip>';
    const btn = document.querySelector<HudButton>('hud-button')!;
    await btn.updateComplete;
    expect(btn.shadowRoot!.querySelector('sl-tooltip')).toBeNull();
  });
});

describe('q1-5: the Hidden toggle', () => {
  it('reads "Hidden" with its count and says open or closed with aria-expanded only', async () => {
    const { el, root } = await searched();
    const t = root.querySelector<HTMLElement>('[data-testid="jobs-show-hidden"]')!;
    const label = () => t.textContent!.replace(/\s+/g, ' ').trim();
    expect(label()).toMatch(/^Hidden \d+$/);
    expect(t.getAttribute('aria-expanded')).toBe('false');
    t.click();
    await el.updateComplete;
    expect(label()).toMatch(/^Hidden \d+$/);
    expect(t.getAttribute('aria-expanded')).toBe('true');
  });

  it('Edit preferences follows the toggles, before the counts text', async () => {
    const { root } = await searched();
    const bar = root.querySelector('[data-testid="jobs-filtered"]')!;
    const kids = [...bar.children].map((c) => c.getAttribute('data-testid') || c.className);
    expect(kids.indexOf('jobs-filtered-edit')).toBeGreaterThan(-1);
    expect(kids.indexOf('jobs-filtered-edit')).toBeLessThan(kids.indexOf('filtered-counts'));
  });
});

describe('q1-2: the Preferences drawer footer is one row', () => {
  // no-hidden-text jobs-5: the state text wraps inside its cell instead of a one-line ellipsis whose
  // full text only a mouse could read (a title); the buttons still never wrap to a second row.
  it('the state text wraps in full beside the buttons; the buttons do not wrap (source)', () => {
    const s = src('../src/stages/jobs/hud-stage-jobs.ts');
    const foot = s.match(/\.prefs-foot \{[^}]*\}/)![0];
    expect(foot).toMatch(/flex-wrap:\s*nowrap/);
    const state = s.match(/\.prefs-foot \.prefs-state \{[^}]*\}/)![0];
    expect(state).toMatch(/min-width:\s*0/);
    expect(state).toMatch(/overflow-wrap:\s*anywhere/);
    expect(state).not.toMatch(/text-overflow:\s*ellipsis/);
    expect(state).not.toMatch(/white-space:\s*nowrap/);
    expect(state).not.toMatch(/overflow:\s*hidden/);
  });
});
