// ats-align: the ATS score heading shows a long job name in full (hud-chip `wrap`, a tooltip), the
// Headline readout wraps to two lines, the compact spacing is scoped to the Resumes side panels, and
// the assistant's "Improve this match" chip. Fictional data only.
import { afterEach, describe, expect, it } from 'vitest';
import '../src/components/hud-chip';
import '../src/stages/resumes/hud-stage-resumes';
import type { Application } from '../src/api';
import { IMPROVE_MATCH_PROMPT, suggestionsFor } from '../src/components/assistant-model';
import { fakeFetch, until } from './fake-fetch';

type Stage = HTMLElement & { updateComplete: Promise<boolean> };
const JOB = 'Principal Staff Frontend Platform Engineer, Developer Experience · Quillfeather Interplanetary Logistics and Cartography Consortium Holdings International';
const HEADLINE = 'Senior Frontend Engineer (React, TypeScript, design systems, accessibility, performance budgets, Core Web Vitals)';

function app(): Application {
  return {
    id: 'm1',
    job: JOB,
    slug: 'm1',
    status: 'generated',
    notes: '',
    created_ms: Date.now(),
    updated_ms: Date.now(),
    builds: 1,
    downloads: 0,
    last_download_ms: null,
    jd_file: '',
    pdf: 'output/m1.pdf',
    tex: '',
    report: { match_pct: 72, claim_pct: 90, verified_pct: 90, total_terms: 3, pages: 1, headline: HEADLINE, matched: [{ term: 'react', surface: 'React', count: 1, weight: 1 }], cut: [], gaps: [{ term: 'kubernetes', surface: 'Kubernetes', count: 1, weight: 1 }], document: [], source: { url: '', strategy: 'test', title: 'Principal Staff Frontend Platform Engineer', company: 'Quillfeather', quality: 1, checks: [] } } as unknown as Application['report'],
    events: [],
  };
}

function mount(): Stage {
  const apps = [app()];
  fakeFetch({
    'GET /api/applications': () => apps,
    'GET /api/stats': () => ({ total: 1, by_status: { generated: 1 }, avg_match: 72, downloads: 0, top_gaps: [] }),
    'GET /api/applications/build-state': () => ({ items: { m1: { stale: false, reason: '', custom: false, label: '' } }, stale: 0 }),
    'GET /api/runs': () => [],
    'GET /api/account': () => ({ name: 'Sam Example', email: '', tour_done: true }),
    'GET /api/apply/missions': () => ({ missions: [] }),
    'GET /api/apply/current': () => ({ session: null }),
  });
  const el = document.createElement('hud-stage-resumes') as Stage;
  document.body.append(el);
  return el;
}

