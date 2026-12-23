// jd-title-headline: the mission's role in the Resumes detail header (company-model.ts role helpers and
// the shared inline editor wired to PATCH /api/applications/{id} {role}), and the build report's
// headline-origin line; summary-follows-title: the summary-origin line beside it. Fictional data only.
import { afterEach, describe, expect, it } from 'vitest';
import '../src/components/hud-chip';
import '../src/stages/resumes/hud-stage-resumes';
import type { Application, Report } from '../src/api';
import { ROLE_MAX, checkRole, headlineOriginLine, roleLabel, summaryOriginLine } from '../src/stages/resumes/company-model';
import { fakeFetch, until } from './fake-fetch';

describe('checkRole', () => {
  it('trims and squeezes spaces; empty clears; 80 characters fit', () => {
    expect(checkRole('  Senior   Frontend Engineer ', 'Frontend Engineer')).toEqual({ ok: true, role: 'Senior Frontend Engineer' });
    expect(checkRole('  ', 'Frontend Engineer')).toEqual({ ok: true, role: null });
    expect(ROLE_MAX).toBe(80);
    expect(checkRole('x'.repeat(ROLE_MAX), null).ok).toBe(true);
  });
  it('says when nothing changed', () => {
    expect(checkRole(' Frontend Engineer ', 'Frontend Engineer')).toEqual({ ok: 'same' });
    expect(checkRole('', null)).toEqual({ ok: 'same' });
  });
  it('refuses 81 characters and more than one line', () => {
    for (const bad of ['x'.repeat(ROLE_MAX + 1), 'Frontend\nEngineer', 'a\u0007b']) {
      const r = checkRole(bad, null);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
      if (r.ok === false) expect(r.error).toMatch(/80/);
    }
  });
});

describe('roleLabel', () => {
  it('names the role, marks a Claude read, and offers Add role when there is none', () => {
    expect(roleLabel({ role: 'Frontend Engineer', role_by: 'source' })).toEqual({ text: 'Frontend Engineer', ai: false, empty: false });
    expect(roleLabel({ role: 'Frontend Engineer', role_by: 'claude', role_ai: true })).toEqual({ text: 'Frontend Engineer', ai: true, empty: false });
    // The user's own value is never marked as Claude's, even after Claude was asked once.
    expect(roleLabel({ role: 'UI Engineer', role_by: 'user', role_ai: true })).toEqual({ text: 'UI Engineer', ai: false, empty: false });
    expect(roleLabel({ role: null, role_by: 'none' })).toEqual({ text: 'Add role', ai: false, empty: true });
    expect(roleLabel({})).toEqual({ text: 'Add role', ai: false, empty: true });
  });
});

describe('headlineOriginLine', () => {
  const r = (o: Partial<Report>) => o as Report;
  it('says where the headline came from', () => {
    expect(headlineOriginLine(r({ headline_origin: 'jd_title', headline_removed: [] }))).toBe('From the job title');
    expect(headlineOriginLine(r({ headline_origin: 'profile', headline_removed: [] }))).toBe('From your profile');
    expect(headlineOriginLine(r({ headline_origin: 'fixed' }))).toBe('Fixed in build options');
  });
  it('names the ranks left out', () => {
    expect(headlineOriginLine(r({ headline_origin: 'jd_title', headline_removed: ['Staff'] }))).toBe('From the job title · Staff left out: not in your profile');
    expect(headlineOriginLine(r({ headline_origin: 'jd_title', headline_removed: ['Staff', 'Lead'] }))).toBe('From the job title · Staff, Lead left out: not in your profile');
  });
  it('says nothing for older builds', () => {
    expect(headlineOriginLine(r({}))).toBeNull();
    expect(headlineOriginLine(r({ headline_origin: null }))).toBeNull();
    expect(headlineOriginLine(undefined)).toBeNull();
  });
});

// ------------------------------------------------------------------ the detail header

type Stage = HTMLElement & { updateComplete: Promise<boolean> };

