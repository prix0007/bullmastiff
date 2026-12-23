// add-auto-apply B2, B4 (design D1, D23, D24): the Apply menu on the mission card and in the preview
// header, the copy-ready details panel, and the Activity row.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplySnapshot, MissionsDoc } from '../src/api';
import { applySession, applyStore } from '../src/lib/apply-store';
import '../src/stages/resumes/hud-stage-resumes';
import '../src/stages/resumes/hud-apply-details';
import type { HudApplyDetails } from '../src/stages/resumes/hud-apply-details';
import '../src/shell/hud-activity';
import { applyContract } from './apply-contract';
import { fakeFetch as rawFakeFetch, until } from './fake-fetch';
import { ensureSrStatus, settle, srStatus } from './helpers';

/** fakeFetch, counting only API calls (sl-icon fetches its SVGs through fetch too). */
function fakeFetch(routes: Parameters<typeof rawFakeFetch>[0]) {
  const f = rawFakeFetch(routes);
  return {
    get calls() {
      return f.calls.filter((c) => c.path.startsWith('/api/'));
    },
  };
}

class NoES {
  addEventListener(): void {}
  close(): void {}
}

const GH = 'demo-robotics-frontend-engineer';
const OTHER = 'sample-co-ui-engineer';
const app = (id: string, job: string, url: string | null) => ({
  id,
  job,
  slug: id,
  status: 'generated',
  notes: '',
  builds: 1,
  downloads: 0,
  created_ms: 1,
  updated_ms: 1,
  last_download_ms: null,
  pdf: `output/${id}.pdf`,
  tex: `output/${id}.tex`,
  report: { match_pct: 80, matched: [], cut: [], gaps: [], unknown: [], trimmed: [], pages: 1, confidence: [], rounds: [], source: url ? { url, strategy: 'jsonld', title: job, company: 'Demo Robotics', quality: 1, checks: [] } : null, document: [] },
  events: [],
});
const APPS = [app(GH, 'Demo Robotics Frontend Engineer', 'https://job-boards.greenhouse.io/demo-robotics/jobs/4001'), app(OTHER, 'Sample Co UI Engineer', 'https://careers.sample.example.com/jobs/ui-engineer')];

type Stage = HTMLElement & { updateComplete: Promise<boolean> };

function routes(extra: Record<string, (b: unknown) => unknown> = {}) {
  return fakeFetch({
    'GET /api/applications': () => APPS,
    'GET /api/stats': () => ({ total: 2, by_status: {}, avg_match: 80, downloads: 0, top_gaps: [] }),
    'GET /api/account': () => ({ account: { name: 'Jordan Sample', email: 'jordan.sample@example.com' }, suggested: null }),
    'GET /api/chat/threads': () => ({}),
    'GET /api/runs': () => [],
    'GET /api/apply/current': () => ({ session: null }),
    'GET /api/apply/missions': () => applyContract<MissionsDoc>('missions.json'),
    ...extra,
  });
}

async function stage(): Promise<Stage> {
  const el = document.createElement('hud-stage-resumes') as Stage;
  document.body.append(el);
  for (let i = 0; i < 20 && !el.shadowRoot?.querySelector(`[data-app-id="${GH}"] [data-testid="apply-btn"]`); i++) {
    await new Promise((r) => setTimeout(r, 5));
    await settle(el as never);
  }
  return el;
}

const cardOf = (el: Stage, id: string) => el.shadowRoot!.querySelector<HTMLElement>(`[data-app-id="${id}"]`)!;
const items = (scope: Element) => [...scope.querySelectorAll<HTMLElement & { disabled: boolean; value: string }>('sl-menu-item')];

beforeEach(() => {
  vi.stubGlobal('EventSource', NoES);
  applyStore.reset();
  ensureSrStatus();
});

