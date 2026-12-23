import { describe, expect, it } from 'vitest';
import type { Application, AppStatus } from '../src/api';
import {
  COLUMNS,
  COLUMN_LABEL,
  EMPTY_HINT,
  applyStatus,
  cardName,
  cardOf,
  groupCards,
  kanbanKey,
  moveText,
  neighbour,
  pickupText,
  relAge,
  type KanbanState,
} from '../src/stages/pipeline/pipeline-model';

const app = (id: string, status: AppStatus, extra: Partial<Application> = {}): Application =>
  ({
    id,
    job: `Job ${id}`,
    slug: id,
    status,
    notes: '',
    created_ms: 1,
    updated_ms: 1,
    builds: 1,
    downloads: 0,
    last_download_ms: null,
    jd_file: '',
    pdf: '',
    tex: '',
    report: { match_pct: 80, source: null } as unknown as Application['report'],
    events: [],
    ...extra,
  }) as Application;

describe('pipeline columns (p4 T4b)', () => {
  it('are Generated → Applied → Interview → Offer, then Rejected, each labelled with an empty hint', () => {
    expect([...COLUMNS]).toEqual(['generated', 'applied', 'interview', 'offer', 'rejected']);
    expect(COLUMNS.map((c) => COLUMN_LABEL[c])).toEqual(['Generated', 'Applied', 'Interview', 'Offer', 'Rejected']);
    for (const c of COLUMNS) expect(EMPTY_HINT[c].length, c).toBeGreaterThan(10);
    // An empty column says what moves a card there.
    expect(EMPTY_HINT.generated).toMatch(/build/i);
    expect(EMPTY_HINT.interview).toMatch(/reply|move/i);
  });

  it('groupCards puts each application in its column, newest change first, and leaves archived out', () => {
    const g = groupCards([
      app('a', 'applied', { updated_ms: 10 }),
      app('b', 'applied', { updated_ms: 30 }),
      app('c', 'generated'),
      app('d', 'archived'),
      app('e', 'rejected'),
    ]);
    expect(g.applied.map((c) => c.id)).toEqual(['b', 'a']);
    expect(g.generated.map((c) => c.id)).toEqual(['c']);
    expect(g.rejected.map((c) => c.id)).toEqual(['e']);
    expect(g.interview).toEqual([]);
    expect(g.offer).toEqual([]);
    expect(Object.values(g).flat().some((c) => c.id === 'd')).toBe(false);
  });

  it('a card shows the title, the company (from the listing, when known), the ATS score and the age', () => {
    const now = 10 * 86_400_000;
    const c = cardOf(
      app('novalabs', 'applied', {
        job: 'Nova Labs Analytics Engineer',
        updated_ms: now - 3 * 3_600_000,
        report: { match_pct: 87.4, source: { url: 'https://x', title: 'Software Engineer', company: 'Nova Labs', quality: 1, strategy: 'jsonld', checks: [] } } as unknown as Application['report'],
      }),
      now,
    );
    expect(c).toMatchObject({ id: 'novalabs', title: 'Nova Labs Analytics Engineer', company: 'Nova Labs', ats: 87, age: '3h ago', column: 'applied' });
    // No listing: no company (never invented).
    expect(cardOf(app('x', 'generated'), now).company).toBe('');
  });

  it('applyStatus changes one application immutably (the optimistic move and its rollback)', () => {
    const xs = [app('a', 'applied'), app('b', 'generated')];
    const moved = applyStatus(xs, 'a', 'interview');
    expect(moved.map((a) => a.status)).toEqual(['interview', 'generated']);
    expect(xs[0]!.status).toBe('applied');
    expect(applyStatus(moved, 'a', 'applied').map((a) => a.status)).toEqual(['applied', 'generated']);
  });

  it('announcements name the card and the column', () => {
    expect(moveText('Nova Labs Analytics Engineer', 'interview')).toBe('Moved Nova Labs Analytics Engineer to Interview');
    expect(pickupText('Nova Labs Analytics Engineer', 'applied')).toMatch(/^Picked up Nova Labs Analytics Engineer in Applied\..*arrow.*Enter.*Escape/);
  });
});

