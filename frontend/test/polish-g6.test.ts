// polish-ui-components G6: Settings → Preferences and Learning on the standard controls, and
// settings-styles on the shared form and panel styles (decisions D2-D5, D7, D11, D14).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deep, deepAll, fakeFetch, until } from './fake-fetch';
import { settingsStyles } from '../src/stages/settings/settings-styles';
import { formStyles } from '../src/components/form-styles';
import { panelStyles } from '../src/components/styles';
import '../src/stages/settings/tab-preferences';
import '../src/stages/settings/tab-learning';
import { learning } from '../src/stages/settings/learning-store';
import type { Prefs } from '../src/stages/settings/prefs-model';

const css = settingsStyles.cssText;
const read = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');

describe('polish G6: settings-styles', () => {
  it('composes the shared form and panel styles instead of its own copies', () => {
    expect(css).toContain(formStyles.cssText.trim().slice(0, 80));
    expect(css).toContain(panelStyles.cssText.trim().slice(0, 80));
    // No local spinner, keyframes, or legacy radio rules: .spin comes from controlStyles.
    expect(css).not.toMatch(/@keyframes spin\b/);
    expect(css).not.toMatch(/(^|\n)\s*\.spin\s*\{/);
    expect(css).not.toMatch(/(^|\n)\s*\.radio\s*\{/);
    // One field-error look: the shared one.
    expect(css.match(/(^|\n)\s*\.field-error \{/g)?.length).toBe(1);
  });

  it('tabs: inset focus ring from the token, an underline on hover', () => {
    expect(css).toMatch(/\.tab:focus-visible\s*\{[^}]*var\(--focus-ring-inset\)/);
    expect(css).toMatch(/\.tab:hover\s*\{[^}]*border-bottom-color/);
  });

  it('preferences rhythm: --sp-6 between groups, --sp-2 from hint to control; group labels fs-md/600', () => {
    expect(css).toMatch(/\.pref-group \+ \.pref-group\s*\{[^}]*var\(--sp-6\)/);
    expect(css).toMatch(/\.pref-group \.hint\s*\{[^}]*margin: 0 0 var\(--sp-2\)/);
    expect(css).toMatch(/\.group-label[^{]*\{[^}]*var\(--fs-md\)[^}]*var\(--fw-strong\)/);
    expect(css).toMatch(/\.sub-label\s*\{[^}]*color: var\(--muted\)/);
  });

  it('sticky Save bar: divider and shadow, one row', () => {
    expect(css).toMatch(/\.prefs-bar\s*\{[^}]*flex-wrap: nowrap[^}]*border-bottom[^}]*box-shadow/);
  });

  it('weights: the label column does not wrap; two rows below 600', () => {
    expect(css).toMatch(/\.weight label\s*\{[^}]*white-space: nowrap/);
    expect(css).toMatch(/@media \(max-width: 599px\)\s*\{[^@]*\.weight\s*\{[^}]*grid-template-areas/);
  });

  it('learning: a margin after the head and a bordered progress track', () => {
    expect(css).toMatch(/\.learning-head\s*\{[^}]*margin-bottom/);
    expect(css).toMatch(/\.learning-track\s*\{[^}]*border: 1px solid var\(--line-2\)/);
  });

  // The polish merge retired .switch-row and .switch-track once G6 and G7 both used sl-switch.
  it('keeps every class the other Settings tabs (G7) use', () => {
    for (const c of ['.sr-only', '.two', '.col', '.narrow', '.panel h2', '.tag', '.hint', '.form-row', '.alert', '.note', '.actions', '.empty', '.saved-row', '.portal-row', '.pitem', '.profile-bar', '.dot']) {
      expect(css, c).toContain(c);
    }
  });
});

const saved: Prefs = {
  remote_ok: true,
  remote_only: false,
  locations: [],
  seniority_min: null,
  seniority_max: 'senior',
  exclude_title_words: ['intern'],
  exclude_companies: [],
  salary_floor: null,
  weights: { skill_coverage: 0.5 },
  rerank: { enabled: false, top_n: 20, daily_cap: 20 },
} as Prefs;

async function mountPrefs(): Promise<HTMLElement> {
  fakeFetch({ 'GET /api/preferences': () => ({ preferences: saved, saved: true, defaults: saved, levels: ['junior', 'senior'], currencies: ['USD', 'INR'] }) });
  const el = document.createElement('hud-settings-preferences') as HTMLElement & { active: boolean; embedded: boolean };
  el.embedded = true;
  el.active = true;
  document.body.append(el);
  await until(() => expect(deep(el, '[data-testid="prefs-titles"]')).not.toBeNull());
  return el;
}

describe('polish G6: Preferences controls', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('Where you can work is an sl-radio-group of sl-radio, keeping the per-option test ids', async () => {
    const el = await mountPrefs();
    const group = deep(el, 'sl-radio-group[data-tutorial="prefs-remote"]');
    expect(group).not.toBeNull();
    expect(deepAll(group!, 'sl-radio').map((r) => r.dataset.testid)).toEqual(['prefs-remote-ok', 'prefs-remote-only', 'prefs-onsite']);
    expect((group as HTMLElement & { value: string }).value).toBe('remote_ok');
    expect(deep(el, 'input[type="radio"]')).toBeNull();
  });

  it('seniority and currency are sl-select; salary is one joined amount + currency group', async () => {
    const el = await mountPrefs();
    for (const id of ['prefs-seniority-min', 'prefs-seniority-max', 'prefs-salary-currency']) expect(deep(el, `[data-testid="${id}"]`)?.tagName, id).toBe('SL-SELECT');
    expect(deep(el, 'select')).toBeNull();
    expect((deep(el, '[data-testid="prefs-seniority-max"]') as HTMLElement & { value: string }).value).toBe('senior');
    expect((deep(el, '[data-testid="prefs-seniority-min"]') as HTMLElement & { value: string }).value).toBe('any');
    const joined = deep(el, '.joined');
    expect(joined?.querySelector('[data-testid="prefs-salary-amount"]')).not.toBeNull();
    expect(joined?.querySelector('[data-testid="prefs-salary-currency"]')).not.toBeNull();
  });

  it('picking a seniority updates the draft (sl-change)', async () => {
    const el = await mountPrefs();
    const min = deep(el, '[data-testid="prefs-seniority-min"]') as HTMLElement & { value: string };
    min.value = 'junior';
    min.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(deep(el, '[data-testid="prefs-state"]')?.textContent).toContain('Unsaved'));
    expect((el as unknown as { takeDraft: () => { draft: Prefs } }).takeDraft().draft.seniority_min).toBe('junior');
  });

  it('the rerank switch is sl-switch; the number fields have range help and a unit', async () => {
    const el = await mountPrefs();
    expect(deep(el, '[data-testid="prefs-rerank"]')?.tagName).toBe('SL-SWITCH');
    expect(deep(el, '.switch-track')).toBeNull();
    const top = deep<HTMLInputElement>(el, '#prefs-rerank-top-n')!;
    const cap = deep<HTMLInputElement>(el, '#prefs-rerank-cap')!;
    for (const [inp, range] of [[top, '2–50'], [cap, '1–500']] as const) {
      const ids = (inp.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
      const help = ids.map((id) => el.querySelector(`#${id}`)?.textContent ?? '').join(' ');
      expect(help).toContain(range);
      expect(inp.closest('.with-unit')?.querySelector('.unit')?.textContent?.trim()).toBeTruthy();
    }
  });

  it('an empty chip list is hidden; chips are hud-chip tags that keep pref-chip', async () => {
    const el = await mountPrefs();
    expect(deep(el, '[data-testid="prefs-locations"]')!.hidden).toBe(true);
    const titles = deep(el, '[data-testid="prefs-titles"]')!;
    expect(titles.hidden).toBe(false);
    expect(titles.querySelector('hud-chip [data-testid="pref-chip"]')?.textContent).toBe('intern');
    expect(titles.querySelector('button[aria-label="Remove title word intern"]')).not.toBeNull();
  });

  it('group labels and muted sub-labels', async () => {
    const el = await mountPrefs();
    expect(deepAll(el, '.group-label').length).toBeGreaterThanOrEqual(6);
    expect(deepAll(el, '.sub-label').length).toBeGreaterThanOrEqual(4);
  });
});

describe('polish G6: Learning', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('state is a hud-chip, the switch an sl-switch, the progress a bordered track', async () => {
    fakeFetch({ 'GET /api/learning/status': () => ({ labelled: 40, min_events: 30, in_use: 'learned', use_learned: true, decision: null }) });
    learning.status.set(null);
    const el = document.createElement('hud-settings-learning') as HTMLElement & { active: boolean };
    document.body.append(el);
    el.active = true;
    await until(() => expect(deep(el, '[data-testid="learning-state"]')).not.toBeNull());
    // Final polish F3 (q6-8): the state is a hud-chip with a tone.
    const chip = deep(el, '[data-testid="learning-state"]')!;
    expect(chip.tagName).toBe('HUD-CHIP');
    expect(chip.getAttribute('tone')).toBe('ok');
    expect(deep(el, '[data-testid="learning-use"]')?.tagName).toBe('SL-SWITCH');
    expect(deep(el, '[data-testid="learning-progress"]')?.classList.contains('learning-track')).toBe(true);
  });
});

