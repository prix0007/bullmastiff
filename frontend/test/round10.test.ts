// UI audit round 10 (docs/ux-audits/2026-12-06-round-10.md): the tutorials' findings X1-X8 and the
// round-9 leftovers W2 and W4, fixed test-first (add-feature-tutorials, decisions R10-*).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../src/tutorials/hud-coachmark';
import '../src/tutorials/hud-learn-this';
import '../src/tutorials/hud-tutorials-hub';
import '../src/tutorials/hud-coach-inline';
import '../src/components/hud-toast-stack';
import type { HudCoachmark } from '../src/tutorials/hud-coachmark';
import { coverCheck, coverFrom } from '../src/tutorials/hud-coachmark';
import type { HudLearnThis } from '../src/tutorials/hud-learn-this';
import { tutorialRunner } from '../src/tutorials/runner';
import { tutorialsFor } from '../src/tutorials/catalogue';
import { progressStore } from '../src/tutorials/progress';
import { sandbox } from '../src/tutorials/sandbox';
import { setBadge, stageBadges } from '../src/lib/badges';
import { toasts } from '../src/lib/toast';
import type { TutorialDef } from '../src/tutorials/types';
import { $, ensureSrStatus, settle, shadow } from './helpers';
import { scrollIntoScroller } from '../src/tutorials/scroll';

// Round 12 (merge step, R12-35): the coach scrolls a control inside its own scroller, never the window.
vi.mock('../src/tutorials/scroll', () => ({ scrollIntoScroller: vi.fn(), outOfScroller: () => false }));

const DEF: TutorialDef = {
  id: 'r10-test',
  title: 'Round 10 test tutorial',
  area: 'jobs',
  summary: 'For the round-10 tests.',
  minutes: 1,
  entry: { stage: 'jobs' },
  sandbox: false,
  steps: [
    { kind: 'do', id: 'b', target: 'r10-b', instruction: 'Click button B', until: { kind: 'click' }, showMe: () => document.querySelector<HTMLButtonElement>('[data-tutorial="r10-b"]')?.click() },
    { kind: 'do', id: 'c', target: 'r10-c', instruction: 'Click button C', until: { kind: 'click' }, showMe: () => document.querySelector<HTMLButtonElement>('[data-tutorial="r10-c"]')?.click() },
  ],
  finish: { message: 'For real, open Jobs and search.' },
};

beforeEach(() => {
  ensureSrStatus();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      if (url === '/api/tutorials/progress' && init.method !== 'PUT') return new Response(JSON.stringify({ v: 1, progress: {}, nudges: [] }), { status: 200 });
      return new Response('{"ok":true}', { status: 200 });
    }),
  );
  progressStore.reset();
  location.hash = '#jobs';
  document.body.insertAdjacentHTML('beforeend', '<button id="trigger">Start it</button><button data-tutorial="r10-b">B</button><button data-tutorial="r10-c">C</button>');
});