afterEach(() => {
  applyStore.reset();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('the Apply menu (D1)', () => {
  it('on every mission card, after Download: Auto-apply, Open listing, Copy application details, in that order', async () => {
    routes();
    const el = await stage();
    const c = cardOf(el, GH);
    const trigger = c.querySelector<HTMLButtonElement>('[data-testid="apply-btn"]')!;
    expect(trigger.tagName).toBe('BUTTON');
    expect(trigger.getAttribute('aria-label')).toBe('Apply to Demo Robotics Frontend Engineer');
    expect(trigger.textContent?.trim(), 'icon-only on the card (named by aria-label)').toBe('');
    expect(trigger.getAttribute('title')).toBe('Apply');
    expect(c.querySelector('sl-menu')?.getAttribute('aria-label')).toBe('Apply');
    await until(() => expect(items(c)[0]?.textContent?.trim()).toBe('Auto-apply on Greenhouse'));
    expect(items(c).map((i) => i.dataset.testid)).toEqual(['apply-auto', 'apply-open-listing', 'apply-copy-details']);
    expect(items(c).map((i) => i.textContent?.trim())).toEqual(['Auto-apply on Greenhouse', 'Open listing', 'Copy application details']);
    expect(items(c).map((i) => i.disabled)).toEqual([false, false, false]);
    expect(items(c)[0]!.hasAttribute('data-tutorial'), 'the anchor is on the header menu only').toBe(false);
    // In the row after Download, icon-only (E2E: a text trigger squeezed Notes under 24 px, and the
    // meta line never wraps).
    expect(c.querySelector('.row [data-testid="apply-menu"]')).toBeTruthy();
    expect(c.querySelector('.meta [data-testid="apply-menu"]')).toBeNull();
  });

  it('an unsupported site says why in the item text, and the details still work', async () => {
    routes();
    const el = await stage();
    const c = cardOf(el, OTHER);
    await until(() => expect(items(c)[0]?.textContent?.trim()).toBe('Auto-apply: not available for this site'));
    expect(items(c)[0]!.disabled).toBe(true);
    expect(items(c)[1]!.disabled).toBe(false);
    expect(items(c)[2]!.disabled).toBe(false);
  });

  it("a board whose terms forbid automation: a short reason, the note tied to it, and Copy details as the one action (D4)", async () => {
    const doc = applyContract<MissionsDoc>('missions.json');
    doc.missions = doc.missions.map((x) => (x.app_id === OTHER ? { ...x, reason: 'portal_forbids_automation' } : x));
    routes({ 'GET /api/apply/missions': () => doc });
    const el = await stage();
    const c = cardOf(el, OTHER);
    await until(() => expect(items(c)[0]?.textContent?.trim()).toBe('Auto-apply: not allowed on this site'));
    expect(items(c)[0]!.disabled).toBe(true);
    const note = c.querySelector<HTMLElement>('[data-testid="apply-auto-note"]')!;
    expect(note.textContent?.trim()).toBe("This site's terms don't allow automated forms. Use Copy details instead.");
    expect(items(c)[0]!.getAttribute('aria-describedby')).toBe(note.id);
    const details = c.querySelector<HTMLElement & { disabled: boolean }>('[data-testid="apply-copy-details"]')!;
    expect(details.disabled).toBe(false);
    // A supported mission has no note.
    expect(cardOf(el, GH).querySelector('[data-testid="apply-auto-note"]')).toBeNull();
  });

  it('the card trigger stops the click from opening the mission', async () => {
    routes();
    const el = await stage();
    const c = cardOf(el, GH);
    c.querySelector<HTMLButtonElement>('[data-testid="apply-btn"]')!.click();
    await settle(el as never);
    expect(c.classList.contains('active')).toBe(false);
  });

  it('the preview header has the same menu with the tutorial anchor', async () => {
    routes();
    const el = await stage();
    cardOf(el, GH).querySelector<HTMLButtonElement>('[data-testid="open-btn"]')!.click();
    await settle(el as never);
    const head = el.shadowRoot!.querySelector('.detail-actions')!;
    const trigger = head.querySelector<HTMLButtonElement>('[data-testid="apply-btn"]')!;
    expect(trigger.getAttribute('data-tutorial')).toBe('resumes-apply');
    expect(cardOf(el, GH).querySelector('[data-testid="apply-btn"]')!.hasAttribute('data-tutorial')).toBe(false);
    // After Generate; icon-only (with its name) when the header is compact.
    const order = [...head.querySelectorAll('[data-testid="generate-btn"], [data-testid="apply-btn"]')].map((b) => b.getAttribute('data-testid'));
    expect(order).toEqual(['generate-btn', 'apply-btn']);
  });

  it('Auto-apply starts a session in the card', async () => {
    const f = routes({ [`POST /api/apply/${GH}/start`]: () => ({ status: 202, body: applyContract('start-response.json') }) });
    const el = await stage();
    const dd = cardOf(el, GH).querySelector('sl-dropdown')!;
    dd.dispatchEvent(new CustomEvent('sl-select', { detail: { item: { value: 'auto' } } }));
    await until(() => expect(f.calls.some((c) => c.method === 'POST' && c.path === `/api/apply/${GH}/start`)).toBe(true));
    await until(() => expect(applySession.get()?.state).toBe('detecting'));
    const card = el.shadowRoot!.querySelector('hud-apply-card') as HTMLElement & { open: boolean };
    expect(card.open).toBe(true);
  });

  it('while this mission has a session the item reads "Show auto-apply (<state>)" and reopens the card', async () => {
    const s = { ...applyContract<ApplySnapshot>('session-needs-input.json'), app_id: GH };
    const f = routes({ 'GET /api/apply/current': () => ({ session: s }) });
    const el = await stage();
    await applyStore.init();
    await until(() => expect(items(cardOf(el, GH))[0]?.textContent?.trim()).toBe('Show auto-apply (needs you)'));
    cardOf(el, GH).querySelector('sl-dropdown')!.dispatchEvent(new CustomEvent('sl-select', { detail: { item: { value: 'auto' } } }));
    await settle(el as never);
    const card = el.shadowRoot!.querySelector('hud-apply-card') as HTMLElement & { open: boolean };
    await until(() => expect(card.open).toBe(true));
    expect(f.calls.some((c) => c.method === 'POST')).toBe(false);
    // Another mission is busy meanwhile.
    expect(items(cardOf(el, OTHER))[0]?.textContent?.trim()).toBe('Auto-apply: not available for this site');
  });
});

describe('Copy application details (D24)', () => {
  it('lists the rows with Copy buttons; Copy writes the clipboard and announces; drafts are not copyable', async () => {
    const writes: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async (t: string) => void writes.push(t) } });
    const details = applyContract<Record<string, unknown>>('details.json');
    const id = String(details.app_id);
    fakeFetch({ [`GET /api/apply/${id}/details`]: () => details, 'GET /api/apply/attempts': () => applyContract('attempts.json') });
    const panel = document.createElement('hud-apply-details') as HudApplyDetails;
    document.body.append(panel);
    panel.show({ id, job: 'Sample Co UI Engineer' } as never);
    const root = () => panel.shadowRoot!;
    await until(() => expect(root().querySelector('[aria-label="Copy Email"]')).toBeTruthy());
    expect(root().querySelector('[data-testid="apply-details-panel"]')).toBeTruthy();
    root().querySelector<HTMLButtonElement>('[aria-label="Copy Email"]')!.click();
    await until(() => expect(writes).toEqual(['jordan.sample@example.com']));
    await until(() => expect(srStatus()).toContain('Copied Email'));
    // Copy all: label: value lines of the copyable rows.
    root().querySelector<HTMLButtonElement>('[data-testid="apply-copy-all"]')!.click();
    await until(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toContain('Email: jordan.sample@example.com');
    const rows = details.rows as Array<{ label: string; copyable: boolean; value: string }>;
    for (const r of rows.filter((x) => !x.copyable)) expect(writes[1]).not.toContain(`${r.label}:`);
    // History with the confirmation screenshot.
    await until(() => expect(root().querySelector('[data-testid="apply-history"]')).toBeTruthy());
    expect(root().querySelector('[data-testid="apply-history"] img')?.getAttribute('alt')).toBe('Confirmation page from Greenhouse');
  });

  it('a draft cover letter says to approve it first', async () => {
    const details = applyContract<Record<string, unknown>>('details.json');
    const id = String(details.app_id);
    const draft = { ...details, rows: [...(details.rows as unknown[]), { key: 'cover_letter_text', label: 'Cover letter', value: '', source: 'needs_you', copyable: false, note: 'Draft: approve it in Generate first.' }] };
    fakeFetch({ [`GET /api/apply/${id}/details`]: () => draft, 'GET /api/apply/attempts': () => ({ attempts: [] }) });
    const panel = document.createElement('hud-apply-details') as HudApplyDetails;
    document.body.append(panel);
    panel.show({ id, job: 'Sample Co UI Engineer' } as never);
    await until(() => expect(panel.shadowRoot!.textContent).toContain('Draft: approve it in Generate first.'));
    expect(panel.shadowRoot!.querySelector('[aria-label="Copy Cover letter"]')).toBeNull();
  });

  it('a failed load shows the error with Retry', async () => {
    let n = 0;
    const details = applyContract<Record<string, unknown>>('details.json');
    const id = String(details.app_id);
    fakeFetch({ [`GET /api/apply/${id}/details`]: () => (++n === 1 ? { status: 500, body: { error: 'Something went wrong. Try again.', code: 'internal' } } : details), 'GET /api/apply/attempts': () => ({ attempts: [] }) });
    const panel = document.createElement('hud-apply-details') as HudApplyDetails;
    document.body.append(panel);
    panel.show({ id, job: 'x' } as never);
    await until(() => expect(panel.shadowRoot!.querySelector('[data-testid="apply-details-error"]')).toBeTruthy());
    panel.shadowRoot!.querySelector('[data-testid="apply-details-error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(panel.shadowRoot!.querySelector('[aria-label="Copy Email"]')).toBeTruthy());
  });
});

describe('the Activity row (D23)', () => {
  it('shows the session with its badge, step and Cancel; the row asks to open the card', async () => {
    const s = applyContract<ApplySnapshot>('session-needs-input.json');
    const f = fakeFetch({ [`POST /api/apply/sessions/${s.session_id}/cancel`]: () => ({ ...s, state: 'cancelled' }) });
    applyStore.track(s);
    const dock = document.createElement('hud-activity') as HTMLElement & { open: boolean; updateComplete: Promise<boolean> };
    dock.open = true;
    document.body.append(dock);
    await dock.updateComplete;
    const row = dock.querySelector<HTMLButtonElement>('[data-testid="activity-apply"]')!;
    expect(row.textContent).toContain('Demo Robotics');
    expect(row.textContent).toContain('Needs you');
    expect(row.textContent).toContain('10 filled · 2 need you · 1 skipped');
    const before = applyStore.openRequest.get();
    row.click();
    expect(applyStore.openRequest.get()).toBe(before + 1);
    dock.querySelector<HTMLButtonElement>('[data-testid="activity-apply-cancel"]')!.click();
    await until(() => expect(f.calls.map((c) => c.path)).toEqual([`/api/apply/sessions/${s.session_id}/cancel`]));
  });

  it('no Cancel while submitting or after the end', async () => {
    applyStore.track(applyContract<ApplySnapshot>('submit-response.json'));
    const dock = document.createElement('hud-activity') as HTMLElement & { open: boolean; updateComplete: Promise<boolean> };
    dock.open = true;
    document.body.append(dock);
    await dock.updateComplete;
    expect(dock.querySelector('[data-testid="activity-apply"]')).toBeTruthy();
    expect(dock.querySelector('[data-testid="activity-apply-cancel"]')).toBeNull();
  });
});
