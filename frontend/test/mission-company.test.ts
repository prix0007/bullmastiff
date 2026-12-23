// gmail-match-company: the mission's company in the Resumes detail header (company-model.ts and the
// inline editor wired to PATCH /api/applications/{id} {company}). Fictional data only.
import { afterEach, describe, expect, it } from 'vitest';
import '../src/components/hud-chip';
import '../src/stages/resumes/hud-stage-resumes';
import type { Application } from '../src/api';
import { COMPANY_MAX, checkCompany, companyLabel } from '../src/stages/resumes/company-model';
import { fakeFetch, until } from './fake-fetch';

describe('checkCompany', () => {
  it('trims and squeezes spaces; empty clears', () => {
    expect(checkCompany('  Northwind   Traders ', 'Northwind')).toEqual({ ok: true, company: 'Northwind Traders' });
    expect(checkCompany('   ', 'Northwind')).toEqual({ ok: true, company: null });
    expect(checkCompany('x'.repeat(COMPANY_MAX), null).ok).toBe(true);
  });
  it('says when nothing changed', () => {
    expect(checkCompany(' Northwind ', 'Northwind')).toEqual({ ok: 'same' });
    expect(checkCompany('', null)).toEqual({ ok: 'same' });
  });
  it('refuses too long and more than one line', () => {
    for (const bad of ['x'.repeat(COMPANY_MAX + 1), 'Northwind\nTraders', 'a\u0007b']) {
      const r = checkCompany(bad, null);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
  });
});

describe('companyLabel', () => {
  it('names the company, marks a guess, and offers Add when there is none', () => {
    expect(companyLabel({ company: 'Northwind', company_by: 'text' })).toEqual({ text: 'Northwind', guess: false, empty: false });
    expect(companyLabel({ company: 'Litware', company_by: 'guess' })).toEqual({ text: 'Litware', guess: true, empty: false });
    expect(companyLabel({ company: null, company_by: 'none' })).toEqual({ text: 'Add company', guess: false, empty: true });
    expect(companyLabel({})).toEqual({ text: 'Add company', guess: false, empty: true });
  });
});

// ------------------------------------------------------------------ the detail header

type Stage = HTMLElement & { updateComplete: Promise<boolean> };

function app(company: string | null, by: string | null): Application {
  return {
    id: 'northwind-sse',
    job: 'Northwind: Senior Software Engineer',
    slug: 'Northwind-Senior-Software-Engineer',
    status: 'generated',
    notes: '',
    created_ms: Date.now(),
    updated_ms: Date.now(),
    builds: 1,
    downloads: 0,
    last_download_ms: null,
    jd_file: '',
    pdf: 'output/Jordan-Northwind-Senior-Software-Engineer-Resume.pdf',
    tex: '',
    report: { match_pct: 72, claim_pct: 90, verified_pct: 90, total_terms: 1, pages: 1, headline: 'Engineer', matched: [], cut: [], gaps: [], document: [] } as unknown as Application['report'],
    events: [],
    company,
    company_by: by,
    company_ai: false,
  };
}

function mount(first: Application, patch: (body: unknown) => unknown = () => undefined) {
  let current = first;
  const fake = fakeFetch({
    'GET /api/applications': () => [current],
    'GET /api/stats': () => ({ total: 1, by_status: { generated: 1 }, avg_match: 72, downloads: 0, top_gaps: [] }),
    'GET /api/applications/build-state': () => ({ items: {}, stale: 0 }),
    'GET /api/runs': () => [],
    'GET /api/account': () => ({ name: 'Sam Example', email: '', tour_done: true }),
    'GET /api/apply/missions': () => ({ missions: [] }),
    'GET /api/apply/current': () => ({ session: null }),
    'PATCH /api/applications/northwind-sse': async (body) => {
      const out = await patch(body);
      if (out && typeof out === 'object' && 'status' in out) return out;
      const c = (body as { company: string }).company.trim();
      current = { ...current, company: c || null, company_by: 'user' };
      return current;
    },
  });
  const el = document.createElement('hud-stage-resumes') as Stage;
  document.body.append(el);
  return { el, fake };
}

const $ = <T extends Element = HTMLElement>(el: Stage, sel: string) => el.shadowRoot!.querySelector<T>(sel);

async function open(el: Stage) {
  await until(() => expect($(el, '[data-app-id="northwind-sse"] [data-testid="open-btn"]')).toBeTruthy(), 10_000);
  $<HTMLButtonElement>(el, '[data-app-id="northwind-sse"] [data-testid="open-btn"]')!.click();
  await until(() => expect($(el, '[data-testid="company-btn"]')).toBeTruthy(), 10_000);
}

const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
};
const key = (input: HTMLElement, k: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true }));

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the company in the Resumes detail header', { timeout: 30_000 }, () => {
  it('shows the company on a labelled button; Enter saves an edit through PATCH {company}', async () => {
    const { el, fake } = mount(app('Northwind', 'text'));
    await open(el);
    const btn = $<HTMLButtonElement>(el, '[data-testid="company-btn"]')!;
    expect(btn.textContent?.trim()).toBe('Northwind');
    expect(btn.getAttribute('aria-label')).toBe('Company: Northwind. Edit');
    btn.click();
    await until(() => expect($(el, '[data-testid="company-input"]')).toBeTruthy());
    const input = $<HTMLInputElement>(el, '[data-testid="company-input"]')!;
    expect(input.value).toBe('Northwind');
    expect(input.getAttribute('aria-label')).toBe('Company');
    expect($(el, 'hud-info-tip[label="About the company"]')).toBeTruthy();
    type(input, 'Northwind Traders');
    key(input, 'Enter');
    await until(() => expect($(el, '[data-testid="company-btn"]')?.textContent?.trim()).toBe('Northwind Traders'), 5000);
    const call = fake.calls.find((c) => c.method === 'PATCH');
    expect(call?.body).toEqual({ company: 'Northwind Traders' });
    expect($(el, '[data-testid="company-input"]')).toBeNull();
  });

  it('Esc cancels without saving', async () => {
    const { el, fake } = mount(app('Northwind', 'text'));
    await open(el);
    $<HTMLButtonElement>(el, '[data-testid="company-btn"]')!.click();
    await until(() => expect($(el, '[data-testid="company-input"]')).toBeTruthy());
    const input = $<HTMLInputElement>(el, '[data-testid="company-input"]')!;
    type(input, 'Nope');
    key(input, 'Escape');
    await until(() => expect($(el, '[data-testid="company-input"]')).toBeNull());
    expect($(el, '[data-testid="company-btn"]')?.textContent?.trim()).toBe('Northwind');
    expect(fake.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('a guess is marked; no company offers Add company', async () => {
    const g = mount(app('Litware', 'guess'));
    await open(g.el);
    expect($(g.el, '[data-testid="company-guess"]')).toBeTruthy();
    document.body.innerHTML = '';
    const n = mount(app(null, 'none'));
    await open(n.el);
    expect($(n.el, '[data-testid="company-btn"]')?.textContent?.trim()).toBe('Add company');
    expect($(n.el, '[data-testid="company-guess"]')).toBeNull();
  });

  it('a refused value stays open with an inline error', async () => {
    const { el, fake } = mount(app('Northwind', 'text'));
    await open(el);
    $<HTMLButtonElement>(el, '[data-testid="company-btn"]')!.click();
    await until(() => expect($(el, '[data-testid="company-input"]')).toBeTruthy());
    type($<HTMLInputElement>(el, '[data-testid="company-input"]')!, 'x'.repeat(COMPANY_MAX + 1));
    $<HTMLButtonElement>(el, '[data-testid="company-save"]')!.click();
    await until(() => expect($(el, '[data-testid="company-error"]')?.textContent).toMatch(/80/));
    expect($(el, '[data-testid="company-error"]')?.getAttribute('role')).toBe('alert');
    expect(fake.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });
});