afterEach(() => {
  tutorialRunner.exit();
  sandbox.stop();
  toasts.clear();
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function coach(): Promise<HudCoachmark> {
  const el = document.createElement('hud-coachmark');
  document.body.append(el);
  await el.updateComplete;
  return el;
}

describe('X1: the Learn this menu fits its items and names each one with its length and status', () => {
  async function menu(): Promise<HudLearnThis> {
    const el = document.createElement('hud-learn-this') as HudLearnThis;
    el.area = 'resumes';
    document.body.append(el);
    await el.updateComplete;
    $(el, '[data-testid="learn-this-more"]').click();
    await settle(el);
    return el;
  }

  it('the menu sizes to its content within the viewport, and titles may wrap', () => {
    const css = (customElements.get('hud-learn-this') as unknown as { styles: Array<{ cssText: string }> }).styles.map((s) => s.cssText).join('\n');
    // Polish G9: sl-menu (D1) sizes to its items from the shared theme; the cap stays local.
    expect(css).toMatch(/max-width: min\(420px, calc\(100vw - 2 \* var\(--sp-4\)( - 2px)?\)\)/);
    expect(css).not.toContain('min-width: 260px');
  });

  it('each item is named "<title>, about N minutes, <status>" and shows the length apart from the title', async () => {
    await progressStore.load();
    const all = tutorialsFor('resumes');
    progressStore.set(all[1]!.id, { status: 'done', step: 0 });
    progressStore.set(all[2]!.id, { status: 'in_progress', step: 1 });
    const el = await menu();
    const items = [...shadow(el).querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.length).toBe(all.length);
    const mins = (n: number) => (n === 1 ? '1 minute' : `${n} minutes`);
    // Polish G9 (p8-4): the item Learn this itself starts also says "starts here".
    expect(items[0]!.getAttribute('aria-label')).toBe(`${all[0]!.title}, about ${mins(all[0]!.minutes)}, New, starts here`);
    expect(items[1]!.getAttribute('aria-label')).toBe(`${all[1]!.title}, about ${mins(all[1]!.minutes)}, Done`);
    expect(items[2]!.getAttribute('aria-label')).toBe(`${all[2]!.title}, about ${mins(all[2]!.minutes)}, In progress`);
    // The title and the length are separate boxes (the gap between them), never run together.
    // Polish G9: the title is the sl-menu-item's label, the length and status its suffix slot.
    const label = [...items[0]!.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('').trim();
    expect(label).toBe(all[0]!.title);
    expect(items[0]!.querySelector('[slot="suffix"]')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(`~${all[0]!.minutes} min New`);
    expect(items[0]!.querySelector('[slot="suffix"] sl-badge')?.textContent?.trim()).toBe('New');
  });
});

describe('X2: a message (toast) over the step\'s control is cleared, or offered to dismiss', () => {
  it('coverFrom names the toast stack when the hit is inside a toast', async () => {
    const target = document.querySelector<HTMLElement>('[data-tutorial="r10-b"]')!;
    const stack = document.createElement('hud-toast-stack');
    document.body.append(stack);
    toasts.show({ message: 'Polished.' });
    await (stack as unknown as { updateComplete: Promise<boolean> }).updateComplete;
    const msg = stack.shadowRoot!.querySelector('.msg')!;
    expect(coverFrom(msg, target)).toBe(stack);
    expect(coverFrom(target, target)).toBeNull();
  });

  it('on entering the step, toasts over the control are dismissed; a later one shows "Dismiss message"', async () => {
    const stack = document.createElement('hud-toast-stack');
    document.body.append(stack);
    const el = await coach();
    // Every box overlaps every other (happy-dom has no layout).
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 10, top: 10, right: 110, bottom: 50, width: 100, height: 40, x: 10, y: 10, toJSON: () => ({}) } as DOMRect);
    const prev = coverCheck.coveredBy;
    coverCheck.coveredBy = () => (toasts.list().length ? stack : null);
    try {
      toasts.show({ message: 'Polished. No new numbers.' });
      await (stack as unknown as { updateComplete: Promise<boolean> }).updateComplete;
      await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
      el.refresh();
      await settle(el);
      expect(toasts.list()).toEqual([]);
      expect(shadow(el).querySelector('[data-testid="coach-covered"]')).toBeNull();

      toasts.show({ message: 'Another message' });
      await (stack as unknown as { updateComplete: Promise<boolean> }).updateComplete;
      el.refresh();
      await settle(el);
      expect($(el, '[data-testid="coach-covered"]').textContent).toContain('A message covers this control');
      const btn = $(el, '[data-testid="coach-uncover"]');
      expect(btn.textContent?.trim()).toBe('Dismiss message');
      btn.click();
      await settle(el);
      expect(toasts.list()).toEqual([]);
    } finally {
      coverCheck.coveredBy = prev;
    }
  });
});

describe('X3: sandboxed answers never reach the nav badges', () => {
  it('keeps the real badge values while the sandbox is on and restores them when it turns off', () => {
    setBadge('outreach', 0);
    setBadge('inbox', 2);
    sandbox.start();
    setBadge('outreach', 1);
    setBadge('inbox', 5);
    expect(stageBadges.get().outreach ?? 0).toBe(0);
    expect(stageBadges.get().inbox).toBe(2);
    sandbox.stop();
    expect(stageBadges.get().outreach ?? 0).toBe(0);
    expect(stageBadges.get().inbox).toBe(2);
    setBadge('inbox', 3);
    expect(stageBadges.get().inbox).toBe(3);
  });
});

describe('X4: toasts made during a tutorial go when its sandbox turns off', () => {
  it('a toast shown while the sandbox is on is marked demo and dismissed on sandbox off; others stay', () => {
    toasts.show({ message: 'A real message' });
    sandbox.start();
    toasts.show({ message: 'Building Demo Co Demo Product Designer', action: { label: 'Open Resumes', run: () => undefined } });
    expect(toasts.list().map((t) => t.demo)).toEqual([false, true]);
    sandbox.stop();
    expect(toasts.list().map((t) => t.message)).toEqual(['A real message']);
  });
});

describe('X5: the finished card sits clear of the result and describes itself', () => {
  it('is placed beside the last step\'s control (not centred), is described by its message, and announces it', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    el.refresh();
    await settle(el);
    document.querySelector<HTMLButtonElement>('[data-tutorial="r10-b"]')!.click();
    await settle(el);
    el.refresh();
    await settle(el);
    document.querySelector<HTMLButtonElement>('[data-tutorial="r10-c"]')!.click();
    await settle(el);
    el.refresh();
    await settle(el);
    expect($(el, '[data-testid="coach-progress"]').textContent).toBe('Finished');
    const card = $(el, '[data-testid="coach"]');
    expect(card.dataset.side).not.toBe('centre');
    expect(card.getAttribute('style') ?? '').not.toContain('translate(-50%');
    expect(card.getAttribute('aria-describedby')).toBe('coach-finish');
    expect($(el, '#coach-finish').textContent?.trim()).toBe('For real, open Jobs and search.');
    expect(document.getElementById('sr-status')?.textContent).toBe('Tutorial finished. For real, open Jobs and search.');
  });
});

describe('X6: the hub has one primary action', () => {
  async function hub() {
    const el = document.createElement('hud-tutorials-hub') as HTMLElement & { open: boolean; updateComplete: Promise<boolean> };
    document.body.append(el);
    el.open = true;
    await el.updateComplete;
    await progressStore.load();
    await settle(el as never);
    return el;
  }
  const primaries = (el: Element) => [...shadow(el).querySelectorAll<HTMLElement>('[data-testid="tut-start"].primary')];

  it('is Start on the first new tutorial in the list; the other Starts are default buttons', async () => {
    const el = await hub();
    const rows = [...shadow(el).querySelectorAll<HTMLElement>('[data-testid="tut-row"]')];
    const firstNew = rows.find((r) => r.querySelector('[data-testid="tut-status"]')?.textContent?.includes('New'))!;
    const p = primaries(el);
    expect(p.length).toBe(1);
    expect(p[0]!.closest<HTMLElement>('[data-testid="tut-row"]')?.dataset.id).toBe(firstNew.dataset.id);
    expect(rows.filter((r) => r.querySelector('[data-testid="tut-start"]')?.textContent?.trim() === 'Start').length).toBeGreaterThan(1);
  });

  it('is Resume when a tutorial is in progress', async () => {
    const el = await hub();
    progressStore.set('pipeline-board', { status: 'in_progress', step: 1 });
    await settle(el as never);
    const p = primaries(el);
    expect(p.length).toBe(1);
    expect(p[0]!.textContent?.trim()).toBe('Resume');
    expect(p[0]!.closest<HTMLElement>('[data-testid="tut-row"]')?.dataset.id).toBe('pipeline-board');
  });
});

describe('X7: a step note that shows in an opened drawer takes focus at once', () => {
  it('focuses its instruction at each step (the bell had focused a button about to go); never takes it from a field being typed in', async () => {
    const el = document.createElement('hud-coach-inline') as HTMLElement & { updateComplete: Promise<boolean> };
    document.body.append(el);
    await el.updateComplete;
    // Shown (happy-dom has no layout): the drawer it sits in is open.
    el.getClientRects = () => [{}] as unknown as DOMRectList;
    // The bell focuses its empty-state button, which goes when the notifications load (round 10).
    document.getElementById('trigger')!.focus();
    await tutorialRunner.startDef(DEF, { trigger: null });
    await settle(el as never);
    expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('coach-inline-title');

    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    await tutorialRunner.skip();
    await settle(el as never);
    expect(document.activeElement).toBe(input);
  });
});

describe('X8: the coach card names its tutorial on a line of its own', () => {
  it('the label row says "Tutorial" and the step; the full name is the next line', async () => {
    const el = await coach();
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    await settle(el);
    const top = $(el, '.top');
    expect(top.textContent).not.toContain(DEF.title);
    expect(top.textContent).toContain('Tutorial');
    expect($(el, '[data-testid="coach-name"]').textContent?.trim()).toBe(DEF.title);
  });
});

describe('W2: the Pipeline disclosures show a marker that turns when open', () => {
  it('Keyboard has a toggle that reports aria-expanded; Rejected is a column now, not a disclosure (pipeline-rejected-column-and-cards)', async () => {
    await import('../src/stages/pipeline/hud-stage-pipeline');
    const { fakeFetch, deep, until } = await import('./fake-fetch');
    fakeFetch({ 'GET /api/applications': () => [{ id: 'a1', job: 'Acme Engineer', slug: 'a1', status: 'applied', notes: '', created_ms: 1, updated_ms: 1, builds: 1, downloads: 0, last_download_ms: null, jd_file: '', pdf: '', tex: '', report: { match_pct: 80, source: null }, events: [] }] });
    const el = document.createElement('hud-stage-pipeline') as HTMLElement & { updateComplete: Promise<boolean> };
    document.body.append(el);
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="pipeline-keys"]')).not.toBeNull());
    // Keyboard: an icon button that reports aria-expanded (the shared .btn[aria-expanded] style).
    expect(deep(el.shadowRoot!, '[data-testid="pipeline-keys"]')!.getAttribute('aria-expanded')).toBe('false');
    // Rejected: a board column (no disclosure left to open).
    expect(deep(el.shadowRoot!, '[data-testid="col-rejected"]')!.tagName).toBe('SECTION');
    expect(deep(el.shadowRoot!, 'details')).toBeNull();
    el.remove();
  });
});

