// mission-rename: the inline rename editor's logic (rename-model.ts), the download name that
// follows a renamed mission, and the Resumes detail header wired to PATCH /api/applications/{id}.
// Fictional data only.
import { afterEach, describe, expect, it } from 'vitest';
import '../src/components/hud-chip';
import '../src/stages/resumes/hud-stage-resumes';
import type { Application } from '../src/api';
import { NAME_MAX, checkName, downloadName, renameStep, slugify, type RenameState } from '../src/stages/resumes/rename-model';
import { fakeFetch, until } from './fake-fetch';

const JOB = 'Demo Labs Analyst';
const idle: RenameState = { phase: 'idle' };

describe('checkName', () => {
  it('trims and accepts a good name', () => {
    expect(checkName('  Globex Data Analyst ', JOB, [])).toEqual({ ok: true, name: 'Globex Data Analyst' });
    expect(checkName('x'.repeat(NAME_MAX), JOB, []).ok).toBe(true);
  });
  it('says when nothing changed', () => {
    expect(checkName(` ${JOB} `, JOB, [])).toEqual({ ok: 'same' });
  });
  it('refuses empty, too long, punctuation-only, control characters and a duplicate', () => {
    for (const bad of ['', '   ', 'x'.repeat(NAME_MAX + 1), '!!! --', 'a\u0007b', 'a\nb']) {
      const r = checkName(bad, JOB, []);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
    }
    const dup = checkName('other co engineer', JOB, ['Other Co Engineer']);
    expect(dup.ok).toBe(false);
    expect(dup.ok === false && dup.error).toMatch(/already/i);
  });
});

describe('renameStep', () => {
  const editing = renameStep(idle, { type: 'start', current: JOB });

  it('starts with the current name', () => {
    expect(editing).toEqual({ phase: 'editing', text: JOB, error: null, failed: false });
  });
  it('Esc cancels: back to idle, nothing to save', () => {
    const typed = renameStep(editing, { type: 'input', text: 'Globex' });
    expect(renameStep(typed, { type: 'cancel' })).toEqual(idle);
  });
  it('submit (Enter, Save or blur) of a changed name saves', () => {
    const typed = renameStep(editing, { type: 'input', text: ' Globex Data Analyst ' });
    expect(renameStep(typed, { type: 'submit', current: JOB, others: [] })).toEqual({ phase: 'saving', text: 'Globex Data Analyst' });
  });
  it('submit of the same name just closes', () => {
    expect(renameStep(editing, { type: 'submit', current: JOB, others: [] })).toEqual(idle);
  });
  it('an invalid name stays open with the error and the text', () => {
    const typed = renameStep(editing, { type: 'input', text: '   ' });
    const s = renameStep(typed, { type: 'submit', current: JOB, others: [] });
    expect(s.phase).toBe('editing');
    expect(s.phase === 'editing' && s.text).toBe('   ');
    expect(s.phase === 'editing' && s.error).toMatch(/1 to 120/);
    expect(s.phase === 'editing' && s.failed).toBe(false);
    // Typing clears the error.
    const s2 = renameStep(s, { type: 'input', text: 'G' });
    expect(s2.phase === 'editing' && s2.error).toBeNull();
  });
  it('a failed save keeps the typed text, shows the error and offers Retry', () => {
    const saving: RenameState = { phase: 'saving', text: 'Globex Data Analyst' };
    const s = renameStep(saving, { type: 'failed', message: 'Server unavailable' });
    expect(s).toEqual({ phase: 'editing', text: 'Globex Data Analyst', error: 'Server unavailable', failed: true });
    // Retry is a submit of the same text.
    expect(renameStep(s, { type: 'submit', current: JOB, others: [] })).toEqual(saving);
  });
  it('while saving, another submit, a blur or an input does nothing; saved closes', () => {
    const saving: RenameState = { phase: 'saving', text: 'Globex' };
    expect(renameStep(saving, { type: 'submit', current: JOB, others: [] })).toBe(saving);
    expect(renameStep(saving, { type: 'input', text: 'x' })).toBe(saving);
    expect(renameStep(saving, { type: 'cancel' })).toBe(saving);
    expect(renameStep(saving, { type: 'saved' })).toEqual(idle);
  });
  it('a blur after Esc does not save (idle ignores a submit)', () => {
    expect(renameStep(idle, { type: 'submit', current: JOB, others: [] })).toBe(idle);
  });
});

describe('downloadName', () => {
  it('matches the server: slugify like Rust, the first name kept, the stored file unchanged otherwise', () => {
    expect(slugify('Globex: Data Analyst (C++)')).toBe('Globex-Data-Analyst-Cplusplus');
    const a = { job: 'Globex: Data Analyst (C++)', slug: 'Demo-Labs-Analyst', pdf: '/x/output/Jordan-Demo-Labs-Analyst-Resume.pdf' };
    expect(downloadName(a)).toBe('Jordan-Globex-Data-Analyst-Cplusplus-Resume.pdf');
    expect(downloadName({ ...a, job: 'Demo Labs Analyst' })).toBe('Jordan-Demo-Labs-Analyst-Resume.pdf');
    expect(downloadName({ ...a, pdf: '/x/output/other.pdf' })).toBe('other.pdf');
  });
});

// ------------------------------------------------------------------ the detail header

type Stage = HTMLElement & { updateComplete: Promise<boolean> };