describe('polish G6: tutorial lookups', () => {
  it('the Preferences tutorial drives sl-radio and sl-select, not native radios or selects', () => {
    const src = read('src/tutorials/catalogue/settings/preferences.ts');
    expect(src).not.toContain('input[type="radio"]');
    expect(src).toContain('sl-radio');
    expect(src).not.toMatch(/\bchoose\(/);
  });
  it('the Learning tutorial clicks the sl-switch host', () => {
    expect(read('src/tutorials/catalogue/settings/learning.ts')).not.toContain("${sel('learning-use')} input");
  });
});

describe('polish G6: an external Save bar (the Jobs drawer footer)', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  type Form = HTMLElement & { externalBar: boolean; dirty: boolean; saving: boolean; stateText: string; save: () => Promise<void>; discard: () => void; updateComplete: Promise<boolean> };

  it('externalBar hides the bar; dirty, saving, stateText, save(), discard() and prefs-state drive a host bar', async () => {
    const calls: unknown[] = [];
    fakeFetch({
      'GET /api/preferences': () => ({ preferences: saved, saved: true, defaults: saved, levels: ['junior', 'senior'], currencies: ['USD'] }),
      'PUT /api/preferences': (body) => {
        calls.push(body);
        return { preferences: body };
      },
    });
    const el = document.createElement('hud-settings-preferences') as Form;
    (el as unknown as { embedded: boolean }).embedded = true;
    el.externalBar = true;
    (el as unknown as { active: boolean }).active = true;
    const events: Array<{ dirty: boolean; saving: boolean; stateText: string }> = [];
    el.addEventListener('prefs-state', (e) => events.push((e as CustomEvent).detail));
    document.body.append(el);
    await until(() => expect(deep(el, '[data-testid="prefs-titles"]')).not.toBeNull());
    expect(deep(el, '.prefs-bar')).toBeNull();
    expect(el.dirty).toBe(false);
    expect(el.saving).toBe(false);
    expect(el.stateText).toBeTruthy();
    const min = deep(el, '[data-testid="prefs-seniority-min"]') as HTMLElement & { value: string };
    min.value = 'junior';
    min.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(el.dirty).toBe(true));
    await until(() => expect(events.at(-1)?.dirty).toBe(true));
    expect(events.at(-1)?.stateText).toContain('Unsaved');
    el.discard();
    await until(() => expect(el.dirty).toBe(false));
    min.value = 'senior';
    min.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    await until(() => expect(el.dirty).toBe(true));
    await el.save();
    expect(calls.length).toBe(1);
    await until(() => expect(events.at(-1)).toMatchObject({ dirty: false, saving: false }));
    expect(events.some((e) => e.saving)).toBe(true);
  });

  it('without externalBar the Settings bar renders as before', async () => {
    const el = await mountPrefs();
    expect(deep(el, '.prefs-bar [data-testid="prefs-save"]')).not.toBeNull();
  });
});