describe('X2 follow-up: a control under its own panel\'s sticky header is scrolled clear', () => {
  it('when something other than Activity or a message is on the control, it is scrolled to the middle once per step', async () => {
    const el = await coach();
    const target = document.querySelector<HTMLElement>('[data-tutorial="r10-b"]')!;
    const scrolled = vi.mocked(scrollIntoScroller);
    scrolled.mockClear();
    const prev = coverCheck.blocked;
    coverCheck.blocked = () => true;
    try {
      await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
      el.refresh();
      el.refresh();
      await settle(el);
      el.refresh();
      expect(scrolled).toHaveBeenCalledTimes(1);
      expect(scrolled.mock.calls[0]![0]).toBe(target);
    } finally {
      coverCheck.blocked = prev;
    }
  });
});

describe('X2 follow-up: the card itself never counts as on the control', () => {
  it('a hit inside the coach mark (centred before it is placed) is not "blocked"', () => {
    const target = document.querySelector<HTMLElement>('[data-tutorial="r10-b"]')!;
    const host = document.createElement('div');
    const inner = document.createElement('span');
    host.append(inner);
    document.body.append(host);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 40, bottom: 40, width: 40, height: 40, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => inner;
    expect(coverCheck.blocked(target)).toBe(true);
    expect(coverCheck.blocked(target, host)).toBe(false);
  });
});

