// add-auto-apply B7, review round 2 (code, security and UX findings), test-first.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApplySnapshot } from '../src/api';
import { applySession, applyStore } from '../src/lib/apply-store';
import '../src/stages/resumes/hud-apply-card';
import type { HudApplyCard } from '../src/stages/resumes/hud-apply-card';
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

async function mountCard(s: ApplySnapshot): Promise<void> {
  applyStore.track(s);
  card = document.createElement('hud-apply-card') as HudApplyCard;
  document.body.append(card);
  await card.updateComplete;
  card.show();
  await settle(card);
}

beforeEach(() => {
  FakeES.all = [];
  vi.stubGlobal('EventSource', FakeES);
  applyStore.reset();
  ensureSrStatus();
});

afterEach(() => {
  applyStore.reset();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('round 2: never say "nothing was sent" when it may have been (code H1)', () => {
  it('Retry after a failed submit whose refresh shows it sending: no "Nothing was sent"', async () => {
    const s = snap('session-review.json');
    const f = fakeFetch({
      [`POST /api/apply/sessions/${s.session_id}/submit`]: () => ({ status: 504, body: { error: "Brave didn't respond in time. Try again.", code: 'runner_timeout' } }),
      [`GET /api/apply/sessions/${s.session_id}`]: () => ({ ...snap('submit-response.json'), event_seq: s.event_seq + 3 }),
    });
    await mountCard(s);
    q('[data-testid="apply-submit"]')!.click();
    await until(() => expect(q('[data-testid="apply-action-error"]')).toBeTruthy());
    q('[data-testid="apply-action-error"]')!.dispatchEvent(new CustomEvent('hud-retry', { bubbles: true, composed: true }));
    await until(() => expect(applySession.get()?.state).toBe('submitting'));
    await settle(card);
    expect(card.shadowRoot!.textContent).not.toContain('Nothing was sent');
    expect(f.calls.filter((c) => c.path.endsWith('/submit'))).toHaveLength(1);
  });
});

describe('round 2: the review rev only comes with the fields (code M2)', () => {
  it('a state event with a newer review_rev refetches instead of patching the rev', async () => {
    const s = snap('session-needs-input.json');
    const fresh = { ...snap('session-review.json'), event_seq: s.event_seq + 1 };
    const f = fakeFetch({ [`GET /api/apply/sessions/${s.session_id}`]: () => fresh });
    applyStore.track(s);
    FakeES.all[0]!.emit({ seq: s.event_seq + 1, session_id: s.session_id, type: 'state', state: 'review', step: '', progress: null, review_rev: s.review_rev + 1, at_ms: 1 });
    expect(applySession.get()?.review_rev, 'never patched from an event').toBe(s.review_rev);
    await until(() => expect(f.calls.map((c) => c.method)).toContain('GET'));
    await until(() => expect(applySession.get()?.review_rev).toBe(fresh.review_rev));
  });

  it('a gap in the event numbers (a dropped event) refetches', async () => {
    const s = snap('session-needs-input.json');
    const f = fakeFetch({ [`GET /api/apply/sessions/${s.session_id}`]: () => s });
    applyStore.track(s);
    FakeES.all[0]!.emit({ seq: s.event_seq + 3, session_id: s.session_id, type: 'progress', state: s.state, step: s.step, progress: null, review_rev: s.review_rev, at_ms: 1 });
    await until(() => expect(f.calls.map((c) => c.method)).toContain('GET'));
  });
});

describe('round 2: UX', () => {
  it('a failure with no Retry still takes focus (the error itself)', async () => {
    const s = snap('session-failed.json');
    await mountCard({ ...s, error: { code: 'no_confirmation', message: "We couldn't see a confirmation.", retryable: false } });
    await until(() => expect(card.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('apply-error'));
  });

  it('Submit shows that it is sending', async () => {
    const s = snap('session-review.json');
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    fakeFetch({
      [`POST /api/apply/sessions/${s.session_id}/submit`]: async () => {
        await gate;
        return { status: 202, body: snap('submit-response.json') };
      },
    });
    await mountCard(s);
    q('[data-testid="apply-submit"]')!.click();
    await until(() => expect(q('[data-testid="apply-submit"]')?.textContent).toContain('Sending…'));
    release();
  });

  it('a choice field error is the select\'s help text (read with the control)', async () => {
    const s = snap('session-needs-input.json');
    fakeFetch({ [`POST /api/apply/sessions/${s.session_id}/fill-overrides`]: () => ({ status: 400, body: { error: 'Some changes need attention.', code: 'invalid_override', errors: [{ field: 'f15', code: 'not_an_option', message: "Choose one of the site's options." }] } }) });
    await mountCard(s);
    const row = q('[data-field-key="eeo_gender"]')!;
    row.querySelector<HTMLButtonElement>('[data-testid="apply-edit"]')!.click();
    await settle(card);
    row.querySelector<HTMLButtonElement>('[data-testid="apply-edit-save"]')!.click();
    await until(() => expect(row.querySelector('[data-testid="apply-edit-input"]')?.getAttribute('help-text')).toBe("Choose one of the site's options."));
  });
});
