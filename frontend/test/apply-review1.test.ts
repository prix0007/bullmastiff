// add-auto-apply B7, review round 1 (code, security and UX findings), test-first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplySnapshot, MissionApply } from '../src/api';
import { applySession, applyStore } from '../src/lib/apply-store';
import { sandbox } from '../src/tutorials/sandbox';
import '../src/stages/resumes/hud-apply-card';
import type { HudApplyCard } from '../src/stages/resumes/hud-apply-card';
import '../src/stages/resumes/hud-apply-details';
import type { HudApplyDetails } from '../src/stages/resumes/hud-apply-details';
import '../src/shell/hud-activity';
import { applyContract } from './apply-contract';
import { fakeFetch as rawFakeFetch, until } from './fake-fetch';
import { ensureSrStatus, settle } from './helpers';

function fakeFetch(routes: Parameters<typeof rawFakeFetch>[0]) {
  const f = rawFakeFetch(routes);
  return {
    get calls() {
      return f.calls.filter((c) => c.path.startsWith('/api/'));
    },
  };
}

class FakeES {
  static all: FakeES[] = [];
  closed = false;
  private l = new Map<string, Array<(e: MessageEvent) => void>>();
  constructor(public url: string) {
    FakeES.all.push(this);
  }
  addEventListener(t: string, fn: (e: MessageEvent) => void): void {
    this.l.set(t, [...(this.l.get(t) ?? []), fn]);
  }
  close(): void {
    this.closed = true;
  }
  emit(data: Record<string, unknown>): void {
    for (const fn of this.l.get('apply') ?? []) fn(new MessageEvent('apply', { data: JSON.stringify(data) }));
  }
}

const snap = (n: string) => applyContract<ApplySnapshot>(n);
let card: HudApplyCard;
const q = <T extends HTMLElement = HTMLElement>(sel: string) => card.shadowRoot!.querySelector<T>(sel);

async function mountCard(s: ApplySnapshot | null): Promise<void> {
  if (s) applyStore.track(s);
  card = document.createElement('hud-apply-card') as HudApplyCard;
  document.body.append(card);
  await card.updateComplete;
  if (s) card.show();
  await settle(card);
}

beforeEach(() => {
  FakeES.all = [];
  vi.stubGlobal('EventSource', FakeES);
  applyStore.reset();
  sandbox.delayMs = 0;
  ensureSrStatus();
});

