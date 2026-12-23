import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeFetch, until } from './fake-fetch';
import { ensureSrStatus } from './helpers';
import { resetAnnouncements } from '../src/lib/announce';
import { toasts } from '../src/lib/toast';
import { sandbox } from '../src/tutorials/sandbox';
import { unsavedItems } from '../src/lib/assistant-unsaved';
import { gotoItem } from '../src/lib/goto';
import '../src/stages/settings/tab-profile';

// Settings → Profile and the global assistant (add-assistant 7.2; remove-ask-claude-entry-points:
// the item the user is on is the assistant's context, there is no per-item Ask Claude): an accept
// reloads the profile, Go to item outlines and focuses the item, and unsaved drafts hold its card.

type Tab = HTMLElement & { active: boolean; updateComplete: Promise<boolean> };

const doc = (bullet = 'Worked on the wallet SDK', canUndo = false) => ({
  headlines: [{ id: 'headline/0', text: 'Frontend engineer' }],
  summaries: [{ id: 'summary/0', text: 'Builds UIs.' }],
  skills: [{ id: 'skillgroup/0', text: 'TypeScript, Lit', category: 'Languages' }],
  experience: [{ index: 0, title: 'Engineer', company: 'Demo Robotics', dates: '2020 – now', max_bullets: 4, bullets: [{ id: 'exp/0/b/0', text: bullet, pin: false, boost: 0 }] }],
  projects: [{ index: 0, name: 'Wallet', stack: 'TS', bullets: [{ id: 'proj/0/b/0', text: 'A wallet' }] }],
  can_undo: canUndo,
});

function server(state = { text: 'Worked on the wallet SDK', canUndo: false }) {
  return fakeFetch({
    'GET /api/profile/doc': () => doc(state.text, state.canUndo),
    'GET /api/profile/sources': () => ({ links: {}, resumes: [] }),
  });
}

function mount(): Tab {
  const el = document.createElement('hud-settings-profile') as Tab;
  el.active = true;
  document.body.append(el);
  return el;
}

const editFor = (el: Element, id: string) => el.querySelector<HTMLButtonElement>(`.pitem[data-id="${id}"] [data-testid="pitem-edit"]`);

beforeEach(() => {
  ensureSrStatus();
  resetAnnouncements();
  toasts.clear();
  vi.spyOn(window, 'matchMedia').mockImplementation((q: string) => ({ matches: q.includes('min-width'), media: q, addEventListener: () => undefined, removeEventListener: () => undefined }) as unknown as MediaQueryList);
});

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  sandbox.stop();
});

describe('Settings → Profile and the assistant', () => {
  it('an assistant accept reloads the profile and enables Undo last change', async () => {
    const f = server();
    const el = mount();
    await until(() => expect(editFor(el, 'exp/0/b/0')).not.toBeNull());
    expect(el.querySelector<HTMLButtonElement>('[data-testid="profile-undo"]')!.disabled).toBe(true);
    f.set('GET /api/profile/doc', () => doc('Built the wallet SDK', true));
    window.dispatchEvent(new CustomEvent('hud-assistant-changed', { detail: { areas: ['profile'] } }));
    await until(() => expect(el.querySelector('.pitem[data-id="exp/0/b/0"] .ptext')?.textContent).toContain('Built the wallet SDK'));
    await until(() => expect(el.querySelector<HTMLButtonElement>('[data-testid="profile-undo"]')!.disabled).toBe(false));
  });
});

describe('review round 1 (UX): the assistant and the profile', () => {
  it('Go to item from an assistant card scrolls to the item, outlines it and focuses its Edit button', async () => {
    server();
    const el = mount();
    await until(() => expect(editFor(el, 'summary/0')).not.toBeNull());
    // Go to item goes through lib/goto (a pending request this tab takes once loaded).
    gotoItem({ kind: 'profile_item', section: 'summary', id: 'summary/0', text: 'Builds UIs.' });
    await until(() => expect(el.querySelector('.pitem[data-id="summary/0"]')!.classList.contains('improve-target')).toBe(true));
    await until(() => expect(document.activeElement).toBe(el.querySelector('.pitem[data-id="summary/0"] [data-testid="pitem-edit"]')));
  });

  it('an item with an unsaved draft is marked, so the assistant holds its card', async () => {
    server();
    const el = mount();
    await until(() => expect(el.querySelector('.pitem[data-id="summary/0"] [data-testid="pitem-edit"]')).not.toBeNull());
    el.querySelector<HTMLButtonElement>('.pitem[data-id="summary/0"] [data-testid="pitem-edit"]')!.click();
    await el.updateComplete;
    const ta = el.querySelector<HTMLTextAreaElement>('.pitem[data-id="summary/0"] [data-testid="pitem-text"]')!;
    ta.value = 'My own summary.';
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    await until(() => expect(unsavedItems.get().has('profile_item:summary/0')).toBe(true));
    el.querySelector<HTMLButtonElement>('.pitem[data-id="summary/0"] [data-testid="pitem-cancel"]')!.click();
    await until(() => expect(unsavedItems.get().has('profile_item:summary/0')).toBe(false));
  });
});