function app(job = JOB): Application {
  return {
    id: 'demo-labs-analyst',
    job,
    slug: 'Demo-Labs-Analyst',
    status: 'generated',
    notes: '',
    created_ms: Date.now(),
    updated_ms: Date.now(),
    builds: 1,
    downloads: 0,
    last_download_ms: null,
    jd_file: '',
    pdf: 'output/Jordan-Demo-Labs-Analyst-Resume.pdf',
    tex: '',
    report: { match_pct: 72, claim_pct: 90, verified_pct: 90, total_terms: 1, pages: 1, headline: 'Analyst', matched: [], cut: [], gaps: [], document: [] } as unknown as Application['report'],
    events: [],
  };
}

function mount(patch: (body: unknown) => unknown) {
  let current = app();
  const fake = fakeFetch({
    'GET /api/applications': () => [current],
    'GET /api/stats': () => ({ total: 1, by_status: { generated: 1 }, avg_match: 72, downloads: 0, top_gaps: [] }),
    'GET /api/applications/build-state': () => ({ items: {}, stale: 0 }),
    'GET /api/runs': () => [],
    'GET /api/account': () => ({ name: 'Sam Example', email: '', tour_done: true }),
    'GET /api/apply/missions': () => ({ missions: [] }),
    'GET /api/apply/current': () => ({ session: null }),
    'PATCH /api/applications/demo-labs-analyst': async (body) => {
      const out = await patch(body);
      if (out && typeof out === 'object' && 'status' in out) return out;
      current = app((body as { job: string }).job.trim());
      return current;
    },
  });
  const el = document.createElement('hud-stage-resumes') as Stage;
  document.body.append(el);
  return { el, fake };
}

const $ = <T extends Element = HTMLElement>(el: Stage, sel: string) => el.shadowRoot!.querySelector<T>(sel);

async function open(el: Stage) {
  await until(() => expect($(el, '[data-app-id="demo-labs-analyst"] [data-testid="open-btn"]')).toBeTruthy(), 10_000);
  $<HTMLButtonElement>(el, '[data-app-id="demo-labs-analyst"] [data-testid="open-btn"]')!.click();
  await until(() => expect($(el, '[data-testid="rename-btn"]')).toBeTruthy(), 10_000);
}

const type = (input: HTMLInputElement, text: string) => {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
};
const key = (input: HTMLElement, k: string) => input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true }));

afterEach(() => {
  document.body.innerHTML = '';
});

describe('rename in the Resumes detail header', { timeout: 30_000 }, () => {
  it('has a labelled pencil button that opens an input with the name; Enter saves and the header follows', async () => {
    const { el, fake } = mount(() => undefined);
    await open(el);
    const btn = $<HTMLButtonElement>(el, '[data-testid="rename-btn"]')!;
    expect(btn.getAttribute('aria-label')).toBe('Rename mission');
    btn.click();
    await until(() => expect($(el, '[data-testid="rename-input"]')).toBeTruthy());
    const input = $<HTMLInputElement>(el, '[data-testid="rename-input"]')!;
    expect(input.value).toBe(JOB);
    type(input, 'Globex Data Analyst');
    key(input, 'Enter');
    await until(() => expect($(el, '[data-testid="detail-title"]')?.textContent?.trim()).toBe('Globex Data Analyst'), 5000);
    const call = fake.calls.find((c) => c.method === 'PATCH');
    expect(call?.body).toEqual({ job: 'Globex Data Analyst', expect_job: JOB });
    expect($(el, '[data-testid="rename-input"]')).toBeNull();
  });

  it('clicking the title opens the editor too; Esc cancels without saving', async () => {
    const { el, fake } = mount(() => undefined);
    await open(el);
    $<HTMLElement>(el, '[data-testid="detail-title"]')!.click();
    await until(() => expect($(el, '[data-testid="rename-input"]')).toBeTruthy());
    const input = $<HTMLInputElement>(el, '[data-testid="rename-input"]')!;
    type(input, 'Nope');
    key(input, 'Escape');
    await until(() => expect($(el, '[data-testid="rename-input"]')).toBeNull());
    input.dispatchEvent(new FocusEvent('blur'));
    await new Promise((r) => setTimeout(r, 20));
    expect($(el, '[data-testid="detail-title"]')?.textContent?.trim()).toBe(JOB);
    expect(fake.calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('a failed save keeps the text with an inline error and a Retry that saves', async () => {
    let fail = true;
    const { el, fake } = mount(() => (fail ? { status: 500, body: { error: 'Server unavailable' } } : undefined));
    await open(el);
    $<HTMLButtonElement>(el, '[data-testid="rename-btn"]')!.click();
    await until(() => expect($(el, '[data-testid="rename-input"]')).toBeTruthy());
    type($<HTMLInputElement>(el, '[data-testid="rename-input"]')!, 'Globex Data Analyst');
    $<HTMLButtonElement>(el, '[data-testid="rename-save"]')!.click();
    await until(() => expect($(el, '[data-testid="rename-error"]')?.textContent).toMatch(/Server unavailable/), 5000);
    expect($<HTMLInputElement>(el, '[data-testid="rename-input"]')!.value).toBe('Globex Data Analyst');
    expect($(el, '[data-testid="rename-error"]')?.getAttribute('role')).toBe('alert');
    fail = false;
    $<HTMLButtonElement>(el, '[data-testid="rename-retry"]')!.click();
    await until(() => expect($(el, '[data-testid="detail-title"]')?.textContent?.trim()).toBe('Globex Data Analyst'), 5000);
    expect(fake.calls.filter((c) => c.method === 'PATCH')).toHaveLength(2);
  });
});
