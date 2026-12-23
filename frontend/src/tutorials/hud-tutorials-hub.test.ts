import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deep, deepAll, fakeFetch, until } from '../../test/fake-fetch';
import { PLANNED, TUTORIALS } from './catalogue';
import { progressStore } from './progress';
import { statusLabel } from './status';
import './hud-tutorials-hub';
import type { HudTutorialsHub } from './hud-tutorials-hub';

const TOTAL = TUTORIALS.length + PLANNED.length;
const sr = () => document.getElementById('sr-status')?.textContent ?? '';

async function mount(): Promise<HudTutorialsHub> {
  const hub = document.createElement('hud-tutorials-hub');
  document.body.append(hub);
  hub.open = true;
  await hub.updateComplete;
  return hub;
}
const root = (hub: HudTutorialsHub) => hub.shadowRoot!;

beforeEach(() => {
  progressStore.reset();
  document.body.innerHTML = '<div id="sr-status" role="status" aria-live="polite"></div>';
});
afterEach(() => {
  document.body.innerHTML = '';
  progressStore.reset();
});

describe('hub load error (round 12, a0-2, a0-7)', () => {
  it('shows friendly copy, no raw server error, and no bare "Unknown" status', async () => {
    fakeFetch({ 'GET /api/tutorials/progress': () => ({ status: 500, body: { error: 'tutorials store: boom' } }) });
    const hub = await mount();
    await until(() => expect(deep(root(hub), 'hud-error')).toBeTruthy());
    const err = deep(root(hub), 'hud-error')!;
    expect(err.getAttribute('message') ?? '').not.toMatch(/boom/);
    expect(err.getAttribute('message') ?? '').toMatch(/\S/);
    const chips = deepAll(root(hub), '[data-testid="tut-status"]');
    for (const c of chips) expect(c.textContent?.trim()).not.toBe('Unknown');
    expect(statusLabel(TUTORIALS[0]!)).toBe('Status unavailable');
  });

  it('a successful Retry focuses the filter and announces the progress', async () => {
    const f = fakeFetch({ 'GET /api/tutorials/progress': () => ({ status: 500, body: { error: 'boom' } }) });
    const hub = await mount();
    await until(() => expect(deep(root(hub), 'hud-error')).toBeTruthy());
    const err = deep(root(hub), 'hud-error')!;
    await (err as unknown as { updateComplete: Promise<unknown> }).updateComplete;
    const retry = deep<HTMLButtonElement>(err.shadowRoot!, 'button.retry')!;
    retry.focus();
    f.set('GET /api/tutorials/progress', () => ({ v: 1, progress: {}, nudges: [] }));
    retry.click();
    await until(() => expect(progressStore.state.get().loaded).toBe(true));
    await until(() => expect((root(hub).activeElement as HTMLElement | null)?.id).toBe('tut-filter'));
    await until(() => expect(sr()).toBe(`Progress loaded, 0 of ${TOTAL} done`));
  });
});

describe('hub filter count (round 12, a0-3)', () => {
  it('a polite status says how many tutorials the filter shows, apart from "n of m done"', async () => {
    fakeFetch({ 'GET /api/tutorials/progress': () => ({ v: 1, progress: {}, nudges: [] }) });
    const hub = await mount();
    await until(() => expect(progressStore.state.get().loaded).toBe(true));
    const input = deep<HTMLInputElement>(root(hub), '#tut-filter')!;
    input.value = 'jobs';
    input.dispatchEvent(new Event('sl-input')); // an sl-input since polish G9
    await hub.updateComplete;
    const shown = deepAll(root(hub), '[data-testid="tut-row"]').length;
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(TOTAL);
    const st = deep(root(hub), '[data-testid="tut-shown"]')!;
    expect(st.getAttribute('role')).toBe('status');
    expect(st.textContent?.trim()).toBe(`Showing ${shown} of ${TOTAL} tutorials`);
    expect(deep(root(hub), '[data-testid="tut-count"]')!.textContent?.trim()).toBe(`0 of ${TOTAL} done`);
  });
});

describe('hub Done chip (round 12, a0-8)', () => {
  it('the check mark is hidden from screen readers', async () => {
    const id = TUTORIALS[0]!.id;
    fakeFetch({ 'GET /api/tutorials/progress': () => ({ v: 1, progress: { [id]: { status: 'done', step: 0 } }, nudges: [] }) });
    const hub = await mount();
    await until(() => expect(progressStore.state.get().loaded).toBe(true));
    await hub.updateComplete;
    const chip = deep(root(hub), `[data-id="${id}"] [data-testid="tut-status"]`)!;
    const glyph = chip.querySelector('[aria-hidden="true"]');
    expect(glyph?.textContent).toContain('✓');
    const spoken = [...chip.childNodes].filter((n) => n.nodeType !== Node.COMMENT_NODE && !(n instanceof Element && n.getAttribute('aria-hidden') === 'true')).map((n) => n.textContent).join('').trim();
    expect(spoken).toBe('Done');
  });
});
