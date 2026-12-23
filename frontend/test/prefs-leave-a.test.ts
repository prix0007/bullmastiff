// p4 T4a review (round 3): leaving Jobs with the Preferences drawer open closes it through the
// same path as Esc (the draft is kept, the page is not left inert), and a held draft is rebased on
// a save made elsewhere instead of silently undoing it.
import type { LitElement } from 'lit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deep, fakeFetch, until } from './fake-fetch';
import { $, mount, settle } from './helpers';
import '../src/components/hud-drawer';
import type { HudDrawer } from '../src/components/hud-drawer';
import '../src/stages/jobs/jobs-prefs';
import type { HudJobsPrefs } from '../src/stages/jobs/jobs-prefs';
import '../src/stages/settings/tab-preferences';
import type { HudSettingsPreferences } from '../src/stages/settings/tab-preferences';
import '../src/stages/jobs/hud-stage-jobs';
import { rebasePrefs, type Prefs } from '../src/stages/settings/prefs-model';

const base: Prefs = {
  remote_ok: true,
  remote_only: false,
  locations: [],
  seniority_min: null,
  seniority_max: null,
  exclude_title_words: [],
  exclude_companies: [],
  salary_floor: null,
  weights: { skill_coverage: 0.5, recency: 0.1 },
};

function modalApi(): void {
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal?: () => void };
  if (!proto.showModal) proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
}

describe('rebasePrefs: a held draft follows a save made elsewhere', () => {
  it('keeps the fields the draft changed and takes every other field from the new saved values', () => {
    const draft = { ...base, exclude_title_words: ['intern'] };
    const saved = { ...base, exclude_companies: ['Acme'] };
    expect(rebasePrefs(draft, base, saved)).toEqual({ ...base, exclude_title_words: ['intern'], exclude_companies: ['Acme'] });
  });

  it('weights are rebased one weight at a time', () => {
    const draft = { ...base, weights: { skill_coverage: 0.9, recency: 0.1 } };
    const saved = { ...base, weights: { skill_coverage: 0.5, recency: 0.4 } };
    expect(rebasePrefs(draft, base, saved).weights).toEqual({ skill_coverage: 0.9, recency: 0.4 });
  });

  it('when both changed the same field the draft wins (it is what the user is looking at)', () => {
    const draft = { ...base, exclude_companies: ['Beta'] };
    const saved = { ...base, exclude_companies: ['Acme'] };
    expect(rebasePrefs(draft, base, saved).exclude_companies).toEqual(['Beta']);
  });

  it('does not change its inputs', () => {
    const draft = { ...base, exclude_title_words: ['intern'] };
    const saved = { ...base, exclude_companies: ['Acme'] };
    rebasePrefs(draft, base, saved);
    expect(draft.exclude_companies).toEqual([]);
    expect(saved.exclude_title_words).toEqual([]);
  });
});

describe('a restored draft whose base is out of date is rebased and says so', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('untouched fields follow the server; the edit stays; a notice offers Review or Discard', async () => {
    const server = { ...base, exclude_companies: ['Acme'] };
    fakeFetch({ 'GET /api/preferences': () => ({ preferences: server, saved: true, defaults: base, levels: ['junior', 'senior'], currencies: ['USD'] }) });
    const el = document.createElement('hud-jobs-prefs') as HudJobsPrefs;
    el.restore = { draft: { ...base, exclude_title_words: ['intern'] }, base, salaryRaw: '' };
    document.body.append(el);
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="prefs-titles"]')).not.toBeNull());
    expect(deep(el.shadowRoot!, '[data-testid="prefs-titles"]')!.textContent).toContain('intern');
    expect(deep(el.shadowRoot!, '[data-testid="prefs-companies"]')!.textContent).toContain('Acme');
    expect(el.dirty).toBe(true);
    expect(deep(el.shadowRoot!, '[data-testid="prefs-rebased"]')!.textContent).toContain('saved elsewhere');
    expect(el.takeDraft()).toMatchObject({ draft: { exclude_title_words: ['intern'], exclude_companies: ['Acme'] }, base: server });
  });

  it('a draft whose base is the current saved value is restored as it is, with no notice', async () => {
    fakeFetch({ 'GET /api/preferences': () => ({ preferences: base, saved: true, defaults: base, levels: [], currencies: ['USD'] }) });
    const el = document.createElement('hud-jobs-prefs') as HudJobsPrefs;
    el.restore = { draft: { ...base, exclude_title_words: ['intern'] }, base, salaryRaw: '' };
    document.body.append(el);
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="prefs-titles"]')!.textContent).toContain('intern'));
    expect(deep(el.shadowRoot!, '[data-testid="prefs-rebased"]')).toBeNull();
  });

  it('Settings: its own kept draft is rebased when the drawer saved in the meantime (on the next visit)', async () => {
    let server: Prefs = base;
    fakeFetch({ 'GET /api/preferences': () => ({ preferences: server, saved: true, defaults: base, levels: [], currencies: ['USD'] }) });
    const el = await mount<HudSettingsPreferences>('<hud-settings-preferences></hud-settings-preferences>');
    el.restore = { draft: { ...base, exclude_title_words: ['intern'] }, base, salaryRaw: '' };
    el.active = true;
    await until(() => expect(el.querySelector('[data-testid="prefs-titles"]')!.textContent).toContain('intern'));
    server = { ...base, exclude_companies: ['Acme'] };
    el.visit = 1;
    await until(() => expect(el.querySelector('[data-testid="prefs-companies"]')!.textContent).toContain('Acme'));
    expect(el.querySelector('[data-testid="prefs-titles"]')!.textContent).toContain('intern');
    expect(el.querySelector('[data-testid="prefs-rebased"]')).not.toBeNull();
    // Discard goes back to the server's values (not the old base).
    (el.querySelector('[data-testid="prefs-discard"]') as HTMLButtonElement).click();
    await settle(el);
    expect(el.querySelector('[data-testid="prefs-companies"]')!.textContent).toContain('Acme');
    expect(el.querySelector('[data-testid="prefs-titles"]')!.textContent).not.toContain('intern');
    expect(el.querySelector('[data-testid="prefs-rebased"]')).toBeNull();
  });
});