function app(role: string | null, by: string | null, ai = false, report: Partial<Report> = {}): Application {
  return {
    id: 'quill-fe',
    job: 'Quillfeather Labs: Staff Frontend Engineer',
    slug: 'Quillfeather-Labs-Staff-Frontend-Engineer',
    status: 'generated',
    notes: '',
    created_ms: Date.now(),
    updated_ms: Date.now(),
    builds: 1,
    downloads: 0,
    last_download_ms: null,
    jd_file: '',
    pdf: 'output/Jordan-Quillfeather-Labs-Frontend-Engineer-Resume.pdf',
    tex: '',
    report: { match_pct: 72, claim_pct: 90, verified_pct: 90, total_terms: 1, pages: 1, headline: 'Frontend Engineer', matched: [], cut: [], gaps: [], document: [], ...report } as unknown as Application['report'],
    events: [],
    company: 'Quillfeather Labs',
    company_by: 'source',
    company_ai: false,
    role,
    role_by: by,
    role_ai: ai,
  };
}

function mount(first: Application, patch: (body: unknown) => unknown = () => undefined) {
  let current = first;
  const fake = fakeFetch({
    'GET /api/applications': () => [current],
    'GET /api/stats': () => ({ total: 1, by_status: { generated: 1 }, avg_match: 72, downloads: 0, top_gaps: [] }),
    'GET /api/applications/build-state': () => ({ items: {}, stale: 0 }),
    'GET /api/runs': () => [],
    'GET /api/account': () => ({ name: 'Jordan Sample', email: '', tour_done: true }),
    'GET /api/apply/missions': () => ({ missions: [] }),
    'GET /api/apply/current': () => ({ session: null }),
    'PATCH /api/applications/quill-fe': async (body) => {
      const out = await patch(body);
      if (out && typeof out === 'object' && 'status' in out) return out;
      const b = body as { role?: string; company?: string };
      if (typeof b.role === 'string') current = { ...current, role: b.role.trim() || null, role_by: 'user' };
      if (typeof b.company === 'string') current = { ...current, company: b.company.trim() || null, company_by: 'user' };
      return current;
    },
  });
  const el = document.createElement('hud-stage-resumes') as Stage;
  document.body.append(el);
  return { el, fake };
}

const $ = <T extends Element = HTMLElement>(el: Stage, sel: string) => el.shadowRoot!.querySelector<T>(sel);

async function open(el: Stage) {
  await until(() => expect($(el, '[data-app-id="quill-fe"] [data-testid="open-btn"]')).toBeTruthy(), 10_000);
  $<HTMLButtonElement>(el, '[data-app-id="quill-fe"] [data-testid="open-btn"]')!.click();
  await until(() => expect($(el, '[data-testid="role-btn"]')).toBeTruthy(), 10_000);
}

