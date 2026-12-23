import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Application, AppStatus } from '../src/api';
import { toasts } from '../src/lib/toast';
import '../src/stages/pipeline/hud-stage-pipeline';
import { deep, deepAll, deepText, fakeFetch, until } from './fake-fetch';
import { ensureSrStatus, srStatus } from './helpers';

const app = (id: string, status: AppStatus, job: string): Application =>
  ({ id, job, slug: id, status, notes: '', created_ms: 1, updated_ms: Date.now(), builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: '', tex: '', report: { match_pct: 82, source: null }, events: [] }) as unknown as Application;

type Stage = HTMLElement & { updateComplete: Promise<boolean> };

async function mountStage(): Promise<Stage> {
  const el = document.createElement('hud-stage-pipeline') as Stage;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const column = (el: Element, id: string) => deep(el.shadowRoot!, `[data-testid="col-${id}"]`)!;
const cardIn = (el: Element, col: string, appId: string) => deep(column(el, col), `[data-app-id="${appId}"]`);
const key = (target: HTMLElement, k: string) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, composed: true, cancelable: true }));

describe('hud-stage-pipeline (p4 T4b)', () => {
  let apps: Application[];
  beforeEach(() => {
    ensureSrStatus();
    apps = [app('novalabs', 'applied', 'Nova Labs Analytics Engineer'), app('wayne', 'generated', 'Wayne Frontend Developer')];
  });
  afterEach(() => {
    document.body.querySelectorAll('hud-stage-pipeline').forEach((e) => e.remove());
    toasts.clear();
  });

  it('renders five columns on the board, Rejected last as a real column, each with an icon and a count; an empty column says what moves a card there', async () => {
    fakeFetch({ 'GET /api/applications': () => apps });
    const el = await mountStage();
    await until(() => expect(cardIn(el, 'applied', 'novalabs')).not.toBeNull());
    const cols = deepAll(el.shadowRoot!, '.board > .col').map((c) => c.getAttribute('data-testid'));
    expect(cols).toEqual(['col-generated', 'col-applied', 'col-interview', 'col-offer', 'col-rejected']);
    expect(deep(column(el, 'applied'), '[data-testid="col-count"]')!.textContent!.trim()).toBe('1');
    expect(deep(column(el, 'interview'), '[data-testid="col-empty"]')!.textContent).toMatch(/move/i);
    const rejected = column(el, 'rejected');
    expect(rejected.tagName).toBe('SECTION');
    expect(deep(el.shadowRoot!, 'details')).toBeNull();
    expect(deep(rejected, 'h2 sl-icon')!.getAttribute('name')).toBe('x-circle');
    for (const c of ['generated', 'applied', 'interview', 'offer']) expect(deep(column(el, c), 'h2 sl-icon'), c).not.toBeNull();
  });

  it('keyboard: a card in Offer moves to Rejected with Space, ArrowRight, Enter', async () => {
    apps = [app('hooli', 'offer', 'Hooli Frontend Engineer')];
    const f = fakeFetch({
      'GET /api/applications': () => apps,
      'PATCH /api/applications/hooli': (b) => ({ ...apps[0], status: (b as { status: AppStatus }).status }),
    });
    const el = await mountStage();
    await until(() => expect(cardIn(el, 'offer', 'hooli')).not.toBeNull());
    const card = cardIn(el, 'offer', 'hooli')!;
    card.focus();
    key(card, ' ');
    key(card, 'ArrowRight');
    await el.updateComplete;
    expect(column(el, 'rejected').classList.contains('target')).toBe(true);
    key(card, 'Enter');
    await until(() => expect(cardIn(el, 'rejected', 'hooli')).not.toBeNull());
    await until(() => expect(f.calls.some((c) => c.method === 'PATCH' && (c.body as { status: string }).status === 'rejected')).toBe(true));
    await until(() => expect(srStatus()).toBe('Moved Hooli Frontend Engineer to Rejected'));
  });

  it('a card has a header (company, role, full name as its name), a meta row of chips and a footer with Move to… and Open', async () => {
    apps = [
      {
        ...app('globex', 'applied', 'Globex Corporation International Principal Engineer, Growth Experimentation'),
        updated_ms: Date.now() - 3 * 86_400_000,
        report: { match_pct: 88, source: { url: 'https://x', title: '', company: 'Globex Corporation International', quality: 1, strategy: 'jsonld', checks: [] } },
      } as unknown as Application,
      app('solo', 'generated', 'Staff Software Engineer (Web Platform)'),
    ];
    fakeFetch({ 'GET /api/applications': () => apps });
    const el = await mountStage();
    await until(() => expect(cardIn(el, 'applied', 'globex')).not.toBeNull());
    const card = cardIn(el, 'applied', 'globex')!;
    const head = deep(card, '.head')!;
    expect(deep(head, '.company')!.textContent!.trim()).toBe('Globex Corporation International');
    expect(deep(head, '.role')!.textContent!.trim()).toBe('Principal Engineer, Growth Experimentation');
    expect(head.getAttribute('title')).toBe('Globex Corporation International Principal Engineer, Growth Experimentation');
    // The card's accessible name is the full job name.
    expect(card.getAttribute('aria-label')).toBe('Globex Corporation International Principal Engineer, Growth Experimentation');
    expect(deep(card, '[data-testid="card-ats"]')!.textContent!.trim()).toBe('ATS 88%');
    expect(deep(card, '[data-testid="card-age"]')!.textContent!.trim()).toBe('3d ago');
    expect(deep(card, '[data-testid="card-age"]')!.getAttribute('title')).toMatch(/^Last change: /);
    const acts = deep(card, '.acts')!;
    expect(deep(acts, '[data-testid="move-to"] button')!.getAttribute('aria-label')).toBe('Move Globex Corporation International Principal Engineer, Growth Experimentation to…');
    const open = deep(acts, '[data-testid="card-open"]')!;
    expect(open.getAttribute('aria-label')).toBe('Open Globex Corporation International Principal Engineer, Growth Experimentation in Resumes');
    expect(open.classList.contains('icon-only')).toBe(true);
    // No company: the job name is the header, in bold, with no company line.
    const solo = cardIn(el, 'generated', 'solo')!;
    expect(deep(solo, '.company')).toBeNull();
    expect(deep(solo, '.role.solo')!.textContent!.trim()).toBe('Staff Software Engineer (Web Platform)');
  });

  it('no-hidden-text pipeline-3/4: the company and the job name are hud-clamps (focus tooltip, Show more), and the card name holds the company', async () => {
    const job = 'Principal Frontend Engineer, Design Systems, Accessibility and Web Performance for the Payments and Checkout Platform EU';
    const company = 'Northwind Quantum Logistics & Applied Robotics Research Laboratories International';
    apps = [{ ...app('nw', 'applied', job), report: { match_pct: 70, source: { url: 'https://x', title: '', company, quality: 1, strategy: 'jsonld', checks: [] } } } as unknown as Application];
    fakeFetch({ 'GET /api/applications': () => apps });
    const el = await mountStage();
    await until(() => expect(cardIn(el, 'applied', 'nw')).not.toBeNull());
    const card = cardIn(el, 'applied', 'nw')!;
    const head = deep(card, '.head')!;
    const co = deep(head, '.company')!;
    const role = deep(head, '.role')!;
    expect(co.tagName).toBe('HUD-CLAMP');
    expect(co.getAttribute('lines') ?? '1').toBe('1');
    expect(co.textContent!.trim()).toBe(company);
    expect(role.tagName).toBe('HUD-CLAMP');
    expect(role.getAttribute('lines')).toBe('2');
    expect(role.textContent!.trim()).toBe(job);
    expect(card.getAttribute('aria-label')).toBe(`${job} · ${company}`);
    expect(head.getAttribute('title')).toBe(`${job} · ${company}`);
  });

  it('keyboard: Space, ArrowRight, Enter moves Applied → Interview, PATCHes, announces, and offers Undo', async () => {
    const f = fakeFetch({
      'GET /api/applications': () => apps,
      'PATCH /api/applications/novalabs': (b) => ({ ...apps[0], status: (b as { status: AppStatus }).status }),
    });
    const el = await mountStage();
    await until(() => expect(cardIn(el, 'applied', 'novalabs')).not.toBeNull());
    const card = cardIn(el, 'applied', 'novalabs')!;
    card.focus();
    key(card, ' ');
    await el.updateComplete;
    expect(srStatus()).toMatch(/Picked up Nova Labs Analytics Engineer/);
    key(card, 'ArrowRight');
    await el.updateComplete;
    expect(column(el, 'interview').classList.contains('target')).toBe(true);
    key(card, 'Enter');
    await until(() => expect(cardIn(el, 'interview', 'novalabs')).not.toBeNull());
    await until(() => expect(f.calls.some((c) => c.method === 'PATCH' && (c.body as { status: string }).status === 'interview')).toBe(true));
    await until(() => expect(srStatus()).toBe('Moved Nova Labs Analytics Engineer to Interview'));
    const t = toasts.list().at(-1)!;
    expect(t.message).toBe('Moved Nova Labs Analytics Engineer to Interview');
    expect(t.action?.label).toBe('Undo');
    // The moved card keeps focus, so the keyboard user can keep going.
    await until(() => expect(el.shadowRoot!.activeElement?.getAttribute('data-app-id') ?? deep(el.shadowRoot!, ':focus')?.getAttribute('data-app-id')).toBe('novalabs'));
  });

  it('Undo moves the card back and withdraws the feedback event that move recorded (not an older one)', async () => {
    const t0 = Date.now();
    const f = fakeFetch({
      'GET /api/applications': () => apps,
      'PATCH /api/applications/novalabs': (b) => ({ ...apps[0], status: (b as { status: AppStatus }).status }),
      'GET /api/feedback': () => ({
        events: [
          { id: 7, job_id: null, app_id: 'novalabs', kind: 'interview', at_ms: t0 - 86_400_000, has_features: false },
          { id: 9, job_id: null, app_id: 'novalabs', kind: 'offer', at_ms: Date.now() + 5, has_features: false },
          { id: 10, job_id: null, app_id: 'wayne', kind: 'offer', at_ms: Date.now() + 5, has_features: false },
        ],
      }),
      'DELETE /api/feedback/9': () => ({ ok: true }),
    });
    const el = await mountStage();
    await until(() => expect(cardIn(el, 'applied', 'novalabs')).not.toBeNull());
    const card = cardIn(el, 'applied', 'novalabs')!;
    key(card, ' ');
    key(card, 'ArrowRight');
    key(card, 'ArrowRight');
    key(card, 'Enter');
    await until(() => expect(cardIn(el, 'offer', 'novalabs')).not.toBeNull());
    await until(() => expect(toasts.list().at(-1)?.action?.label).toBe('Undo'));
    toasts.list().at(-1)!.action!.run();
    await until(() => expect(cardIn(el, 'applied', 'novalabs')).not.toBeNull());
    await until(() => expect(f.calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(f.calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual(['/api/feedback/9']);
    expect(f.calls.filter((c) => c.method === 'PATCH').map((c) => (c.body as { status: string }).status)).toEqual(['offer', 'applied']);
    await until(() => expect(srStatus()).toBe('Moved Nova Labs Analytics Engineer back to Applied'));
  });

  it('a failed move rolls back with an inline error and Retry; Retry moves it', async () => {
    let fail = true;
    const f = fakeFetch({
      'GET /api/applications': () => apps,
      'PATCH /api/applications/novalabs': (b) => (fail ? { status: 500, body: { error: 'the database is busy' } } : { ...apps[0], status: (b as { status: AppStatus }).status }),
    });
    const el = await mountStage();
    await until(() => expect(cardIn(el, 'applied', 'novalabs')).not.toBeNull());
    const card = cardIn(el, 'applied', 'novalabs')!;
    key(card, ' ');
    key(card, 'ArrowRight');
    key(card, 'Enter');
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="move-error"]')).not.toBeNull());
    expect(cardIn(el, 'applied', 'novalabs')).not.toBeNull();
    expect(cardIn(el, 'interview', 'novalabs')).toBeNull();
    const err = deep(el.shadowRoot!, '[data-testid="move-error"]')!;
    expect(err.getAttribute('role')).toBe('alert');
    expect(deepText(err.shadowRoot!)).toMatch(/Couldn't move Nova Labs Analytics Engineer to Interview/);
    fail = false;
    deep<HTMLButtonElement>(el.shadowRoot!, '[data-testid="move-retry"]')!.click();
    await until(() => expect(cardIn(el, 'interview', 'novalabs')).not.toBeNull());
    expect(deep(el.shadowRoot!, '[data-testid="move-error"]')).toBeNull();
    expect(f.calls.filter((c) => c.method === 'PATCH')).toHaveLength(2);
  });

  it('every card has a "Move to…" menu with the other columns (its own column shown disabled, polish G4)', async () => {
    fakeFetch({ 'GET /api/applications': () => apps });
    const el = await mountStage();
    await until(() => expect(cardIn(el, 'applied', 'novalabs')).not.toBeNull());
    const items = deepAll(cardIn(el, 'applied', 'novalabs')!, '[data-testid="move-to"] sl-menu-item:not([disabled])').map((i) => i.getAttribute('value'));
    expect(items).toEqual(['generated', 'interview', 'offer', 'rejected']);
  });

  it('a failed load shows an error with Retry', async () => {
    let fail = true;
    fakeFetch({ 'GET /api/applications': () => (fail ? { status: 500, body: { error: 'down' } } : apps) });
    const el = await mountStage();
    await until(() => expect(deep(el.shadowRoot!, 'hud-error[variant="block"]')).not.toBeNull());
    fail = false;
    deep(el.shadowRoot!, 'hud-error[variant="block"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(cardIn(el, 'applied', 'novalabs')).not.toBeNull());
  });
});
