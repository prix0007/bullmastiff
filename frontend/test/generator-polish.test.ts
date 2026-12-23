// Review fix (final:UI): the Polish opt-in is off whenever the generator panel opens, and Regenerate
// never sends `polish: true` unless the user ticked a Polish box they can see next to it.
// Spec: openspec/changes/v2-p6-hardening/specs/hud/spec.md, "Scenario: Polish is opt-in".
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Application, GeneratedDoc } from '../src/api';
import '../src/stages/resumes/hud-generator';
import { deep, fakeFetch, until } from './fake-fetch';

const app = (id: string): Application => ({ id, job: `Job ${id}`, slug: id, status: 'draft', notes: '', created_ms: 0 }) as unknown as Application;

const doc = (appId: string): GeneratedDoc => ({
  id: `doc-${appId}`,
  kind: 'cover_letter',
  label: 'Cover letter',
  app_id: appId,
  job: `Job ${appId}`,
  company: null,
  role: null,
  questions: [],
  status: 'draft',
  watermarked: true,
  body: 'Dear team,',
  word_count: 2,
  covered: [],
  missing: [],
  notes: [],
  items: [],
  guard: { ok: true, polish_requested: false, polish_applied: false },
  polished: false,
  version: 3,
  created_ms: 1,
  updated_ms: 1,
  approved_ms: null,
  edited: false,
  pdf_url: `/pdf/doc/doc-${appId}`,
});

type Gen = HTMLElement & { show: (a: Application, k: 'cover_letter') => void; updateComplete: Promise<boolean> };

async function panel(): Promise<Gen> {
  const el = document.createElement('hud-generator') as Gen;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const box = (el: Element) => deep<HTMLInputElement>(el.shadowRoot!, '[data-testid="gen-polish"]');

function tick(el: Element): void {
  const b = box(el)!;
  b.checked = true;
  b.dispatchEvent(new Event('sl-change')); // an sl-switch since polish G3
}

function untick(el: Element): void {
  const b = box(el)!;
  b.checked = false;
  b.dispatchEvent(new Event('sl-change')); // an sl-switch since polish G3
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('generator: the Polish opt-in', () => {
  function routes() {
    return fakeFetch({
      'GET /api/documents': () => ({ documents: [] }),
      'POST /api/documents/doc-b/regenerate': () => ({ status: 202, body: { job_id: 'gen-9', state: 'running', step: 'Selecting evidence' } }),
    });
  }

  it('is off again when the panel opens for another application with an existing draft, and Regenerate does not send it', async () => {
    const f = routes();
    f.set('GET /api/documents', () => ({ documents: [] }));
    const el = await panel();
    el.show(app('a'), 'cover_letter');
    await until(() => expect(box(el)).not.toBeNull());
    tick(el);
    await el.updateComplete;
    expect(box(el)!.checked).toBe(true);

    f.set('GET /api/documents', () => ({ documents: [doc('b')] }));
    el.show(app('b'), 'cover_letter');
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="gen-doc"]')).not.toBeNull());
    // The choice is explicit in the doc phase: the box is visible next to Regenerate, and off.
    expect(box(el)).not.toBeNull();
    expect(box(el)!.checked).toBe(false);

    deep(el.shadowRoot!, '[data-testid="gen-regenerate"]')!.click();
    await until(() => expect(f.calls.some((c) => c.path === '/api/documents/doc-b/regenerate')).toBe(true));
    const call = f.calls.find((c) => c.path === '/api/documents/doc-b/regenerate')!;
    expect(call.body).toMatchObject({ polish: false });
  });

  it('is off when the same panel is closed and reopened', async () => {
    const f = routes();
    f.set('GET /api/documents', () => ({ documents: [] }));
    const el = await panel();
    el.show(app('a'), 'cover_letter');
    await until(() => expect(box(el)).not.toBeNull());
    tick(el);
    await el.updateComplete;
    el.show(app('a'), 'cover_letter');
    await el.updateComplete;
    await until(() => expect(box(el)).not.toBeNull());
    expect(box(el)!.checked).toBe(false);
  });

  it('Regenerate sends polish only when the user ticks the box shown next to it', async () => {
    const f = routes();
    f.set('GET /api/documents', () => ({ documents: [doc('b')] }));
    const el = await panel();
    el.show(app('b'), 'cover_letter');
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="gen-doc"]')).not.toBeNull());
    tick(el);
    await el.updateComplete;
    deep(el.shadowRoot!, '[data-testid="gen-regenerate"]')!.click();
    await until(() => expect(f.calls.some((c) => c.path === '/api/documents/doc-b/regenerate')).toBe(true));
    expect(f.calls.find((c) => c.path === '/api/documents/doc-b/regenerate')!.body).toMatchObject({ polish: true });
  });

  it('Retry after a failed Generate reads the box as it is now: unticked means polish false', async () => {
    let n = 0;
    const f = fakeFetch({
      'GET /api/documents': () => ({ documents: [] }),
      'POST /api/generate/cover-letter': () => (++n === 1 ? { status: 500, body: { error: 'boom' } } : { status: 202, body: { job_id: 'gen-1', state: 'running', step: 'Selecting evidence' } }),
    });
    const el = await panel();
    el.show(app('a'), 'cover_letter');
    await until(() => expect(box(el)).not.toBeNull());
    tick(el);
    await el.updateComplete;
    deep(el.shadowRoot!, '[data-testid="gen-start"]')!.click();
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="gen-error"]')).not.toBeNull());
    const gen = () => f.calls.filter((c) => c.path === '/api/generate/cover-letter');
    expect(gen()[0]!.body).toMatchObject({ polish: true });
    // The box is still visible next to the error: the user opts out, then retries.
    untick(el);
    await el.updateComplete;
    deep(el.shadowRoot!, '[data-testid="gen-error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(gen().length).toBe(2));
    expect(gen()[1]!.body).toMatchObject({ app_id: 'a', polish: false });
  });

  it('Retry after a failed Regenerate reads the box as it is now: unticked means polish false', async () => {
    let n = 0;
    const f = fakeFetch({
      'GET /api/documents': () => ({ documents: [doc('b')] }),
      'POST /api/documents/doc-b/regenerate': () => (++n === 1 ? { status: 500, body: { error: 'boom' } } : { status: 202, body: { job_id: 'gen-9', state: 'running', step: 'Selecting evidence' } }),
    });
    const el = await panel();
    el.show(app('b'), 'cover_letter');
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="gen-doc"]')).not.toBeNull());
    tick(el);
    await el.updateComplete;
    deep(el.shadowRoot!, '[data-testid="gen-regenerate"]')!.click();
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="gen-error"]')).not.toBeNull());
    const regen = () => f.calls.filter((c) => c.path === '/api/documents/doc-b/regenerate');
    expect(regen()[0]!.body).toMatchObject({ polish: true });
    expect(box(el)).not.toBeNull();
    untick(el);
    await el.updateComplete;
    deep(el.shadowRoot!, '[data-testid="gen-error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(regen().length).toBe(2));
    expect(regen()[1]!.body).toMatchObject({ polish: false });
  });
});
