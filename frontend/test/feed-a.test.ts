// p4 T4a: the jobs feed's pure models (keyboard model, one-line why, windowing, the inline
// Preferences change summary), the bell's day groups and the kit drawer (`hud-drawer`).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changeOf, changeText, feedLimit, feedMove, FEED_PAGE, FEED_ALL_UNDER, whyLine } from '../src/stages/jobs/feed-model';
import type { JobListing } from '../src/stages/jobs/jobs-model';
import { groupByDay, type BellItem } from '../src/shell/bell-model';
import '../src/components/hud-drawer';
import type { HudDrawer } from '../src/components/hud-drawer';
import { $, mount, settle } from './helpers';

describe('feed keyboard model (j and k move between items)', () => {
  it('j moves down and k moves up, clamped at both ends', () => {
    expect(feedMove('j', 0, 3)).toBe(1);
    expect(feedMove('j', 2, 3)).toBe(2);
    expect(feedMove('k', 2, 3)).toBe(1);
    expect(feedMove('k', 0, 3)).toBe(0);
  });

  it('from outside the feed, j and k both start at the first item', () => {
    expect(feedMove('j', -1, 3)).toBe(0);
    expect(feedMove('k', -1, 3)).toBe(0);
  });

  it('other keys, modifiers and an empty feed do nothing', () => {
    expect(feedMove('x', 0, 3)).toBeNull();
    expect(feedMove('Enter', 0, 3)).toBeNull();
    expect(feedMove('J', 0, 3)).toBeNull();
    expect(feedMove('j', -1, 0)).toBeNull();
  });
});

describe('feed window (rendered in pages above 100 items)', () => {
  it('renders everything up to 100 items', () => {
    expect(FEED_ALL_UNDER).toBe(100);
    expect(feedLimit(0, 0)).toBe(0);
    expect(feedLimit(100, 0)).toBe(100);
  });

  it('above 100 renders one page first, then what was asked for, never more than the total', () => {
    expect(feedLimit(101, 0)).toBe(FEED_PAGE);
    expect(feedLimit(240, FEED_PAGE * 2)).toBe(FEED_PAGE * 2);
    expect(feedLimit(120, 500)).toBe(120);
  });
});

const L = (id: string, extra: Partial<JobListing> = {}): JobListing => ({ id, title: `T${id}`, company: `C${id}`, fit: 50, ...extra });

describe('the one-line why on a feed item', () => {
  it('names the top two features, the matched skills and the gaps that are not added to the resume', () => {
    const l = L('a', {
      matched: ['React', 'TypeScript'],
      explanation: {
        score: 81,
        semantic: 0.4,
        features: [
          { label: 'skill coverage', value: 0.9, points: 30 },
          { label: 'title similarity', value: 0.8, points: 20 },
          { label: 'recency', value: 1, points: 5 },
        ],
        matched: ['React', 'TypeScript', 'Playwright', 'Node.js'],
        gaps: ['Kubernetes'],
      },
    });
    expect(whyLine(l)).toBe('Mostly skill coverage and title similarity · You match React, TypeScript, Playwright +1 · Gap: Kubernetes (not added to your resume)');
  });

  it('a learned ranking says so; no gaps and no match are left out', () => {
    const l = L('b', { explanation: { score: 60, semantic: 0.2, ranking: 'learned', features: [{ label: 'recency', value: 1, points: 0.5 }], matched: [], gaps: [] } });
    expect(whyLine(l)).toBe('Learned ranking leans on recency');
  });

  it('several gaps are counted; without an explanation only the listing skills are named', () => {
    const l = L('c', { explanation: { score: 50, semantic: 0, features: [], gaps: ['Go', 'Kafka', 'gRPC'] } });
    expect(whyLine(l)).toBe('Gaps: Go, Kafka +1 (not added to your resume)');
    expect(whyLine(L('d', { matched: ['React'] }))).toBe('You match React');
    expect(whyLine(L('e'))).toBe('');
  });
});