describe('kanban keyboard state machine (p4 T4b)', () => {
  const idle: KanbanState = { mode: 'idle' };
  const card = { id: 'a', column: 'applied' as const };

  it('Space picks up, the arrows choose a column (clamped, no wrap), Enter drops', () => {
    let r = kanbanKey(idle, ' ', card);
    expect(r.effect).toEqual({ kind: 'pickup' });
    expect(r.state).toEqual({ mode: 'carrying', id: 'a', from: 'applied', to: 'applied' });
    r = kanbanKey(r.state, 'ArrowRight', card);
    expect(r.effect).toEqual({ kind: 'hover', to: 'interview' });
    r = kanbanKey(r.state, 'ArrowRight', card);
    r = kanbanKey(r.state, 'ArrowRight', card);
    expect(r.state).toMatchObject({ to: 'rejected' });
    expect(r.effect).toEqual({ kind: 'hover', to: 'rejected' });
    // Clamped at the last column: nothing changes.
    r = kanbanKey(r.state, 'ArrowRight', card);
    expect(r.state).toMatchObject({ to: 'rejected' });
    expect(r.effect).toEqual({ kind: 'none' });
    r = kanbanKey(r.state, 'ArrowLeft', card);
    expect(r.state).toMatchObject({ to: 'offer' });
    r = kanbanKey(r.state, 'Enter', card);
    expect(r.effect).toEqual({ kind: 'drop', id: 'a', from: 'applied', to: 'offer' });
    expect(r.state).toEqual(idle);
  });

  it('ArrowLeft stops at Generated', () => {
    let r = kanbanKey(idle, ' ', { id: 'g', column: 'generated' });
    r = kanbanKey(r.state, 'ArrowLeft', { id: 'g', column: 'generated' });
    expect(r.state).toMatchObject({ to: 'generated' });
    expect(r.effect).toEqual({ kind: 'none' });
  });

  it('Escape cancels; dropping on the column it came from is a cancel, not a move', () => {
    let r = kanbanKey(idle, ' ', card);
    r = kanbanKey(r.state, 'ArrowRight', card);
    r = kanbanKey(r.state, 'Escape', card);
    expect(r.effect).toEqual({ kind: 'cancel' });
    expect(r.state).toEqual(idle);
    r = kanbanKey(kanbanKey(idle, ' ', card).state, 'Enter', card);
    expect(r.effect).toEqual({ kind: 'cancel' });
    // Space also drops while carrying (the same key that picked it up).
    r = kanbanKey(kanbanKey(kanbanKey(idle, ' ', card).state, 'ArrowRight', card).state, ' ', card);
    expect(r.effect).toEqual({ kind: 'drop', id: 'a', from: 'applied', to: 'interview' });
  });

  it('while idle, the arrows move focus (up/down in a column, left/right across columns); other keys do nothing', () => {
    expect(kanbanKey(idle, 'ArrowDown', card).effect).toEqual({ kind: 'focus', dx: 0, dy: 1 });
    expect(kanbanKey(idle, 'ArrowUp', card).effect).toEqual({ kind: 'focus', dx: 0, dy: -1 });
    expect(kanbanKey(idle, 'ArrowRight', card).effect).toEqual({ kind: 'focus', dx: 1, dy: 0 });
    expect(kanbanKey(idle, 'ArrowLeft', card).effect).toEqual({ kind: 'focus', dx: -1, dy: 0 });
    expect(kanbanKey(idle, 'Enter', card).effect).toEqual({ kind: 'none' });
    expect(kanbanKey(idle, 'Escape', card).effect).toEqual({ kind: 'none' });
    expect(kanbanKey(idle, 'x', card).effect).toEqual({ kind: 'none' });
  });

  it('keys on another card while one is carried do not move it (only the carried card responds)', () => {
    const carrying = kanbanKey(idle, ' ', card).state;
    const r = kanbanKey(carrying, 'ArrowRight', { id: 'other', column: 'generated' });
    expect(r.effect).toEqual({ kind: 'cancel' });
    expect(r.state).toEqual(idle);
  });
});