const $ = <T extends Element = HTMLElement>(el: Stage, sel: string) => el.shadowRoot!.querySelector<T>(sel);
const cssOf = (tag: string) => ((customElements.get(tag) as unknown as { elementStyles: { cssText: string }[] }).elementStyles ?? []).map((s) => s.cssText).join('\n');
/** The declarations of the first rule whose selector list is exactly `selector`. */
const rule = (css: string, selector: string) => {
  const flat = css.replace(/\s+/g, ' ');
  const at = flat.indexOf(`${selector} {`);
  return at < 0 ? null : flat.slice(at + selector.length + 2, flat.indexOf('}', at));
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('hud-chip wrap', () => {
  it('is opt-in: a wrap chip wraps anywhere, a plain chip keeps one line', async () => {
    const css = cssOf('hud-chip');
    expect(rule(css, 'span')).toMatch(/white-space: nowrap/);
    const wrap = rule(css, ':host([wrap]) span');
    expect(wrap).toMatch(/white-space: normal/);
    expect(wrap).toMatch(/overflow-wrap: anywhere/);
    const c = document.createElement('hud-chip') as HTMLElement & { wrap: boolean; updateComplete: Promise<boolean> };
    document.body.append(c);
    c.wrap = true;
    await c.updateComplete;
    expect(c.hasAttribute('wrap')).toBe(true);
  });
});

describe('the ATS score heading', () => {
  it('shows the whole job name on its own line, wrapping, with no tooltip (it is always visible)', async () => {
    const el = mount();
    await until(() => expect($(el, '[data-app-id="m1"] [data-testid="open-btn"]')).toBeTruthy(), 10_000);
    $<HTMLButtonElement>(el, '[data-app-id="m1"] [data-testid="open-btn"]')!.click();
    await until(() => expect($(el, '#h-score hud-chip')?.textContent?.trim()).toBe(JOB), 10_000);
    const chip = $(el, '#h-score hud-chip')!;
    expect(chip.hasAttribute('wrap')).toBe(true);
    expect(chip.closest('sl-tooltip')).toBeNull();
    const css = cssOf('hud-stage-resumes');
    expect(css.replace(/\s+/g, ' ')).not.toMatch(/\.head-chip \{[^}]*overflow: hidden/);
    expect(rule(css, 'h2 .head-chip')).toMatch(/flex-basis: 100%/);
  });

  it('wraps the Headline to two lines with its full text in a tooltip', async () => {
    const el = mount();
    await until(() => expect($(el, '[data-app-id="m1"] [data-testid="open-btn"]')).toBeTruthy(), 10_000);
    $<HTMLButtonElement>(el, '[data-app-id="m1"] [data-testid="open-btn"]')!.click();
    await until(() => expect($(el, '[data-testid="gauge-headline"]')).toBeTruthy(), 10_000);
    const dd = $(el, '[data-testid="gauge-headline"]')!;
    expect(dd.querySelector('sl-tooltip')?.getAttribute('content')).toBe(HEADLINE);
    // Keyboard users can reach the full text too (review round 1).
    expect(dd.querySelector('sl-tooltip')?.getAttribute('trigger')).toBe('hover focus');
    expect(dd.querySelector('sl-tooltip > span')?.getAttribute('tabindex')).toBe('0');
    const css = cssOf('hud-stage-resumes');
    const clamp = rule(css, 'dl.readouts dd.clamp');
    expect(clamp).toMatch(/-webkit-line-clamp: 2/);
    expect(rule(css, 'dl.readouts dd')).not.toMatch(/white-space: nowrap/);
  });
});

describe('compact Resumes side panels', () => {
  it('tightens the ATS score and Skill confidence panels with tokens, inside .c-insights only', () => {
    const css = cssOf('hud-stage-resumes');
    expect(rule(css, '.c-insights .panel')).toMatch(/padding: var\(--sp-3\)/);
    expect(rule(css, '.c-insights .panel + .panel')).toMatch(/margin-top: var\(--sp-3\)/);
    expect(rule(css, '.c-insights .gauge')).toMatch(/gap: (var\(--sp-1\) )?var\(--sp-3\)/);
    expect(rule(css, '.c-insights .sub')).toMatch(/var\(--sp-2\)/);
    // Tokens only: no raw px in the compact rules.
    const compact = css.replace(/\s+/g, ' ').match(/\.c-insights [^{]*\{[^}]*\}/g) ?? [];
    expect(compact.length).toBeGreaterThan(4);
    for (const r of compact) expect(r).not.toMatch(/\d+px/);
  });
});

describe('Improve this match', () => {
  const item = { kind: 'application', id: 'm1', label: 'Quillfeather Platform Engineer' };

  it('is a chip on Resumes with a mission open, right after Review against the JD', () => {
    const s = suggestionsFor({ stage: 'resumes', item });
    expect(s[0]!.label).toBe('Review against the JD');
    expect(s[1]).toMatchObject({ label: 'Improve this match', prompt: IMPROVE_MATCH_PROMPT });
  });

  it('is not offered without a mission or elsewhere', () => {
    for (const ctx of [{ stage: 'resumes' }, { stage: 'settings' }, { stage: 'jobs' }, { stage: 'pipeline', item }]) {
      expect(suggestionsFor(ctx).map((x) => x.label)).not.toContain('Improve this match');
    }
  });

  it('names no job and no skill, so the prompt itself can never back a gap skill', () => {
    const p = suggestionsFor({ stage: 'resumes', item })[1]!.prompt;
    expect(p).not.toContain(item.label);
    expect(p).not.toContain('Quillfeather');
    expect(p).toMatch(/^Improve this match:/);
    expect(p).toMatch(/real gaps/);
    expect(p).toMatch(/rebuild/);
    expect(p.length).toBeLessThan(400);
  });
});