describe('hud-drawer (kit): never leaves the page inert', () => {
  beforeEach(modalApi);
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('removing an open drawer closes its native dialog', async () => {
    const el = await mount<HudDrawer>('<hud-drawer label="P"><button>A</button></hud-drawer>');
    el.open = true;
    await settle(el);
    const dialog = $(el, 'dialog') as HTMLDialogElement;
    expect(dialog.hasAttribute('open')).toBe(true);
    el.remove();
    expect(dialog.hasAttribute('open')).toBe(false);
  });

  it('an open drawer that stops being rendered (a hidden stage) closes and asks the host to close, reason "hidden"', async () => {
    let fire: (() => void) | null = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          fire = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const el = await mount<HudDrawer>('<hud-drawer label="P"><button>A</button></hud-drawer>');
    const close = vi.fn();
    el.addEventListener('hud-drawer-close', close);
    el.open = true;
    await settle(el);
    const dialog = $(el, 'dialog') as HTMLDialogElement;
    vi.spyOn(dialog, 'getClientRects').mockReturnValue([] as unknown as DOMRectList);
    expect(fire).not.toBeNull();
    fire!();
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
    expect((close.mock.calls[0]![0] as CustomEvent).detail.reason).toBe('hidden');
  });
});

describe('Jobs: leaving the stage with the Preferences drawer open', () => {
  beforeEach(modalApi);
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('closes the drawer through the same path as Esc: the form unmounts, the draft and the marker stay, focus is not moved', async () => {
    fakeFetch({ 'GET /api/preferences': () => ({ preferences: base, saved: true, defaults: base, levels: [], currencies: ['USD'] }) });
    const stage = await mount<LitElement>('<hud-stage-jobs></hud-stage-jobs>');
    const root = stage.shadowRoot!;
    await until(() => expect(root.querySelector('[data-testid="jobs-prefs-open"]')).not.toBeNull());
    (root.querySelector('[data-testid="jobs-prefs-open"]') as HTMLButtonElement).click();
    const prefs = await (async () => {
      await until(() => expect(deep(root, '[data-testid="prefs-titles"]')).not.toBeNull());
      return root.querySelector('hud-jobs-prefs') as HudJobsPrefs;
    })();
    expect(prefs).not.toBeNull();
    // An unsaved edit, through the form's own restore path (as the drawer hands it back).
    const form = deep<HudSettingsPreferences>(prefs.shadowRoot!, 'hud-settings-preferences')!;
    (form as unknown as { draft: Prefs }).draft = { ...base, exclude_title_words: ['intern'] };
    await form.updateComplete;
    expect(form.dirty).toBe(true);
    const outside = document.createElement('button');
    document.body.append(outside);
    outside.focus();

    stage.hidden = true;
    await until(() => expect(root.querySelector('hud-jobs-prefs')).toBeNull());
    await settle(stage);
    const drawer = root.querySelector('hud-drawer') as HudDrawer;
    expect(drawer.open).toBe(false);
    expect(($(drawer, 'dialog') as HTMLDialogElement).hasAttribute('open')).toBe(false);
    expect(root.querySelector('[data-testid="jobs-prefs-unsaved"]')).not.toBeNull();
    expect(document.activeElement).toBe(outside);

    // Back on Jobs: the draft is handed back on the next open.
    stage.hidden = false;
    (root.querySelector('[data-testid="jobs-prefs-open"]') as HTMLButtonElement).click();
    await until(() => expect(deep(root, '[data-testid="prefs-titles"]')!.textContent).toContain('intern'));
  });
});
