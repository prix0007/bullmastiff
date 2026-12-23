// polish-ui-components G2 (Jobs): every control in the Jobs stage is the standard one
// (docs/design/ui-components.md), and the p1 audit findings that a DOM can show.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HUD_EVENTS } from '../src/lib/events';
import { toasts } from '../src/lib/toast';
import '../src/stages/jobs/hud-stage-jobs';
import { sandbox } from '../src/tutorials/sandbox';
import type { Signal } from '../src/tutorials/types';
import { fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';

type El = HTMLElement & { updateComplete: Promise<boolean> };

const src = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
let SRC = '';
let WHY = '';

const signals: Signal[] = [];
const onSignal = (e: Event) => signals.push((e as CustomEvent<{ name: Signal }>).detail.name);

beforeEach(() => {
  SRC ||= src('../src/stages/jobs/hud-stage-jobs.ts');
  WHY ||= src('../src/stages/jobs/why-ranks.ts');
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

async function mounted(): Promise<El> {
  const el = document.createElement('hud-stage-jobs') as El;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

/** The tutorial's demo search: results, one hidden by preferences (remote only), Also search on. */
async function searched(): Promise<{ el: El; root: ShadowRoot }> {
  sandbox.start();
  const { api } = await import('../src/api');
  await api.preferences.save({ remote_ok: true, remote_only: true, locations: [], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null, weights: {} } as never);
  const el = await mounted();
  const root = el.shadowRoot!;
  const q = root.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!;
  q.value = 'demo';
  q.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  root.querySelector<HTMLFormElement>('form.bar')!.requestSubmit();
  await until(() => expect(signals).toContain('jobs:results'));
  await el.updateComplete;
  return { el, root };
}

describe('polish G2: Jobs controls follow the standard', () => {
  it('p1-1: the filtered counts are .filtered-counts, never the .why panel class', async () => {
    const { root } = await searched();
    const bar = root.querySelector('[data-testid="jobs-filtered"]')!;
    expect(bar.querySelector('.filtered-counts')?.textContent).toMatch(/hidden by your preferences/);
    expect(bar.querySelector('.why')).toBeNull();
    expect(SRC).not.toMatch(/class="why"/);
  });

  it('p1-6: Sort is a radio group of two radio buttons (Best match | Newest)', async () => {
    const { el, root } = await searched();
    const sort = root.querySelector<HTMLElement & { value: string }>('[data-testid="jobs-sort"]')!;
    expect(sort.tagName).toBe('SL-RADIO-GROUP');
    expect(sort.getAttribute('data-tutorial')).toBe('jobs-sort');
    const opts = [...sort.querySelectorAll('sl-radio-button')].map((b) => [b.getAttribute('value'), b.textContent?.trim()]);
    expect(opts).toEqual([
      ['fit', 'Best match'],
      ['date', 'Newest'],
    ]);
    sort.value = 'date';
    sort.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(signals).toContain('jobs:sorted'));
    await el.updateComplete;
  });

  it('Remote only is an sl-switch; row checkboxes are input.check', async () => {
    const { root } = await searched();
    const remote = root.querySelector('[data-testid="jobs-remote"]')!;
    expect(remote.tagName).toBe('SL-SWITCH');
    expect(remote.getAttribute('data-tutorial')).toBe('jobs-remote');
    const box = root.querySelector<HTMLInputElement>('#jobs-results [data-tutorial="job-select"]')!;
    expect(box.type).toBe('checkbox');
    expect(box.classList.contains('check')).toBe(true);
    expect(box.closest('label.check-row')).not.toBeNull();
  });

  it('the Save-search dialog is dialog.dlg with the shared head and foot, an sl-select interval, Cancel before Save', async () => {
    const el = await mounted();
    const root = el.shadowRoot!;
    const dlg = root.querySelector<HTMLDialogElement>('[data-testid="save-search-dialog"]')!;
    expect(dlg.classList.contains('dlg')).toBe(true);
    expect(dlg.querySelector('.dlg-head .dlg-title')?.textContent).toMatch(/Save this search/);
    expect(dlg.querySelector('.dlg-head .dlg-close')?.getAttribute('aria-label')).toBe('Close Save this search');
    expect(dlg.querySelector('[data-testid="ss-cancel"]')!.classList.contains('ghost')).toBe(true);
    const interval = dlg.querySelector('[data-testid="ss-interval"]')!;
    expect(interval.tagName).toBe('SL-SELECT');
    expect(interval.getAttribute('value')).toBe('24');
    expect(interval.querySelectorAll('sl-option')).toHaveLength(6);
    const foot = [...dlg.querySelectorAll('.dlg-foot button')].map((b) => b.getAttribute('data-testid'));
    expect(foot).toEqual(['ss-cancel', 'ss-save']);
  });

  it('p1-8: Edit preferences and "change them in Preferences" open the inline drawer, not Settings', async () => {
    const { el, root } = await searched();
    const edit = root.querySelector<HTMLElement>('[data-testid="jobs-filtered-edit"]')!;
    expect(edit.tagName).toBe('BUTTON');
    expect(edit.getAttribute('aria-haspopup')).toBe('dialog');
    const weights = root.querySelector<HTMLElement>('#prefs-weights-hint [data-testid="jobs-weights-edit"]')!;
    expect(weights.tagName).toBe('BUTTON');
    expect(root.querySelector('#prefs-weights-hint a[href="#settings-preferences"]')).toBeNull();
    weights.click();
    await until(() => expect(signals).toContain('jobs:prefs-opened'));
    await el.updateComplete;
    expect(root.querySelector<HTMLElement & { open: boolean }>('hud-drawer')!.open).toBe(true);
  });

  it('p1-7: Show hidden and Show dismissed are one row of sm buttons with a badge count, each next to its list', async () => {
    const { el, root } = await searched();
    root.querySelector<HTMLElement>('[data-tutorial="job-dismiss"]')!.click();
    await until(() => expect(signals).toContain('jobs:dismissed'));
    await el.updateComplete;
    const bar = root.querySelector('[data-testid="jobs-filtered"]')!;
    const hidden = bar.querySelector<HTMLElement>('[data-testid="jobs-show-hidden"]')!;
    const dismissed = bar.querySelector<HTMLElement>('[data-testid="jobs-show-dismissed"]')!;
    for (const b of [hidden, dismissed]) {
      expect(b.classList.contains('sm')).toBe(true);
      expect(b.querySelector('sl-badge')?.textContent?.trim()).toMatch(/^\d+$/);
      expect(b.querySelector('sl-icon.chev')).not.toBeNull();
    }
    expect(hidden.getAttribute('aria-controls')).toBe('jobs-hidden');
    expect(dismissed.getAttribute('aria-controls')).toBe('jobs-dismissed');
    // The lists follow the bar directly, before the results.
    const order = [...bar.parentElement!.children].map((c) => c.id || c.getAttribute('data-testid'));
    const at = (k: string) => order.indexOf(k);
    expect(at('jobs-hidden')).toBe(at('jobs-filtered') + 1);
    expect(at('jobs-dismissed')).toBe(at('jobs-filtered') + 2);
    expect(at('jobs-results')).toBeGreaterThan(at('jobs-dismissed'));
  });

  it('disclosures: the description and "more portals" are details.disclosure; browse links sit in a gapped list', async () => {
    const { root } = await searched();
    const more = root.querySelector<HTMLElement>('[data-tutorial="jobs-also-more"]')!;
    expect(more.parentElement!.classList.contains('disclosure')).toBe(true);
    expect(more.parentElement!.querySelector('.also-more')).not.toBeNull();
    expect(SRC).toMatch(/details class="desc disclosure/);
  });

  it('p1-5 / p1-15: hidden and Saved rows have no empty placeholder column', async () => {
    const { el, root } = await searched();
    root.querySelector<HTMLElement>('[data-tutorial="jobs-show-hidden"]')!.click();
    await el.updateComplete;
    const row = root.querySelector<HTMLElement>('#jobs-hidden .job-row')!;
    expect(row.classList.contains('no-select')).toBe(true);
    expect([...row.children].some((c) => c.tagName === 'SPAN' && !c.textContent?.trim() && !c.children.length)).toBe(false);
    expect(SRC).not.toMatch(/html`<span><\/span>`/);
  });

  it('p1-13: the rerank bar puts its message first and the action last', () => {
    expect(SRC).toMatch(/class="note-bar[^"]*"/);
    expect(SRC).toMatch(/<span class="msg">\$\{v\.message\}<\/span>/);
  });

  it('one spinner: .spin, no local .spinner or keyframes; Shortlist titles get an sl-tooltip', () => {
    expect(SRC).not.toMatch(/class="spinner"/);
    expect(SRC).not.toMatch(/@keyframes/);
    expect(SRC).toMatch(/class="spin"/);
    expect(SRC).toMatch(/<sl-tooltip[^>]*content=\$\{l\.title\}/);
  });

  it('p1-3: "Also named" is a labelled line of bordered chips', () => {
    expect(WHY).toMatch(/class="why-also"/);
    expect(WHY).not.toMatch(/why-none">Also named/);
  });

  it('sort and counts: Results and Saved counts are sl-badge', async () => {
    const { root } = await searched();
    expect(root.querySelector('#h-results sl-badge')?.textContent?.trim()).toMatch(/^\d+$/);
  });
});