describe('pipeline-rejected-column-and-cards: Rejected is a column', () => {
  const idle: KanbanState = { mode: 'idle' };

  it('Rejected is the fifth board column, and its empty hint no longer says it is collapsed', () => {
    expect(COLUMNS.indexOf('rejected')).toBe(4);
    expect(EMPTY_HINT.rejected).not.toMatch(/collapsed/i);
  });

  it('a card carried from Offer reaches Rejected with →, and Enter drops it there', () => {
    const offer = { id: 'o', column: 'offer' as const };
    let r = kanbanKey(idle, ' ', offer);
    r = kanbanKey(r.state, 'ArrowRight', offer);
    expect(r.effect).toEqual({ kind: 'hover', to: 'rejected' });
    r = kanbanKey(r.state, 'Enter', offer);
    expect(r.effect).toEqual({ kind: 'drop', id: 'o', from: 'offer', to: 'rejected' });
  });

  it('arrow focus moves from Offer into Rejected (always on the board now) and back', () => {
    const g = groupCards([app('o', 'offer'), app('r1', 'rejected', { updated_ms: 5 }), app('r2', 'rejected', { updated_ms: 3 }), app('a', 'applied')]);
    expect(neighbour(g, { id: 'o', column: 'offer' }, 1, 0)?.id).toBe('r1');
    expect(neighbour(g, { id: 'r1', column: 'rejected' }, -1, 0)?.id).toBe('o');
    expect(neighbour(g, { id: 'r1', column: 'rejected' }, 0, 1)?.id).toBe('r2');
    // Empty columns are skipped; past the last column there is nothing.
    expect(neighbour(g, { id: 'a', column: 'applied' }, 1, 0)?.id).toBe('o');
    expect(neighbour(g, { id: 'r1', column: 'rejected' }, 1, 0)).toBeUndefined();
  });
});

describe('pipeline-rejected-column-and-cards: the card header and meta', () => {
  const now = Date.UTC(2026, 11, 10, 12);
  const withCompany = (job: string, company: string) =>
    app('x', 'applied', { job, report: { match_pct: 88, source: { url: 'https://x', title: '', company, quality: 1, strategy: 'jsonld', checks: [] } } as unknown as Application['report'] });

  it('the role leaves out the company prefix; the title stays the full job name', () => {
    const c = cardOf(withCompany('Globex Corporation International Principal Engineer, Growth Experimentation', 'Globex Corporation International'), now);
    expect(c.company).toBe('Globex Corporation International');
    expect(c.role).toBe('Principal Engineer, Growth Experimentation');
    expect(c.title).toBe('Globex Corporation International Principal Engineer, Growth Experimentation');
    // A separator after the company is dropped too; the match ignores case.
    expect(cardOf(withCompany('acme - Platform Engineer', 'Acme'), now).role).toBe('Platform Engineer');
  });

  it('the role is the whole job name when the company is unknown, not a prefix, or the whole name', () => {
    expect(cardOf(app('y', 'generated', { job: 'Staff Engineer (Web)' }), now).role).toBe('Staff Engineer (Web)');
    expect(cardOf(withCompany('Frontend Developer at Initech', 'Initech'), now).role).toBe('Frontend Developer at Initech');
    // "Acme" is not the start of the word "Acmeville".
    expect(cardOf(withCompany('Acmeville Engineer', 'Acme'), now).role).toBe('Acmeville Engineer');
    expect(cardOf(withCompany('Initech', 'Initech'), now).role).toBe('Initech');
  });

  it('no-hidden-text pipeline-3: the card name adds the company when the job name does not hold it', () => {
    const job = 'Principal Frontend Engineer, Design Systems, Accessibility and Web Performance for the Payments and Checkout Platform EU';
    const company = 'Northwind Quantum Logistics & Applied Robotics Research Laboratories International';
    expect(cardName(cardOf(withCompany(job, company), now))).toBe(`${job} · ${company}`);
    // Already in the job name (any case), or unknown: the job name alone.
    expect(cardName(cardOf(withCompany('Globex Corporation International Principal Engineer', 'Globex Corporation International'), now))).toBe('Globex Corporation International Principal Engineer');
    expect(cardName(cardOf(withCompany('Frontend Developer at initech', 'Initech'), now))).toBe('Frontend Developer at initech');
    expect(cardName(cardOf(app('y', 'generated', { job: 'Staff Engineer (Web)' }), now))).toBe('Staff Engineer (Web)');
  });

  it('the age is always relative: minutes, hours, days, weeks, then a short date', () => {
    const H = 3_600_000;
    const D = 24 * H;
    expect(relAge(now - 30_000, now)).toBe('just now');
    expect(relAge(now - 40 * 60_000, now)).toBe('40m ago');
    expect(relAge(now - 5 * H, now)).toBe('5h ago');
    expect(relAge(now - 3 * D, now)).toBe('3d ago');
    expect(relAge(now - 16 * D, now)).toBe('2w ago');
    expect(relAge(now - 200 * D, now)).toMatch(/\d/);
    expect(relAge(now - 200 * D, now)).not.toMatch(/ago/);
    expect(cardOf(app('z', 'applied', { updated_ms: now - 3 * D }), now).age).toBe('3d ago');
  });
});