describe('X2 follow-up: only something of the control\'s own panel is scrolled for', () => {
  const box = (w: number) => ({ left: 0, top: 0, right: w, bottom: w, width: w, height: w, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;

  it('a visually hidden control (under 16 px, a file input behind its label) is never "blocked"', () => {
    const target = document.querySelector<HTMLElement>('[data-tutorial="r10-b"]')!;
    const other = document.createElement('span');
    document.body.append(other);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(box(1));
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => other;
    expect(coverCheck.blocked(target)).toBe(false);
  });

  it('a hit in another component (another shadow root) is not "blocked"', () => {
    const target = document.querySelector<HTMLElement>('[data-tutorial="r10-b"]')!;
    const host = document.createElement('div');
    const inner = document.createElement('span');
    host.attachShadow({ mode: 'open' }).append(inner);
    document.body.append(host);
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(box(40));
    (document as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => host;
    (host.shadowRoot as unknown as { elementFromPoint: () => Element }).elementFromPoint = () => inner;
    expect(coverCheck.blocked(target)).toBe(false);
  });
});

describe('Round-10 follow-up: a Shoelace dialog that returns focus late does not take it from the card', () => {
  it('after sl-after-hide hands focus to its opener, the card control that had focus gets it back', async () => {
    const el = await coach();
    const dlg = document.createElement('sl-dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    el.refresh();
    await settle(el);
    expect(el.parentElement).toBe(dlg);
    dlg.removeAttribute('open');
    el.refresh();
    await settle(el);
    expect(el.parentElement).toBe(document.body);
    // The learner tabs to Show me in the card; then the dialog's hide ends and focuses its opener.
    $(el, '[data-testid="coach-show"]').focus();
    dlg.dispatchEvent(new CustomEvent('sl-after-hide'));
    document.getElementById('trigger')!.focus();
    await new Promise((r) => setTimeout(r, 50));
    expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('coach-show');
  });
});

describe('Round-10 follow-up: the control that had focus when the card left a dialog gets it back', () => {
  it('Done (or any card control) focused as the dialog closes is focused again after the dialog returns focus', async () => {
    const el = await coach();
    const dlg = document.createElement('sl-dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    await tutorialRunner.startDef(DEF, { trigger: document.getElementById('trigger') });
    el.refresh();
    await settle(el);
    expect(el.parentElement).toBe(dlg);
    $(el, '[data-testid="coach-skip"]').focus();
    dlg.removeAttribute('open');
    el.refresh();
    await settle(el);
    document.getElementById('trigger')!.focus();
    dlg.dispatchEvent(new CustomEvent('sl-after-hide'));
    await new Promise((r) => setTimeout(r, 50));
    expect(el.shadowRoot!.activeElement?.getAttribute('data-testid')).toBe('coach-skip');
  });
});
