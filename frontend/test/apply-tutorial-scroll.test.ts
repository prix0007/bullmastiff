// add-auto-apply B5 (E2E finding): a tutorial step's control slotted into a drawer (the auto-apply
// card's rows in hud-drawer's scrolling body) is brought into view inside that body.
import { describe, expect, it, vi } from 'vitest';
import { scrollIntoScroller } from '../src/tutorials/scroll';

describe('scrollIntoScroller through a slot', () => {
  it('scrolls the scroller the control is slotted into', () => {
    const host = document.createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const body = document.createElement('div');
    body.style.overflowY = 'auto';
    Object.defineProperty(body, 'scrollHeight', { value: 2000 });
    Object.defineProperty(body, 'clientHeight', { value: 400 });
    body.append(document.createElement('slot'));
    root.append(body);
    const target = document.createElement('button');
    host.append(target);
    document.body.append(host);
    const spy = vi.fn();
    body.scrollBy = spy as unknown as typeof body.scrollBy;
    target.getBoundingClientRect = () => ({ top: 1500, height: 20, left: 0, width: 10, bottom: 1520, right: 10, x: 0, y: 1500, toJSON: () => ({}) }) as DOMRect;
    body.getBoundingClientRect = () => ({ top: 0, height: 400, left: 0, width: 300, bottom: 400, right: 300, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    scrollIntoScroller(target, 'auto');
    expect(spy).toHaveBeenCalledOnce();
    host.remove();
  });
});