describe('inline Preferences: what a save changed in the current results', () => {
  it('counts listings now hidden, back in the results, moved up and moved down', () => {
    const before = { results: ['a', 'b', 'c', 'd', 'e'], hidden: ['x'] };
    // b and d are now hidden; x is back; e jumped above c (relative order of the kept ones).
    const after = { results: ['a', 'x', 'e', 'c'], hidden: ['b', 'd'] };
    const c = changeOf(before, after);
    expect(c).toEqual({ hidden: 2, back: 1, up: 1, down: 1 });
    expect(changeText(c)).toBe('2 now hidden, 1 back in the results, 1 moved up, 1 moved down');
  });

  it('listings below a hidden one do not count as moved up', () => {
    const c = changeOf({ results: ['a', 'b', 'c'], hidden: [] }, { results: ['b', 'c'], hidden: ['a'] });
    expect(c).toEqual({ hidden: 1, back: 0, up: 0, down: 0 });
    expect(changeText(c)).toBe('1 now hidden');
  });

  it('the plan example and no change', () => {
    expect(changeText({ hidden: 3, back: 0, up: 2, down: 0 })).toBe('3 now hidden, 2 moved up');
    expect(changeText(changeOf({ results: ['a'], hidden: [] }, { results: ['a'], hidden: [] }))).toBe('No change to these results');
  });
});

describe('notifications grouped by day', () => {
  const NOW = new Date(2026, 11, 6, 9, 0, 0).getTime(); // local time, 09:00
  const n = (id: number, created: Date): BellItem => ({ id, read: false, count: 1, query: 'q', created_ms: created.getTime(), run_id: id, top: null });

  it('Today, Yesterday and Earlier by the local calendar day, newest first inside each, empty groups left out', () => {
    const items = [n(5, new Date(2026, 11, 6, 8, 59)), n(4, new Date(2026, 11, 6, 0, 1)), n(3, new Date(2026, 11, 5, 23, 59)), n(2, new Date(2026, 11, 5, 0, 0)), n(1, new Date(2026, 10, 30, 12, 0))];
    const g = groupByDay(items, NOW);
    expect(g.map((x) => x.label)).toEqual(['Today', 'Yesterday', 'Earlier']);
    expect(g.map((x) => x.items.map((i) => i.id))).toEqual([[5, 4], [3, 2], [1]]);
    expect(groupByDay([n(1, new Date(2026, 10, 30))], NOW).map((x) => x.label)).toEqual(['Earlier']);
    expect(groupByDay([], NOW)).toEqual([]);
  });
});

describe('hud-drawer (kit): a modal side panel', () => {
  beforeEach(() => {
    // happy-dom: make sure the modal API exists even if not implemented.
    const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal?: () => void };
    if (!proto.showModal) proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  async function drawer() {
    const el = await mount<HudDrawer>('<hud-drawer label="Preferences"><button id="a">A</button><button id="b">B</button></hud-drawer>');
    const close = vi.fn();
    el.addEventListener('hud-drawer-close', close);
    el.open = true;
    await settle(el);
    return { el, close, dialog: $(el, 'dialog') as HTMLDialogElement };
  }

  it('opens as a labelled modal dialog with a named Close button', async () => {
    const { dialog, el } = await drawer();
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect($(el, `#${dialog.getAttribute('aria-labelledby')}`).textContent).toContain('Preferences');
    expect($(el, '[data-testid="drawer-close"]').getAttribute('aria-label')).toBe('Close Preferences');
  });

  it('Escape and Close ask the host to close (the host owns open and focus)', async () => {
    const { el, close, dialog } = await drawer();
    const cancel = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    $(el, '[data-testid="drawer-close"]').click();
    expect(close).toHaveBeenCalledTimes(2);
    el.open = false;
    await settle(el);
    expect(dialog.hasAttribute('open')).toBe(false);
  });

  it('a press that starts inside and is released over the backdrop (a text selection or slider drag) does not close it', async () => {
    const { el, close, dialog } = await drawer();
    const a = el.querySelector<HTMLButtonElement>('#a')!;
    a.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true }));
    // Chrome dispatches the click on the common ancestor: the dialog itself.
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(close).not.toHaveBeenCalled();
  });

  it('a press and release both on the backdrop closes it, with reason "backdrop"', async () => {
    const { close, dialog } = await drawer();
    dialog.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, composed: true }));
    dialog.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    expect(close).toHaveBeenCalledTimes(1);
    expect((close.mock.calls[0]![0] as CustomEvent).detail.reason).toBe('backdrop');
  });

  it('traps Tab: from the last slotted control to Close, and Shift+Tab from Close to the last', async () => {
    const { el } = await drawer();
    const b = el.querySelector<HTMLButtonElement>('#b')!;
    const x = $(el, '[data-testid="drawer-close"]');
    b.focus();
    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, composed: true, cancelable: true });
    b.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(el.shadowRoot!.activeElement).toBe(x);
    const back = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, composed: true, cancelable: true });
    x.dispatchEvent(back);
    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(b);
  });
});
