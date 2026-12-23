import { afterEach, describe, expect, it } from 'vitest';
import { matchTier, rank } from '../src/palette/fuzzy';
import {
  GROUPS,
  arrange,
  isPaletteShortcut,
  moveActive,
  paletteKey,
  pushRecent,
  recentIds,
  resetRecent,
  resultsText,
  searchJobsItem,
  type PaletteItem,
} from '../src/palette/palette-model';

const item = (id: string, group: PaletteItem['group'], title: string): PaletteItem => ({ id, group, title, run: () => undefined });

describe('palette fuzzy match (p4 T4b)', () => {
  it('tiers: prefix (3) before substring (2) before fuzzy subsequence (1); no match is null; case-insensitive', () => {
    expect(matchTier('inb', 'Inbox')).toBe(3);
    expect(matchTier('box', 'Inbox')).toBe(2);
    expect(matchTier('ibx', 'Inbox')).toBe(1);
    expect(matchTier('xyz', 'Inbox')).toBeNull();
    expect(matchTier('INB', 'inbox')).toBe(3);
    // A word start counts as a prefix ("eng" in "Nova Labs Analytics Engineer").
    expect(matchTier('eng', 'Nova Labs Analytics Engineer')).toBe(3);
  });

  it('rank orders by tier and keeps the input order inside a tier (stable ties)', () => {
    const xs = ['Inbox', 'Big inbox', 'Interview', 'Ink box', 'Settings'];
    expect(rank(xs, 'inb', (s) => s)).toEqual(['Inbox', 'Big inbox', 'Ink box']);
    expect(rank(xs, 'in', (s) => s)).toEqual(['Inbox', 'Big inbox', 'Interview', 'Ink box', 'Settings']);
    // An empty query keeps everything in order.
    expect(rank(xs, '  ', (s) => s)).toEqual(xs);
  });
});

describe('palette keyboard model (p4 T4b)', () => {
  it('arrows wrap; Home and End jump; nothing to move in an empty list', () => {
    expect(moveActive(0, 5, 'ArrowDown')).toBe(1);
    expect(moveActive(4, 5, 'ArrowDown')).toBe(0);
    expect(moveActive(0, 5, 'ArrowUp')).toBe(4);
    expect(moveActive(2, 5, 'Home')).toBe(0);
    expect(moveActive(2, 5, 'End')).toBe(4);
    expect(moveActive(0, 0, 'ArrowDown')).toBe(-1);
  });

  it('paletteKey maps keys to effects: move, run (Enter on an item), close (Esc); other keys type', () => {
    expect(paletteKey('ArrowDown', 0, 3)).toEqual({ kind: 'move', active: 1 });
    expect(paletteKey('End', 0, 3)).toEqual({ kind: 'move', active: 2 });
    expect(paletteKey('Enter', 1, 3)).toEqual({ kind: 'run', index: 1 });
    expect(paletteKey('Enter', -1, 0)).toEqual({ kind: 'none' });
    expect(paletteKey('Escape', 1, 3)).toEqual({ kind: 'close' });
    expect(paletteKey('a', 1, 3)).toEqual({ kind: 'none' });
  });

  it('⌘K and Ctrl+K open it (not with Shift or Alt, not other keys)', () => {
    const k = (init: KeyboardEventInit) => new KeyboardEvent('keydown', init);
    expect(isPaletteShortcut(k({ key: 'k', metaKey: true }))).toBe(true);
    expect(isPaletteShortcut(k({ key: 'k', ctrlKey: true }))).toBe(true);
    expect(isPaletteShortcut(k({ key: 'K', ctrlKey: true }))).toBe(true);
    expect(isPaletteShortcut(k({ key: 'k' }))).toBe(false);
    expect(isPaletteShortcut(k({ key: 'k', ctrlKey: true, shiftKey: true }))).toBe(false);
    expect(isPaletteShortcut(k({ key: 'k', metaKey: true, altKey: true }))).toBe(false);
    expect(isPaletteShortcut(k({ key: 'j', metaKey: true }))).toBe(false);
  });

  it('results are announced as a count', () => {
    expect(resultsText(0)).toBe('No results');
    expect(resultsText(1)).toBe('1 result');
    expect(resultsText(5)).toBe('5 results');
  });
});

