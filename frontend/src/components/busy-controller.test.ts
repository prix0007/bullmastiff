import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'lit';
import { ApiError } from '../api';
import { BusyController, busyButton } from './busy-controller';

/** A minimal ReactiveControllerHost. */
function host() {
  const h = { updates: 0, controllers: [] as unknown[], addController(c: unknown) { this.controllers.push(c); }, removeController() {}, requestUpdate() { this.updates++; }, updateComplete: Promise.resolve(true) };
  return h;
}

function draw(ctl: BusyController, opts: Partial<Parameters<typeof busyButton>[1]> = {}) {
  const box = document.createElement('div');
  document.body.append(box);
  const paint = () => render(busyButton(ctl, { testid: 'act', label: 'Send', onRun: () => undefined, ...opts }), box);
  paint();
  return { box, paint };
}

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
});
afterEach(() => {
  vi.useRealTimers();
});

describe('BusyController (the controller form of hud-busy-button, D4)', () => {
  it('is busy while the action runs, then idle with its result', async () => {
    const h = host();
    const ctl = new BusyController(h, 'Send');
    let resolve!: (v: string) => void;
    const p = ctl.run(() => new Promise<string>((r) => (resolve = r)));
    expect(ctl.busy).toBe(true);
    resolve('ok');
    await expect(p).resolves.toBe('ok');
    expect(ctl.busy).toBe(false);
    expect(ctl.error).toBe('');
    expect(h.updates).toBeGreaterThan(0);
  });

  it('acts once: a second run while busy does not call the action again', async () => {
    const ctl = new BusyController(host(), 'Send');
    const fn = vi.fn(() => new Promise((r) => setTimeout(r, 10)));
    const a = ctl.run(fn);
    const b = ctl.run(fn);
    await Promise.all([a, b]);
    expect(fn).toHaveBeenCalledTimes(1);
    await expect(b).resolves.toBeUndefined();
  });

  it('an error is kept for an inline alert, and retry runs the same action again', async () => {
    const ctl = new BusyController(host(), 'Send');
    const fn = vi.fn().mockRejectedValueOnce(new ApiError({ status: 0, kind: 'network', message: "Couldn't reach the HUD server" })).mockResolvedValueOnce(7);
    await expect(ctl.run(fn)).resolves.toBeUndefined();
    expect(ctl.error).toBe("Couldn't reach the HUD server");
    await expect(ctl.retry()).resolves.toBe(7);
    expect(ctl.error).toBe('');
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it('cancel aborts the signal, leaves a "Cancelled." note and resolves undefined', async () => {
    const ctl = new BusyController(host(), 'Check inbox now');
    let seen: AbortSignal | null = null;
    const p = ctl.run((signal) => {
      seen = signal;
      return new Promise((_r, reject) => signal.addEventListener('abort', () => reject(new DOMException('x', 'AbortError'))));
    });
    ctl.cancel();
    await expect(p).resolves.toBeUndefined();
    expect(seen!.aborted).toBe(true);
    expect(ctl.busy).toBe(false);
    expect(ctl.note).toBe('Cancelled.');
    expect(ctl.error).toBe('');
    expect(document.getElementById('sr-status')!.textContent).toContain('Check inbox now cancelled');
  });

  it('counts elapsed time while busy', async () => {
    vi.useFakeTimers();
    const ctl = new BusyController(host(), 'Polish');
    void ctl.run(() => new Promise(() => {}));
    vi.advanceTimersByTime(1600);
    expect(ctl.elapsedMs).toBeGreaterThanOrEqual(1000);
  });
});

describe('busyButton template', () => {
  it('carries a tutorial anchor when asked, and none otherwise (T3, T2c request)', () => {
    const ctl = new BusyController(host(), 'Add contact');
    const { box } = draw(ctl, { tutorial: 'outreach-contact-add' });
    expect(box.querySelector('button[data-testid="act"]')?.getAttribute('data-tutorial')).toBe('outreach-contact-add');
    const plain = draw(new BusyController(host(), 'Send'));
    expect(plain.box.querySelector('button[data-testid="act"]')?.hasAttribute('data-tutorial')).toBe(false);
  });

  it('renders a native button with the test id, aria-busy and the busy label', async () => {
    const ctl = new BusyController(host(), 'Send');
    void ctl.run(() => new Promise(() => {}));
    const { box } = draw(ctl, { busyLabel: 'Sending…' });
    const btn = box.querySelector<HTMLButtonElement>('button[data-testid="act"]')!;
    expect(btn.getAttribute('aria-busy')).toBe('true');
    expect(btn.getAttribute('aria-disabled')).toBe('true');
    expect(btn.disabled).toBe(false); // keeps keyboard focus while busy
    expect(btn.textContent).toContain('Sending…');
  });

  it('a precondition disables the native button and names the reason', () => {
    const ctl = new BusyController(host(), 'Draft letter');
    const { box } = draw(ctl, { label: 'Draft letter', disabled: true, title: 'Add a recommender first' });
    const btn = box.querySelector<HTMLButtonElement>('button[data-testid="act"]')!;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toBe('Add a recommender first');
  });

  it('Cancel shows only for cancellable actions while busy, named after the action', () => {
    const ctl = new BusyController(host(), 'Check inbox now');
    void ctl.run(() => new Promise(() => {}));
    const { box } = draw(ctl, { label: 'Check inbox now', cancellable: true });
    expect(box.querySelector('button.cancel')?.getAttribute('aria-label')).toBe('Cancel Check inbox now');
    const plain = draw(ctl, { label: 'Send', cancellable: false });
    expect(plain.box.querySelector('button.cancel')).toBeNull();
  });

  it('retry: false (sends) shows the error with no one-click Retry: pressing the named confirm again is the retry', async () => {
    const ctl = new BusyController(host(), 'Send');
    await ctl.run(() => Promise.reject(new Error('The email WAS sent but could not be recorded; do not resend.')));
    const { box } = draw(ctl, { retry: false });
    expect(box.querySelector('[role="alert"]')!.textContent).toContain('do not resend');
    expect(box.querySelector('button.retry')).toBeNull();
  });

  it('an error renders as role=alert with Retry', async () => {
    const ctl = new BusyController(host(), 'Send');
    await ctl.run(() => Promise.reject(new Error('Gmail said no')));
    const { box } = draw(ctl);
    const alert = box.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('Gmail said no');
    expect(alert.querySelector('button.retry')?.textContent).toContain('Retry');
  });
});