const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
};
const key = (input: HTMLElement, k: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true }));
const active = (el: Stage) => el.shadowRoot!.activeElement as HTMLElement | null;

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the role in the Resumes detail header', { timeout: 30_000 }, () => {
  it('sits beside the company on a labelled button; Enter saves through PATCH {role}', async () => {
    const live = document.createElement('div');
    live.id = 'sr-status';
    document.body.append(live);
    const { el, fake } = mount(app('Frontend Engineer', 'source'));
    await open(el);
    const btn = $<HTMLButtonElement>(el, '[data-testid="role-btn"]')!;
    expect($(el, '[data-testid="company-btn"]')).toBeTruthy();
    expect(btn.textContent?.trim()).toBe('Frontend Engineer');
    expect(btn.getAttribute('aria-label')).toBe('Role: Frontend Engineer. Edit');
    expect($(el, '[data-testid="role-ai"]')).toBeNull();
    btn.click();
    await until(() => expect($(el, '[data-testid="role-input"]')).toBeTruthy());
    const input = $<HTMLInputElement>(el, '[data-testid="role-input"]')!;
    await until(() => expect(active(el)).toBe(input));
    expect(input.value).toBe('Frontend Engineer');
    expect(input.getAttribute('aria-label')).toBe('Role');
    // The company stays a button while the role is edited.
    expect($(el, '[data-testid="company-input"]')).toBeNull();
    const tip = $(el, 'hud-info-tip[label="About the role"]');
    expect(tip?.getAttribute('text')).toMatch(/The role becomes the resume headline on the next build\./);
    type(input, 'Senior Frontend Engineer');
    key(input, 'Enter');
    await until(() => expect($(el, '[data-testid="role-btn"]')?.textContent?.trim()).toBe('Senior Frontend Engineer'), 5000);
    const call = fake.calls.find((c) => c.method === 'PATCH');
    expect(call?.body).toEqual({ role: 'Senior Frontend Engineer' });
    expect($(el, '[data-testid="role-input"]')).toBeNull();
    await until(() => expect($(el, '[data-testid="role-saved"]')).toBeTruthy());
    await until(() => expect(live.textContent).toBe('Role set to Senior Frontend Engineer'));
    await until(() => expect(active(el)).toBe($(el, '[data-testid="role-btn"]')));
  });

  it('is busy while saving', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { el } = mount(app('Frontend Engineer', 'source'), () => gate);
    await open(el);
    $<HTMLButtonElement>(el, '[data-testid="role-btn"]')!.click();
    await until(() => expect($(el, '[data-testid="role-input"]')).toBeTruthy());
    const input = $<HTMLInputElement>(el, '[data-testid="role-input"]')!;
    type(input, 'UI Engineer');
    key(input, 'Enter');
    await until(() => expect($(el, '[data-testid="role-form"]')?.getAttribute('aria-busy')).toBe('true'));
    expect($(el, '[data-testid="role-save"]')?.textContent).toMatch(/Saving/);
    release();
    await until(() => expect($(el, '[data-testid="role-btn"]')?.textContent?.trim()).toBe('UI Engineer'), 5000);
  });

  it('Esc cancels without saving and returns focus to the role button', async () => {
    const { el, fake } = mount(app('Frontend Engineer', 'source'));
    await open(el);
    $<HTMLButtonElement>(el, '[data-testid="role-btn"]')!.click();
    await until(() => expect($(el, '[data-testid="role-input"]')).toBeTruthy());
    const input = $<HTMLInputElement>(el, '[data-testid="role-input"]')!;
    type(input, 'Nope');
    key(input, 'Escape');
    await until(() => expect($(el, '[data-testid="role-input"]')).toBeNull());
    expect($(el, '[data-testid="role-btn"]')?.textContent?.trim()).toBe('Frontend Engineer');
    await until(() => expect(active(el)).toBe($(el, '[data-testid="role-btn"]')));
    expect(fake.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('marks a Claude read with AI; no role offers Add role', async () => {
    const g = mount(app('Frontend Engineer', 'claude', true));
    await open(g.el);
    expect($(g.el, '[data-testid="role-ai"]')?.textContent?.trim()).toBe('AI');
    document.body.innerHTML = '';
    const n = mount(app(null, 'none'));
    await open(n.el);
    const btn = $(n.el, '[data-testid="role-btn"]')!;
    expect(btn.textContent?.trim()).toBe('Add role');
    expect(btn.getAttribute('aria-label')).toBe('Add role');
    expect($(n.el, '[data-testid="role-ai"]')).toBeNull();
  });

  it('a value the HUD refuses stays open with an inline error', async () => {
    const { el, fake } = mount(app('Frontend Engineer', 'source'));
    await open(el);
    $<HTMLButtonElement>(el, '[data-testid="role-btn"]')!.click();
    await until(() => expect($(el, '[data-testid="role-input"]')).toBeTruthy());
    type($<HTMLInputElement>(el, '[data-testid="role-input"]')!, 'x'.repeat(ROLE_MAX + 1));
    $<HTMLButtonElement>(el, '[data-testid="role-save"]')!.click();
    await until(() => expect($(el, '[data-testid="role-error"]')?.textContent).toMatch(/80/));
    expect($(el, '[data-testid="role-error"]')?.getAttribute('role')).toBe('alert');
    expect($(el, '[data-testid="role-input"]')?.getAttribute('aria-invalid')).toBe('true');
    expect($(el, '[data-testid="role-input"]')?.getAttribute('aria-describedby')).toBe('role-error');
    expect(fake.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('a 400 from the server shows inline and keeps the text', async () => {
    const { el } = mount(app('Frontend Engineer', 'source'), () => ({ status: 400, body: { error: 'role: use at most 80 characters on one line' } }));
    await open(el);
    $<HTMLButtonElement>(el, '[data-testid="role-btn"]')!.click();
    await until(() => expect($(el, '[data-testid="role-input"]')).toBeTruthy());
    const input = $<HTMLInputElement>(el, '[data-testid="role-input"]')!;
    type(input, 'Platform Engineer');
    key(input, 'Enter');
    await until(() => expect($(el, '[data-testid="role-error"]')?.textContent).toMatch(/80 characters/), 5000);
    expect($<HTMLInputElement>(el, '[data-testid="role-input"]')?.value).toBe('Platform Engineer');
    expect($(el, '[data-testid="role-form"]')?.getAttribute('aria-busy')).toBe('false');
  });

  it('role and company each wrap in the header (no fixed width wider than a phone)', async () => {
    const { el } = mount(app('Frontend Engineer', 'source'));
    await open(el);
    const css = (el.constructor as unknown as { styles: { cssText: string } | Array<{ cssText: string }> }).styles;
    const text = (Array.isArray(css) ? css : [css]).map((s) => s.cssText).join('\n');
    expect(text).toMatch(/\.detail-head \.role-btn[^{]*\{[^}]*max-width: 100%/);
    expect(text).toMatch(/\.detail-head \.company-wrap[^{]*\{[^}]*max-width: 100%/);
    expect($(el, '.role-wrap [data-testid="role-btn"]')).toBeTruthy();
  });
});

describe('the headline origin in the build report', { timeout: 30_000 }, () => {
  it('reads "Headline: From the job title · Staff left out: not in your profile"', async () => {
    const { el } = mount(app('Staff Frontend Engineer', 'source', false, { headline_origin: 'jd_title', headline_removed: ['Staff'] }));
    await open(el);
    await until(() => expect($(el, '[data-testid="headline-origin"]')).toBeTruthy());
    expect($(el, '[data-testid="headline-origin"]')!.textContent?.replace(/\s+/g, ' ').trim()).toBe('Headline: From the job title · Staff left out: not in your profile');
  });

  it('reads "From your profile" and "Fixed in build options"; older builds show no line', async () => {
    const p = mount(app(null, 'none', false, { headline_origin: 'profile', headline_removed: [] }));
    await open(p.el);
    await until(() => expect($(p.el, '[data-testid="headline-origin"]')?.textContent).toMatch(/Headline: From your profile/));
    document.body.innerHTML = '';
    const f = mount(app('Frontend Engineer', 'source', false, { headline_origin: 'fixed', headline_removed: [] }));
    await open(f.el);
    await until(() => expect($(f.el, '[data-testid="headline-origin"]')?.textContent).toMatch(/Headline: Fixed in build options/));
    document.body.innerHTML = '';
    const o = mount(app('Frontend Engineer', 'source'));
    await open(o.el);
    expect($(o.el, '[data-testid="headline-origin"]')).toBeNull();
  });
});

// ------------------------------------------------------------------ summary-follows-title

describe('summaryOriginLine', () => {
  const r = (o: Partial<Report>) => o as Report;
  it('says how the summary was matched for every origin', () => {
    expect(summaryOriginLine(r({ summary_origin: 'role_swap' }))).toEqual({ text: 'Summary: matched to the job title', ai: false, refused: null });
    expect(summaryOriginLine(r({ summary_origin: 'claude', summary_fit: { key: 'abc', text: 'Frontend Engineer with five years.' } }))).toEqual({
      text: 'Summary: matched to the job title · polished by Claude',
      ai: true,
      refused: null,
    });
    expect(summaryOriginLine(r({ summary_origin: 'profile', summary_note: 'no opening role found' }))).toEqual({ text: 'Summary: as written · no opening role found', ai: false, refused: null });
    expect(summaryOriginLine(r({ summary_origin: 'profile', summary_note: 'your own text for this resume' }))?.text).toBe('Summary: as written · your own text for this resume');
    expect(summaryOriginLine(r({ summary_origin: 'profile', summary_note: 'headline not from the job' }))?.text).toBe('Summary: as written · headline not from the job');
    expect(summaryOriginLine(r({ summary_origin: 'profile', summary_note: 'opening has formatting' }))?.text).toBe('Summary: as written · opening has formatting');
    expect(summaryOriginLine(r({ summary_origin: 'profile', summary_note: null }))?.text).toBe('Summary: as written');
    expect(summaryOriginLine(r({ summary_origin: 'profile', summary_note: '  ' }))?.text).toBe('Summary: as written');
  });
  it('carries the reason a polish was refused (shown behind an info tip)', () => {
    expect(summaryOriginLine(r({ summary_origin: 'role_swap', summary_fit_refused: 'adds numbers: 12' }))).toEqual({
      text: 'Summary: matched to the job title',
      ai: false,
      refused: 'adds numbers: 12',
    });
    expect(summaryOriginLine(r({ summary_origin: 'role_swap', summary_fit_refused: ' ' }))?.refused).toBeNull();
  });
  it('says nothing for older builds and unknown origins', () => {
    expect(summaryOriginLine(r({}))).toBeNull();
    expect(summaryOriginLine(r({ summary_origin: null }))).toBeNull();
    expect(summaryOriginLine(r({ summary_origin: 'mystery' }))).toBeNull();
    expect(summaryOriginLine(undefined)).toBeNull();
  });
});

/** What a screen reader hears: the text with aria-hidden parts left out, spaces squeezed. */
function spoken(node: Node): string {
  const walk = (n: Node): string => {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent ?? '';
    if (n instanceof Element && n.getAttribute('aria-hidden') === 'true') return '';
    if (n instanceof Element && n.localName === 'hud-info-tip') return '';
    return [...n.childNodes].map(walk).join('');
  };
  return walk(node).replace(/\s+/g, ' ').trim();
}

describe('the summary match in the build report', { timeout: 30_000 }, () => {
  const line = (el: Stage) => $(el, '[data-testid="summary-origin"]');

  it('role_swap reads "Summary: matched to the job title", beside the headline line, no AI mark', async () => {
    const { el } = mount(app('Frontend Engineer', 'source', false, { headline_origin: 'jd_title', headline_removed: [], summary_origin: 'role_swap' }));
    await open(el);
    await until(() => expect(line(el)).toBeTruthy());
    expect(spoken(line(el)!)).toBe('Summary: matched to the job title');
    expect(line(el)!.textContent?.replace(/\s+/g, ' ').trim()).toBe('Summary: matched to the job title');
    expect($(el, '[data-testid="summary-ai"]')).toBeNull();
    expect($(el, '[data-testid="summary-refused"]')).toBeNull();
    // Right after the headline line.
    expect($(el, '[data-testid="headline-origin"]')!.nextElementSibling).toBe(line(el));
  });

  it('claude shows the AI mark; the screen reader hears the same text', async () => {
    const { el } = mount(
      app('Frontend Engineer', 'source', false, { headline_origin: 'jd_title', summary_origin: 'claude', summary_fit: { key: 'k1', text: 'Frontend Engineer with five years at Globex.' } }),
    );
    await open(el);
    await until(() => expect(line(el)).toBeTruthy());
    expect(spoken(line(el)!)).toBe('Summary: matched to the job title · polished by Claude');
    const mark = $(el, '[data-testid="summary-ai"]')!;
    expect(mark.textContent?.trim()).toBe('AI');
    expect(mark.getAttribute('aria-hidden')).toBe('true');
    expect(mark.getAttribute('title')).toMatch(/Claude/);
    // A separate badge styled like the role button's AI mark, not a word glued to "Claude".
    expect(mark.classList.contains('field-mark')).toBe(true);
    const css = (el.constructor as unknown as { styles: { cssText: string } | Array<{ cssText: string }> }).styles;
    const text = (Array.isArray(css) ? css : [css]).map((s) => s.cssText).join('\n');
    expect(text).toMatch(/\.summary-origin \.field-mark[^{]*\{[^}]*border: 1px solid/);
  });

  it('profile reads "Summary: as written · <note>"', async () => {
    const { el } = mount(app(null, 'none', false, { headline_origin: 'profile', summary_origin: 'profile', summary_note: 'headline not from the job' }));
    await open(el);
    await until(() => expect(line(el)).toBeTruthy());
    expect(spoken(line(el)!)).toBe('Summary: as written · headline not from the job');
    expect($(el, '[data-testid="summary-ai"]')).toBeNull();
  });

  it('a refused polish adds "· Claude\'s polish refused" with the reason behind hud-info-tip', async () => {
    const { el } = mount(app('Frontend Engineer', 'source', false, { headline_origin: 'jd_title', summary_origin: 'role_swap', summary_fit_refused: 'adds numbers: 12' }));
    await open(el);
    await until(() => expect(line(el)).toBeTruthy());
    expect(spoken(line(el)!)).toBe("Summary: matched to the job title · Claude's polish refused");
    expect(line(el)!.textContent).not.toMatch(/adds numbers/);
    const tip = line(el)!.querySelector('hud-info-tip')!;
    expect(tip).toBeTruthy();
    expect(tip.getAttribute('label')).toMatch(/polish/i);
    expect(tip.getAttribute('text')).toMatch(/^Adds numbers: 12\./);
    expect($(el, '[data-testid="summary-ai"]')).toBeNull();
  });

  it('the refused tip starts with the reason and stays on the label\'s line', async () => {
    const { el } = mount(
      app('Frontend Engineer', 'source', false, { headline_origin: 'jd_title', summary_origin: 'role_swap', summary_fit_refused: 'adds a rank not in your profile (Staff, Principal)' }),
    );
    await open(el);
    await until(() => expect(line(el)).toBeTruthy());
    const tip = line(el)!.querySelector('hud-info-tip')!;
    expect(tip.getAttribute('label')).toBe("Why Claude's polish was refused");
    // The tip does not repeat the visible words; it opens with the reason.
    expect(tip.getAttribute('text')).toBe('Adds a rank not in your profile (Staff, Principal). Your summary was kept, with its opening matched to the job title.');
    // Label and tip share one no-wrap group, so the icon never wraps onto its own line.
    const group = line(el)!.querySelector('.refused')!;
    expect(group).toBeTruthy();
    expect(group.contains($(el, '[data-testid="summary-refused"]'))).toBe(true);
    expect(group.contains(tip)).toBe(true);
    const css = (el.constructor as unknown as { styles: { cssText: string } | Array<{ cssText: string }> }).styles;
    const text = (Array.isArray(css) ? css : [css]).map((s) => s.cssText).join('\n');
    expect(text).toMatch(/\.summary-origin \.refused[^{]*\{[^}]*white-space: nowrap/);
  });

  it('older builds show no summary line', async () => {
    const { el } = mount(app('Frontend Engineer', 'source', false, { headline_origin: 'jd_title' }));
    await open(el);
    await until(() => expect($(el, '[data-testid="headline-origin"]')).toBeTruthy());
    expect(line(el)).toBeNull();
  });

  it('wraps on a narrow screen (no fixed width, long words break)', async () => {
    const { el } = mount(app('Frontend Engineer', 'source', false, { summary_origin: 'role_swap' }));
    await open(el);
    const css = (el.constructor as unknown as { styles: { cssText: string } | Array<{ cssText: string }> }).styles;
    const text = (Array.isArray(css) ? css : [css]).map((s) => s.cssText).join('\n');
    expect(text).toMatch(/\.summary-origin[^{]*\{[^}]*overflow-wrap: anywhere/);
    expect(text).toMatch(/\.summary-origin[^{]*\{[^}]*max-width: 100%/);
  });
});