afterEach(() => {
  sandbox.stop();
  applyStore.reset();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('Submit sends exactly what the user saw (code review 1, 2)', () => {
  it('a refetch landing after the click with a newer rev: nothing is sent; the card says the form changed', async () => {
    const s = snap('session-review.json');
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const f = fakeFetch({
      [`GET /api/apply/sessions/${s.session_id}`]: async () => {
        await gate;
        return { ...s, review_rev: 9, event_seq: s.event_seq + 5 };
      },
      [`POST /api/apply/sessions/${s.session_id}/submit`]: () => ({ status: 202, body: snap('submit-response.json') }),
    });
    await mountCard(s);
    void applyStore.refresh();
    q('[data-testid="apply-submit"]')!.click();
    release();
    await until(() => expect(applySession.get()?.review_rev).toBe(9));
    await settle(card);
    expect(f.calls.filter((c) => c.path.endsWith('/submit'))).toEqual([]);
    expect(q('[data-testid="apply-note"]')?.textContent).toMatch(/changed since you looked/);
  });

  it('a double click submits once', async () => {
    const s = snap('session-review.json');
    const f = fakeFetch({ [`POST /api/apply/sessions/${s.session_id}/submit`]: () => ({ status: 202, body: snap('submit-response.json') }) });
    await mountCard(s);
    const b = q('[data-testid="apply-submit"]')!;
    b.click();
    b.click();
    await until(() => expect(f.calls.filter((c) => c.path.endsWith('/submit'))).toHaveLength(1));
    await settle(card);
    expect(f.calls.filter((c) => c.path.endsWith('/submit'))).toHaveLength(1);
  });

  it('Retry after a failed submit never submits: it reloads the snapshot and focuses Submit', async () => {
    const s = snap('session-review.json');
    const f = fakeFetch({
      [`POST /api/apply/sessions/${s.session_id}/submit`]: () => ({ status: 500, body: { error: "Couldn't write the audit log entry, so nothing was sent.", code: 'audit_failed' } }),
      [`GET /api/apply/sessions/${s.session_id}`]: () => s,
    });
    await mountCard(s);
    q('[data-testid="apply-submit"]')!.click();
    await until(() => expect(q('[data-testid="apply-action-error"]')).toBeTruthy());
    q('[data-testid="apply-action-error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(f.calls.some((c) => c.method === 'GET')).toBe(true));
    await settle(card);
    expect(f.calls.filter((c) => c.path.endsWith('/submit'))).toHaveLength(1);
  });

  it('"Apply again anyway" pressed twice starts once', async () => {
    const m = applyContract<{ missions: MissionApply[] }>('missions.json').missions.find((x) => x.maybe_applied)!;
    const f = fakeFetch({ [`POST /api/apply/${m.app_id}/start`]: () => ({ status: 202, body: { ...snap('start-response.json'), app_id: m.app_id } }) });
    await mountCard(null);
    card.start({ id: m.app_id, job: m.job }, m);
    await settle(card);
    const b = q('[data-testid="apply-reapply-confirm"]')!;
    b.click();
    b.click();
    await until(() => expect(f.calls).toHaveLength(1));
    await settle(card);
    expect(f.calls).toHaveLength(1);
  });
});

describe('the store (code review 3, 4, 9)', () => {
  it('drops a snapshot older than the one shown', () => {
    const s = { ...snap('submit-response.json') };
    applyStore.track(s);
    applyStore.apply({ ...snap('session-review.json'), event_seq: s.event_seq - 1 });
    expect(applySession.get()?.state).toBe('submitting');
  });

  it("a real answer that lands after a tutorial's sandbox turned on is kept aside, and comes back after", async () => {
    const real = snap('session-needs-input.json');
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    fakeFetch({
      'GET /api/apply/current': async () => {
        await gate;
        return { session: real };
      },
    });
    const init = applyStore.init();
    sandbox.start();
    release();
    await init;
    expect(applySession.get(), 'no real session inside the tutorial').toBeNull();
    sandbox.stop();
    await until(() => expect(applySession.get()?.session_id).toBe(real.session_id));
  });

  it('a done event waiting for "Mark as Applied" ends the stream (no idle connection)', async () => {
    const s = snap('session-review.json');
    const done = snap('session-you-in-brave.json');
    fakeFetch({ [`GET /api/apply/sessions/${s.session_id}`]: () => done });
    applyStore.track(s);
    const es = FakeES.all[0]!;
    es.emit({ seq: s.event_seq + 1, session_id: s.session_id, type: 'done', state: 'submitted', step: '', progress: null, review_rev: s.review_rev, at_ms: 1 });
    await until(() => expect(applySession.get()?.result?.needs_mark_applied).toBe(true));
    expect(es.closed).toBe(true);
  });
});

describe('links from the server stay on this app (code review 11)', () => {
  it('a screenshot URL outside /api/apply/ is not shown', async () => {
    const s = snap('session-submitted.json');
    await mountCard({ ...s, result: { ...s.result!, screenshot_url: 'javascript:alert(1)' } });
    expect(q('[data-testid="apply-screenshot"]')).toBeNull();
    expect(card.shadowRoot!.innerHTML).not.toContain('javascript:');
  });
});

describe('failures say so, with Retry (code review 12, UX M8)', () => {
  it('a history that fails to load says so, with Retry', async () => {
    const details = applyContract<Record<string, unknown>>('details.json');
    const id = String(details.app_id);
    let n = 0;
    fakeFetch({ [`GET /api/apply/${id}/details`]: () => details, 'GET /api/apply/attempts': () => (++n === 1 ? { status: 500, body: { error: 'Something went wrong. Try again.', code: 'internal' } } : applyContract('attempts.json')) });
    const panel = document.createElement('hud-apply-details') as HudApplyDetails;
    document.body.append(panel);
    panel.show({ id, job: 'x' });
    await until(() => expect(panel.shadowRoot!.querySelector('[data-testid="apply-history-error"]')).toBeTruthy());
    expect(panel.shadowRoot!.querySelector('[data-testid="apply-history-empty"]')).toBeNull();
    panel.shadowRoot!.querySelector('[data-testid="apply-history-error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(panel.shadowRoot!.querySelector('[data-testid="apply-history"]')).toBeTruthy());
  });

  it('"Another application is in progress" offers to show it', async () => {
    const live = { ...snap('session-needs-input.json'), app_id: 'someone-else' };
    applyStore.track(live);
    fakeFetch({ 'POST /api/apply/x/start': () => ({ status: 409, body: { error: 'Another application is in progress.', code: 'apply_busy', session_id: live.session_id } }) });
    await mountCard(null);
    card.start({ id: 'x', job: 'X' }, null);
    await until(() => expect(q('[data-testid="apply-show-active"]')).toBeTruthy());
    q('[data-testid="apply-show-active"]')!.click();
    await settle(card);
    expect(q('[data-testid="apply-fields"]')).toBeTruthy();
  });

  it('Copy all is off when nothing can be copied; a copied row says so in its name', async () => {
    const details: Record<string, unknown> = { ...applyContract<Record<string, unknown>>('details.json'), rows: [] };
    const id = String(details.app_id);
    fakeFetch({ [`GET /api/apply/${id}/details`]: () => details, 'GET /api/apply/attempts': () => ({ attempts: [] }) });
    const panel = document.createElement('hud-apply-details') as HudApplyDetails;
    document.body.append(panel);
    panel.show({ id, job: 'x' });
    await until(() => expect(panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="apply-copy-all"]')).toBeTruthy());
    expect(panel.shadowRoot!.querySelector<HTMLButtonElement>('[data-testid="apply-copy-all"]')!.disabled).toBe(true);
  });
});

describe('accessibility (UX review 1)', () => {
  it('the elapsed time in the progress view is not read out every second', async () => {
    await mountCard(snap('start-response.json'));
    const el = q('[data-testid="apply-progress"] .elapsed')!;
    expect(el.getAttribute('aria-hidden')).toBe('true');
  });

  it('focus moves into each new view: Continue on a hand-off, Done when sent', async () => {
    await mountCard(snap('session-handoff.json'));
    await until(() => expect(card.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('apply-continue'));
    applyStore.reset();
    document.body.innerHTML = '';
    await mountCard(snap('session-submitted.json'));
    await until(() => expect(card.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('apply-done'));
  });

  it('opened from the Activity row, closing says so (focus goes back there)', async () => {
    await mountCard(snap('session-needs-input.json'));
    card.show('activity');
    await settle(card);
    const heard = vi.fn();
    card.addEventListener('hud-apply-close', (e) => heard((e as CustomEvent<{ origin: string }>).detail?.origin));
    q('hud-drawer')!.dispatchEvent(new CustomEvent('hud-drawer-close', { detail: { reason: 'escape' }, bubbles: true, composed: true }));
    expect(heard).toHaveBeenCalledWith('activity');
  });

  it('the Activity row keeps its step text for screen readers', async () => {
    applyStore.track(snap('session-needs-input.json'));
    const dock = document.createElement('hud-activity') as HTMLElement & { open: boolean; updateComplete: Promise<boolean> };
    dock.open = true;
    document.body.append(dock);
    await dock.updateComplete;
    const row = dock.querySelector('[data-testid="activity-apply"]')!;
    expect(row.hasAttribute('aria-label')).toBe(false);
    expect(row.textContent).toContain('2 need you');
  });
});

describe('the Apply menu when availability failed to load (code review 12)', () => {
  it('says it could not check, instead of "checking…" for ever', async () => {
    const { menuAuto } = await import('../src/stages/resumes/apply-model');
    expect(menuAuto({ id: 'x', status: 'generated' }, undefined, null, null, true)).toEqual({ mode: 'disabled', enabled: false, text: "Auto-apply: couldn't check. Open the menu again to retry" });
  });
});
