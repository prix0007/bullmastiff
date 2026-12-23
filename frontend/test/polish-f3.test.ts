// Final polish F3: Settings part 2 and the Settings-wide leftovers (q5-1, q5-2, q5-4, q6-1, q6-5,
// q6-8, q9-3, q9-8, q9-9). Layout at 1440/1024/390 is measured in e2e/polish-f3.spec.js.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import '../src/stages/settings/tab-profile';
import '../src/stages/settings/tab-saved';
import '../src/stages/settings/tab-learning';
import '../src/stages/settings/tab-preferences';
import { learning } from '../src/stages/settings/learning-store';
import type { SavedItem } from '../src/stages/settings/saved-model';
import { fakeFetch, until } from './fake-fetch';

const read = (f: string) => readFileSync(join(process.cwd(), f), 'utf8');
type Tab = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

function mount(tag: string): Tab {
  const el = document.createElement(tag) as Tab;
  el.active = true;
  document.body.append(el);
  return el;
}

const DOC = {
  headlines: [{ id: 'h1', text: 'Your headline' }, { id: 'h2', text: 'Data Analyst' }],
  summaries: [{ id: 's1', text: 'A short summary about you.' }],
  skills: [],
  experience: [
    {
      index: 0,
      title: 'Engineer',
      company: 'Acme',
      dates: '2020 – now',
      max_bullets: 4,
      bullets: [{ id: 'b1', text: 'Shipped a thing', pin: false, boost: 0 }],
    },
  ],
  projects: [],
  can_undo: false,
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('polish F3 · Profile', () => {
  it('q5-4: the blank template headline and summary render as muted placeholders, and edit from empty', async () => {
    fakeFetch({ 'GET /api/profile/doc': () => DOC, 'GET /api/profile/sources': () => ({ links: {}, resumes: [] }) });
    const el = mount('hud-settings-profile');
    await until(() => expect(el.querySelector('.pitem[data-id="h1"]')).not.toBeNull());
    const tpl = el.querySelector('.pitem[data-id="h1"] .ptext')!;
    expect(tpl.classList.contains('is-template')).toBe(true);
    expect(tpl.textContent).toMatch(/Your headline/);
    expect(tpl.textContent).toMatch(/placeholder/i);
    expect(el.querySelector('.pitem[data-id="s1"] .ptext')!.classList.contains('is-template')).toBe(true);
    expect(el.querySelector('.pitem[data-id="h2"] .ptext')!.classList.contains('is-template')).toBe(false);
    el.querySelector<HTMLButtonElement>('.pitem[data-id="h1"] [data-testid="pitem-edit"]')!.click();
    await el.updateComplete;
    const ta = el.querySelector<HTMLTextAreaElement>('.pitem[data-id="h1"] textarea')!;
    expect(ta.value).toBe('');
    expect(ta.placeholder).toBe('Your headline');
  });

  it('q5-1, q5-2: a bullet toolbar is its tools then its own Delete cell; Priority has no native spinner', async () => {
    fakeFetch({ 'GET /api/profile/doc': () => DOC, 'GET /api/profile/sources': () => ({ links: {}, resumes: [] }) });
    const el = mount('hud-settings-profile');
    await until(() => expect(el.querySelector('.pitem[data-id="b1"] .pactions')).not.toBeNull());
    const bar = el.querySelector('.pitem[data-id="b1"] .pactions')!;
    const kids = [...bar.children].map((c) => c.localName + (c.className ? `.${String(c.className).trim().split(/\s+/).join('.')}` : ''));
    expect(kids).toEqual(['div.ptools', 'hud-confirm-delete']);
    // Priority and the move arrows are one group, so they wrap together.
    const order = bar.querySelector('.ptools .porder')!;
    expect(order.querySelector('[data-testid="pitem-priority"]')).not.toBeNull();
    expect(order.querySelector('.btn-group')).not.toBeNull();
    const css = read('src/stages/settings/tab-kit.ts');
    expect(css).toMatch(/\.prio input::-webkit-inner-spin-button/);
    expect(css).toMatch(/appearance:\s*textfield/);
  });
});

describe('polish F3 · Preferences chips (q6-1)', () => {
  it('a chip label carries its full text as a title, for the ellipsis', async () => {
    fakeFetch({
      'GET /api/preferences': () => ({
        preferences: { remote_ok: true, remote_only: false, locations: ['Remote EU (a long location name for wrapping)'], seniority_min: null, seniority_max: null, exclude_title_words: [], exclude_companies: [], salary_floor: null, weights: {}, rerank: { enabled: false, top_n: 20, daily_cap: 20 } },
        saved: true,
        levels: [],
        currencies: ['EUR'],
      }),
    });
    const el = mount('hud-settings-preferences');
    await until(() => expect(el.querySelector('[data-testid="pref-chip"]')).not.toBeNull());
    const label = el.querySelector<HTMLElement>('[data-testid="pref-chip"]')!;
    expect(label.classList.contains('pchip-label')).toBe(true);
    expect(label.title).toBe('Remote EU (a long location name for wrapping)');
    const css = read('src/stages/settings/settings-styles.ts');
    expect(css).toMatch(/\.pchip\s*\{[^}]*max-width:\s*100%[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.pchip-label\s*\{[^}]*text-overflow:\s*ellipsis/);
  });
});

const ITEM: SavedItem = { id: 7, query: { q: 'rust engineer' }, interval_hours: 24, min_score: 60, enabled: true, next_run_ms: Date.now() + 3600_000, last_run: null, backoff: [] };

describe('polish F3 · Saved searches (q6-5)', () => {
  it('the score error spans the edit form, under the fields', async () => {
    fakeFetch({ 'PUT /api/saved-searches/7': () => ITEM });
    const row = document.createElement('hud-saved-row') as HTMLElement & { item: SavedItem; updateComplete: Promise<boolean> };
    row.item = ITEM;
    document.body.append(row);
    await row.updateComplete;
    row.querySelector<HTMLButtonElement>('[data-testid="saved-edit"]')!.click();
    await row.updateComplete;
    row.querySelector<HTMLInputElement>('[data-testid="saved-edit-min"]')!.value = '150';
    row.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await row.updateComplete;
    const err = row.querySelector('[data-testid="saved-edit-min-error"]')!;
    expect(err.parentElement?.localName).toBe('form');
    expect(err.previousElementSibling?.classList.contains('saved-edit-fields')).toBe(true);
    expect(row.querySelector('[data-testid="saved-edit-min"]')!.getAttribute('aria-describedby')).toContain(err.id);
  });
});

describe('polish F3 · Learning (q6-8)', () => {
  it('the state is a hud-chip with a tone, not an sl-badge', async () => {
    fakeFetch({ 'GET /api/learning/status': () => ({ labelled: 40, min_events: 30, in_use: 'learned', use_learned: true, decision: null }) });
    learning.status.set(null);
    const el = mount('hud-settings-learning');
    await until(() => expect(el.querySelector('[data-testid="learning-state"]')).not.toBeNull());
    const chip = el.querySelector('[data-testid="learning-state"]')!;
    expect(chip.localName).toBe('hud-chip');
    expect(chip.getAttribute('tone')).toBe('ok');
  });
});

describe('polish F3 · dead and legacy styles (q9-3, q9-9) and the docs (q9-8)', () => {
  it('settings-styles has no legacy --focus-ring, no select selectors and no .switch-help', () => {
    const css = read('src/stages/settings/settings-styles.ts');
    expect(css).not.toMatch(/var\(--focus-ring\)/);
    expect(css).not.toMatch(/(?<![\w-])select(?![\w-])/);
    expect(css).not.toMatch(/switch-help/);
    expect(css).not.toMatch(/legacy label\/input, \.alert and \.switch-\*/);
    for (const f of ['tab-learning.ts', 'tab-preferences.ts']) expect(read(`src/stages/settings/${f}`)).not.toMatch(/switch-help/);
  });

  it('form-styles has no native select selectors', () => {
    expect(read('src/components/form-styles.ts')).not.toMatch(/\.field select/);
  });

  it('ui-components.md sanctions the hand-made tablists and the native range slider', () => {
    const doc = read('../docs/design/ui-components.md');
    expect(doc).toMatch(/Tabs?\b.*role="tablist"/i);
    expect(doc).toMatch(/Settings.*Activity|Activity.*Settings/);
    expect(doc).toMatch(/type="range"/);
  });
});

describe('polish F3 · dialogs (q7-1, q7-3) and the import review (q7-7)', () => {
  it('q7-1: a Settings panel heading rule never reaches a dialog title', () => {
    const css = read('src/stages/settings/settings-styles.ts');
    expect(css).toMatch(/\.panel h2:not\(\.dlg-title\)/);
  });

  it('q7-3: every .dlg-foot and sl-dialog footer button is --ctl-lg; sl-dialog has the modal chrome', () => {
    const css = read('src/components/sl-parts.ts');
    expect(css).toMatch(/\.dlg-foot \.btn,\s*sl-dialog > \[slot='footer'\]\s*\{[^}]*min-height: var\(--ctl-lg\)/);
    expect(css).toMatch(/sl-dialog::part\(header\)\s*\{[^}]*border-bottom: var\(--border\)/);
    expect(css).toMatch(/sl-dialog::part\(footer\)\s*\{[^}]*border-top: var\(--border\)/);
  });

  it('q7-7: a row typed in the wizard is dimmed, and Select all says it leaves it out', async () => {
    const { contract } = await import('./contract');
    const { defaultTicks } = await import('../src/sources/import-model');
    await import('../src/sources/hud-import-review');
    const proposals = contract<{ proposals: never[] }>('import-doc.json').proposals;
    const el = document.createElement('hud-import-review') as unknown as HTMLElement & { proposals: unknown; ticked: Set<string>; typed: unknown; updateComplete: Promise<boolean> };
    el.proposals = proposals;
    el.ticked = defaultTicks(proposals);
    el.typed = { links: { linkedin: 'https://www.linkedin.com/in/demo-jordan-sample', github: null, x: null, portfolio: null, other: [] } };
    document.body.append(el);
    await el.updateComplete;
    expect(el.querySelector('[data-id="p5"]')!.classList.contains('typed')).toBe(true);
    expect(el.querySelector('[data-testid="import-all-links"]')!.textContent).toMatch(/except 1 you typed/);
    expect(read('src/sources/sources.css')).toMatch(/\.ir-item\.typed[^{]*\{[^}]*opacity/);
  });
});
