import { html, nothing, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from 'lit';
import { ifDefined } from 'lit/directives/if-defined.js';
import { isAbort } from '../api';
import { announce } from '../lib/announce';
import { formatElapsed } from '../lib/time';
import type { ButtonVariant } from './styles';
import '@shoelace-style/shoelace/dist/components/icon/icon.js';

const TICK_MS = 500;

export type BusyOutcome<T> = { ok: true; value: T } | { ok: false; aborted: true } | { ok: false; aborted: false; error: Error };

/**
 * The controller form of `hud-busy-button` (design.md D4: "hud-async-action, or its controller
 * form"), one for the whole HUD (merged at p4 T3 from the T2a and T2c copies, design.md D14).
 * Hosts render their own native `<button data-testid=…>` (so E2E can assert `disabled`, a label and
 * its button share one shadow root, and a button can carry its elapsed time in its label), and this
 * controller gives it the pattern: busy with `aria-busy`, acts once per activation, elapsed time,
 * Cancel (abort), and the error kept for an inline `role="alert"` with Retry.
 *
 * - `run(fn)` resolves the value, or undefined when it failed (`error` is set) or was cancelled
 *   (`note` is "Cancelled." and, when the controller has a label, it is announced). `busyButton()`
 *   renders all of that.
 * - `attempt(fn)` resolves a `BusyOutcome` instead, for hosts that word the outcome themselves
 *   (Settings → Saved searches: "Run cancelled. Nothing from it was stored.").
 */
export class BusyController implements ReactiveController {
  busy = false;
  error = '';
  note = '';
  elapsedMs = 0;

  private ctrl: AbortController | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private last: ((signal: AbortSignal) => Promise<unknown>) | null = null;

  constructor(
    private readonly host: ReactiveControllerHost,
    readonly label = '',
  ) {
    host.addController(this);
  }

  get seconds(): number {
    return Math.floor(this.elapsedMs / 1000);
  }

  hostConnected(): void {}

  hostDisconnected(): void {
    this.stopTimer();
    this.ctrl?.abort();
    this.ctrl = null;
    this.busy = false;
  }

  /** Run `fn` unless already busy (null then). The outcome says whether it succeeded, failed or was cancelled. */
  async attempt<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<BusyOutcome<T> | null> {
    if (this.busy) return null;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    this.last = fn;
    this.busy = true;
    this.error = '';
    this.note = '';
    this.elapsedMs = 0;
    const started = Date.now();
    this.timer = setInterval(() => {
      this.elapsedMs = Date.now() - started;
      this.host.requestUpdate();
    }, TICK_MS);
    this.host.requestUpdate();
    try {
      const value = await fn(ctrl.signal);
      if (this.ctrl !== ctrl || ctrl.signal.aborted) return { ok: false, aborted: true };
      this.settle();
      return { ok: true, value };
    } catch (e) {
      if (this.ctrl !== ctrl || ctrl.signal.aborted || isAbort(e)) {
        if (this.ctrl === ctrl) this.settle();
        return { ok: false, aborted: true };
      }
      this.settle();
      return { ok: false, aborted: false, error: e instanceof Error ? e : new Error(String(e)) };
    }
  }

  /** Run `fn` unless already busy. Resolves its result, or undefined when it failed or was cancelled. */
  async run<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    const out = await this.attempt(fn);
    if (!out) return undefined;
    if (out.ok) return out.value;
    if (!out.aborted) {
      this.error = out.error.message || 'Something went wrong';
      this.host.requestUpdate();
    }
    return undefined;
  }

  /** Run the last action again (the inline Retry). */
  retry<T = unknown>(): Promise<T | undefined> {
    const fn = this.last as ((signal: AbortSignal) => Promise<T>) | null;
    return fn ? this.run(fn) : Promise.resolve(undefined);
  }

  /**
   * Abort the running action. Only offered where cancelling is safe (never for a send in flight).
   * `silent`: the host cancels it for another reason (a new search) and says nothing about it.
   */
  cancel(silent = false): void {
    if (!this.busy || !this.ctrl) return;
    const ctrl = this.ctrl;
    this.ctrl = null;
    ctrl.abort();
    this.settle();
    if (!silent) {
      this.note = 'Cancelled.';
      if (this.label) announce(`${this.label} cancelled`);
    }
    this.host.requestUpdate();
  }

  clear(): void {
    this.error = '';
    this.note = '';
    this.host.requestUpdate();
  }

  private settle(): void {
    this.stopTimer();
    this.busy = false;
    this.ctrl = null;
    this.host.requestUpdate();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export interface BusyButtonOptions {
  testid: string;
  /** A tutorial anchor (`data-tutorial`) on the native button (T3). */
  tutorial?: string;
  /** Text, or a template (e.g. a confirm whose object keeps its case: `.obj`). */
  label: string | TemplateResult;
  /** What a click does (usually `() => ctl.run(...)`). */
  onRun: () => unknown;
  busyLabel?: string;
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  icon?: string;
  /** A precondition is not met: the native button is disabled and `title` says why. */
  disabled?: boolean;
  title?: string;
  describedby?: string;
  ariaLabel?: string;
  /** Offer Cancel while busy (only where aborting is harmless). */
  cancellable?: boolean;
  /** Extra class on the wrapper (e.g. "push" to push a destructive action right). */
  wrapClass?: string;
  /**
   * false for sends and approvals: the error shows without a one-click Retry, because a send can
   * fail after the mail went out ("do not resend"). Pressing the named confirm again is the retry.
   */
  retry?: boolean;
}

/** A native button wired to a BusyController, with elapsed time, Cancel, note and error + Retry. */
export function busyButton(ctl: BusyController, o: BusyButtonOptions): TemplateResult {
  const busy = ctl.busy;
  const text = busy ? o.busyLabel || (typeof o.label === 'string' ? `${o.label}…` : 'Working…') : o.label;
  const cls = `btn ${o.variant ?? 'secondary'} ${o.size ?? 'md'}`;
  return html`<span class="busy ${o.wrapClass ?? ''}">
    <button
      type="button"
      class=${cls}
      data-testid=${o.testid}
      data-tutorial=${ifDefined(o.tutorial)}
      ?disabled=${!!o.disabled}
      title=${ifDefined(o.title)}
      aria-label=${ifDefined(o.ariaLabel)}
      aria-describedby=${ifDefined(o.describedby)}
      aria-busy=${busy ? 'true' : 'false'}
      aria-disabled=${busy ? 'true' : nothing}
      @click=${() => {
        if (!ctl.busy) void o.onRun();
      }}
    >
      ${busy ? html`<span class="spin" aria-hidden="true"></span>` : o.icon ? html`<sl-icon name=${o.icon} aria-hidden="true"></sl-icon>` : nothing}${text}
    </button>
    ${busy && ctl.elapsedMs >= 1000 ? html`<span class="elapsed" role="timer" aria-label="Elapsed">${formatElapsed(ctl.elapsedMs)}</span>` : nothing}
    ${busy && o.cancellable ? html`<button type="button" class="btn ghost sm cancel" aria-label="Cancel ${ctl.label}" @click=${() => ctl.cancel()}>Cancel</button>` : nothing}
    ${!busy && ctl.note ? html`<span class="note" role="status">${ctl.note}</span>` : nothing}
    ${!busy && ctl.error
      ? html`<span class="error" role="alert"
          ><span>${ctl.error}</span>
          ${o.retry === false
            ? nothing
            : html`<button type="button" class="btn sm retry" @click=${() => void ctl.retry()}><sl-icon name="arrow-clockwise" aria-hidden="true"></sl-icon>Retry</button>`}</span
        >`
      : nothing}
  </span>`;
}

/**
 * A named confirm's label: the object (an email address, a name) sits in `.obj`, which keeps its
 * case under the upper-case button style (audit round 5, T8). The text content is unchanged.
 */
export function confirmLabel(p: { lead: string; object: string; tail: string }): TemplateResult {
  // One span: inside the inline-flex button the label stays one text block that wraps as a whole.
  return html`<span class="lbl">${p.lead}<span class="obj">${p.object}</span>${p.tail}</span>`;
}
