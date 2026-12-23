// Round 13, G10: a demo answer cancelled because the tutorial ended (sandbox.ts throws
// ApiError{kind:'aborted'}) is not the button's own Cancel. The button must settle back to idle:
// no stuck "Exporting… Ns", no aria-busy, no running timer.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/api';
import { HudBusyButton } from '../src/components/hud-busy-button';
import '../src/components/hud-busy-button';
import { BusyController } from '../src/components/busy-controller';

afterEach(() => {
  document.body.innerHTML = '';
  vi.useRealTimers();
});

const ended = () => new ApiError({ status: 0, kind: 'aborted', message: 'Cancelled: the tutorial ended' });

async function mount(action: (s: AbortSignal) => Promise<unknown>): Promise<HudBusyButton> {
  const el = document.createElement('hud-busy-button') as HudBusyButton;
  el.label = 'Export my data';
  el.cancellable = true;
  el.action = action;
  document.body.append(el);
  await el.updateComplete;
  return el;
}

const main = (el: HudBusyButton) => el.shadowRoot!.querySelector<HTMLButtonElement>('button.main')!;

describe('hud-busy-button: an abort it did not ask for', () => {
  it('settles to idle when the sandbox ends under a demo answer', async () => {
    const clear = vi.spyOn(globalThis, 'clearInterval');
    let reject!: (e: unknown) => void;
    const el = await mount(() => new Promise((_, r) => (reject = r)));
    const errors: Event[] = [];
    el.addEventListener('hud-error', (e) => errors.push(e));
    const run = el.run();
    await el.updateComplete;
    expect(el.busy).toBe(true);
    expect(main(el).getAttribute('aria-busy')).toBe('true');

    reject(ended());
    await run;
    await el.updateComplete;

    expect(el.busy).toBe(false);
    expect(main(el).getAttribute('aria-busy')).toBe('false');
    expect(main(el).textContent).toContain('Export my data');
    expect(el.shadowRoot!.querySelector('.cancel')).toBeNull();
    expect(el.shadowRoot!.querySelector('[role="timer"]')).toBeNull();
    // Not a failure: no inline error and no hud-error.
    expect(el.shadowRoot!.querySelector('.error')).toBeNull();
    expect(errors).toHaveLength(0);
    expect(clear).toHaveBeenCalled();
    clear.mockRestore();
  });

  it('runs again after such a cancel (one activation is not lost)', async () => {
    let calls = 0;
    const el = await mount(async () => {
      calls++;
      if (calls === 1) throw ended();
      return 'ok';
    });
    await el.run();
    await el.run();
    expect(calls).toBe(2);
    expect(el.busy).toBe(false);
  });

  it('a DOMException AbortError from below also settles', async () => {
    const el = await mount(async () => {
      throw new DOMException('gone', 'AbortError');
    });
    await el.run();
    await el.updateComplete;
    expect(el.busy).toBe(false);
  });

  it("its own Cancel still reports 'Cancelled.' and stays idle", async () => {
    const el = await mount((s) => new Promise((_, r) => s.addEventListener('abort', () => r(ended()))));
    const run = el.run();
    await el.updateComplete;
    el.cancel();
    await run;
    await el.updateComplete;
    expect(el.busy).toBe(false);
    expect(el.shadowRoot!.querySelector('.note')?.textContent).toBe('Cancelled.');
  });
});

describe('BusyController (stages: letters, outreach polish, inbox): the same cancel from below', () => {
  it('settles: not busy, no error, timer cleared', async () => {
    const host = { addController: () => {}, removeController: () => {}, requestUpdate: vi.fn(), updateComplete: Promise.resolve(true) };
    const b = new BusyController(host as never, 'Polish with Claude');
    const clear = vi.spyOn(globalThis, 'clearInterval');
    const out = await b.attempt(async () => {
      throw ended();
    });
    expect(out).toEqual({ ok: false, aborted: true });
    expect(b.busy).toBe(false);
    expect(b.error).toBe('');
    expect(clear).toHaveBeenCalled();
    clear.mockRestore();
  });
});
