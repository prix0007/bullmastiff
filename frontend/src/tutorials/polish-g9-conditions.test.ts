// Polish G9 (from G6): Shoelace controls emit sl-input and sl-change, not native input and change,
// so an input or change wait listens to those too (no relays in the stages).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchUntil } from './conditions';

afterEach(() => {
  document.body.innerHTML = '';
});

function host(tag: string, props: Record<string, unknown>): HTMLElement {
  const el = document.createElement(tag);
  el.setAttribute('data-tutorial', 'g9-c');
  Object.assign(el, props);
  document.body.append(el);
  return el;
}

describe('watchUntil and Shoelace events', () => {
  it('an input wait fires on sl-input from an sl-input with a value', () => {
    const done = vi.fn();
    const el = host('sl-input', { value: 'Demo' });
    const off = watchUntil({ kind: 'input' }, 'g9-c', done);
    el.dispatchEvent(new CustomEvent('sl-input', { bubbles: true, composed: true }));
    expect(done).toHaveBeenCalledTimes(1);
    off();
  });

  it('a change wait fires on sl-change from a switch, reading checked', () => {
    const done = vi.fn();
    const el = host('sl-switch', { checked: true, value: 'on' });
    const off = watchUntil({ kind: 'change', test: (v: string) => v === 'true' }, 'g9-c', done);
    el.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    expect(done).toHaveBeenCalledTimes(1);
    off();
  });

  it('a change wait fires on sl-change from an sl-select with its value', () => {
    const done = vi.fn();
    const el = host('sl-select', { value: 'weekly' });
    const off = watchUntil({ kind: 'change', test: (v: string) => v === 'weekly' }, 'g9-c', done);
    el.dispatchEvent(new CustomEvent('sl-change', { bubbles: true, composed: true }));
    expect(done).toHaveBeenCalledTimes(1);
    off();
  });
});
