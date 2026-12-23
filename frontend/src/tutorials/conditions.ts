import { HUD_EVENTS } from '../lib/events';
import { parseRoute } from '../router';
import { findTarget, selectorFor } from './targets';
import type { Signal, Until } from './types';

const POLL_MS = 100;

/** Shoelace on/off controls: their state is `checked`, not `value`. */
const SL_TOGGLES = new Set(['sl-switch', 'sl-checkbox']);

/**
 * Arm one advance condition (design D2) and call `done` once when it is met. Returns the disposer.
 * DOM conditions listen on `document` in the capture phase and match the target in the event's
 * composed path, so they work through shadow roots and never interfere with the stage's handler.
 */
export function watchUntil(until: Until, target: string | undefined, done: () => void, opts: { visibleOnly?: boolean } = {}): () => void {
  let fired = false;
  const fire = () => {
    if (fired) return;
    fired = true;
    off();
    done();
  };
  const offs: Array<() => void> = [];
  const off = () => {
    for (const f of offs.splice(0)) f();
  };
  const onTarget = (e: Event): HTMLElement | null => {
    if (!target) return null;
    const sel = selectorFor(target);
    for (const n of e.composedPath()) if (n instanceof HTMLElement && n.matches(sel)) return n;
    return null;
  };
  const listen = (type: string, fn: (e: Event) => void) => {
    document.addEventListener(type, fn, true);
    offs.push(() => document.removeEventListener(type, fn, true));
  };
  const poll = (test: () => boolean) => {
    if (test()) {
      queueMicrotask(fire);
      return;
    }
    const t = setInterval(() => {
      if (test()) fire();
    }, POLL_MS);
    offs.push(() => clearInterval(t));
  };

  switch (until.kind) {
    case 'click':
      listen('click', (e) => {
        if (onTarget(e)) fire();
      });
      break;
    case 'input':
    case 'change': {
      const test = until.test ?? ((v: string) => v.trim().length > 0);
      const check = (e: Event) => {
        const el = onTarget(e) as HTMLInputElement | null;
        if (!el) return;
        const toggle = (el instanceof HTMLInputElement && el.type === 'checkbox') || SL_TOGGLES.has(el.localName);
        const value = toggle ? String(el.checked) : String(el.value ?? '');
        if (test(value)) fire();
      };
      listen(until.kind, check);
      // Polish G9 (for G6): Shoelace controls say sl-input and sl-change (composed), not input and
      // change, so a wait on a migrated control needs no relay in its stage.
      listen(`sl-${until.kind}`, check);
      if (until.kind === 'change') listen('sl-input', check);
      // A `change` event does not leave a shadow root; the composed `input` that a pick or a tick
      // also fires does, so a change wait listens to both (T3, T2c request; the lint prefers input).
      if (until.kind === 'change') listen('input', check);
      break;
    }
    case 'signal': {
      const fn = (e: Event) => {
        if ((e as CustomEvent<{ name: Signal }>).detail?.name === until.name) fire();
      };
      window.addEventListener(HUD_EVENTS.tutorialSignal, fn);
      offs.push(() => window.removeEventListener(HUD_EVENTS.tutorialSignal, fn));
      break;
    }
    case 'route': {
      const check = () => {
        if (parseRoute(location.hash).stage === until.stage) fire();
      };
      window.addEventListener('hashchange', check);
      offs.push(() => window.removeEventListener('hashchange', check));
      queueMicrotask(() => {
        if (!fired && offs.length) check();
      });
      break;
    }
    case 'appears':
      poll(() => !!findTarget(until.selector, opts));
      break;
    case 'state':
      poll(until.test);
      break;
  }
  return off;
}