describe('palette items (p4 T4b)', () => {
  afterEach(() => resetRecent());

  const items = [
    item('go:jobs', 'Go to', 'Jobs'),
    item('go:inbox', 'Go to', 'Inbox'),
    item('act:send', 'Actions', 'Send email…'),
    item('res:novalabs', 'Resumes', 'Nova Labs Analytics Engineer'),
    item('set:prefs', 'Settings', 'Preferences'),
  ];

  it('the groups are Go to, Actions, Tutorials, Resumes, Jobs, Saved searches, Settings', () => {
    expect([...GROUPS]).toEqual(['Go to', 'Actions', 'Tutorials', 'Resumes', 'Jobs', 'Saved searches', 'Settings']);
  });

  it('with no query: recent items first (most recent first), then the groups in order', () => {
    pushRecent('set:prefs');
    pushRecent('res:novalabs');
    expect(recentIds()).toEqual(['res:novalabs', 'set:prefs']);
    const out = arrange(items, '');
    expect(out.map((i) => i.id)).toEqual(['res:novalabs', 'set:prefs', 'go:jobs', 'go:inbox', 'act:send']);
    expect(out[0]!.recent).toBe(true);
    expect(out[2]!.recent).toBeFalsy();
  });

  it('recent ids are unique and capped at 5 (memory only)', () => {
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'b']) pushRecent(id);
    expect(recentIds()).toEqual(['b', 'f', 'e', 'd', 'c']);
  });

  it('a query ranks by tier, then by recency, then by group order; Search jobs for "<query>" is always last', () => {
    pushRecent('go:inbox');
    const out = arrange(items, 'in');
    // "Inbox" is a prefix match (recent too); "Engineer" holds "in" (substring); the rest do not match.
    expect(out.map((i) => i.id)).toEqual(['go:inbox', 'res:novalabs', 'search-jobs']);
    expect(out.at(-1)!.title).toBe("Search jobs for 'in'");
    expect(arrange(items, 'zzz').map((i) => i.id)).toEqual(['search-jobs']);
  });

  it('searchJobsItem trims and caps the query it shows (the Jobs field allows 200 characters)', () => {
    const it2 = searchJobsItem('  rust  ', () => undefined);
    expect(it2.title).toBe("Search jobs for 'rust'");
    expect(it2.group).toBe('Jobs');
    expect(searchJobsItem('x'.repeat(300), () => undefined).query).toHaveLength(200);
  });
});

describe('palette actions cannot bypass a confirm (p4 T4b security)', () => {
  it('every stage action presses the button that ARMS a confirm, never a *-confirm button itself', async () => {
    const { STAGE_ACTIONS } = await import('../src/palette/palette-actions');
    const send = STAGE_ACTIONS.find((a) => a.id === 'act:send-email')!;
    const approve = STAGE_ACTIONS.find((a) => a.id === 'act:approve-letter')!;
    expect(send.selector).toBe('[data-testid="draft-send"]');
    expect(approve.selector).toBe('[data-testid="letter-approve"]');
    for (const a of STAGE_ACTIONS) expect(a.selector, a.id).not.toMatch(/confirm/);
    expect(send.title).toMatch(/…$/);
    expect(approve.title).toMatch(/…$/);
  });
});

describe('palette: Pipeline columns are Go to items (p4 T4b)', () => {
  it('"inter" ranks "Pipeline: Interview" first; every board column has an item', async () => {
    const { staticItems } = await import('../src/palette/palette-actions');
    const items = staticItems();
    for (const c of ['Generated', 'Applied', 'Interview', 'Offer', 'Rejected']) {
      expect(items.find((i) => i.title === `Pipeline: ${c}`)?.group, c).toBe('Go to');
    }
    expect(arrange(items, 'inter')[0]!.title).toBe('Pipeline: Interview');
  });
});
