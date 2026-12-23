// add-feature-tutorials T2a review: the Preferences form never carries demo values across the
// sandbox boundary. Exiting a tutorial (from inside the Jobs drawer or anywhere) closes the drawer
// and drops the demo draft, so Save can never write demo preferences to the real server; a real
// unsaved draft held before the tutorial is put back after it. Settings' own form does the same.
import type { LitElement } from 'lit';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { deep, fakeFetch, until } from './fake-fetch';
import { $, ensureSrStatus, mount, settle } from './helpers';
import '../src/components/hud-drawer';
import type { HudDrawer } from '../src/components/hud-drawer';
import '../src/stages/jobs/jobs-prefs';
import type { HudJobsPrefs } from '../src/stages/jobs/jobs-prefs';
import '../src/stages/settings/tab-preferences';
import type { HudSettingsPreferences } from '../src/stages/settings/tab-preferences';
import '../src/stages/jobs/hud-stage-jobs';
import type { Prefs } from '../src/stages/settings/prefs-model';
import { sandbox } from '../src/tutorials/sandbox';

const real: Prefs = {
  remote_ok: true,
  remote_only: false,
  locations: ['Real Town'],
  seniority_min: null,
  seniority_max: null,
  exclude_title_words: [],
  exclude_companies: [],
  salary_floor: null,
  weights: { skill_coverage: 0.5, recency: 0.1 },
};

function modalApi(): void {
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal?: () => void; close?: () => void };
  if (!proto.showModal) proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  if (!proto.close) proto.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
}

function realServer() {
  return fakeFetch({
    'GET /api/preferences': () => ({ preferences: real, saved: true, defaults: real, levels: [], currencies: ['USD'] }),
    'PUT /api/preferences': (b) => ({ ok: true, preferences: b, saved: true }),
    'GET /api/jobs/shortlist': () => ({ items: [] }),
  });
}

const formIn = (root: ShadowRoot): HudSettingsPreferences | null => {
  const host = root.querySelector<HudJobsPrefs>('hud-jobs-prefs');
  return host?.shadowRoot ? deep<HudSettingsPreferences>(host.shadowRoot, 'hud-settings-preferences') : null;
};

const locationsText = (form: HudSettingsPreferences): string => form.querySelector('[data-testid="prefs-locations"]')?.textContent ?? '';

async function openDrawer(stage: LitElement): Promise<HudSettingsPreferences> {
  const root = stage.shadowRoot!;
  await until(() => expect(root.querySelector('[data-testid="jobs-prefs-open"]')).not.toBeNull());
  (root.querySelector('[data-testid="jobs-prefs-open"]') as HTMLButtonElement).click();
  await until(() => expect(formIn(root)?.querySelector('[data-testid="prefs-titles"]')).toBeTruthy());
  return formIn(root)!;
}

beforeEach(() => {
  modalApi();
  ensureSrStatus();
  sandbox.delayMs = 0;
});

afterEach(() => {
  sandbox.stop();
  document.body.innerHTML = '';
});

describe('Jobs: the Preferences drawer across the tutorial sandbox', () => {
  it('exiting the tutorial with the drawer open closes it, drops the demo draft and never saves demo values', async () => {
    const net = realServer();
    const stage = await mount<LitElement>('<hud-stage-jobs></hud-stage-jobs>');
    const root = stage.shadowRoot!;
    sandbox.start();
    const form = await openDrawer(stage);
    await until(() => expect(locationsText(form)).toContain('Demo City'));
    (form as unknown as { draft: Prefs }).draft = { ...(form as unknown as { draft: Prefs }).draft, exclude_title_words: ['intern'] };
    await form.updateComplete;
    expect(form.dirty).toBe(true);

    sandbox.stop();
    await until(() => expect(root.querySelector('hud-jobs-prefs')).toBeNull());
    await settle(stage);
    const drawer = root.querySelector('hud-drawer') as HudDrawer;
    expect(drawer.open).toBe(false);
    expect(($(drawer, 'dialog') as HTMLDialogElement).hasAttribute('open')).toBe(false);
    expect(root.querySelector('[data-testid="jobs-prefs-unsaved"]')).toBeNull();

    // Open again: the real values, no demo draft handed back.
    const again = await openDrawer(stage);
    await until(() => expect(locationsText(again)).toContain('Real Town'));
    expect(locationsText(again)).not.toContain('Demo City');
    expect(again.querySelector('[data-testid="prefs-titles"]')!.textContent).not.toContain('intern');
    expect(again.dirty).toBe(false);
    expect(net.calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });

  it('a real unsaved draft held before the tutorial is not shown during it and comes back after it', async () => {
    realServer();
    const stage = await mount<LitElement>('<hud-stage-jobs></hud-stage-jobs>');
    const root = stage.shadowRoot!;
    const form = await openDrawer(stage);
    await until(() => expect(locationsText(form)).toContain('Real Town'));
    (form as unknown as { draft: Prefs }).draft = { ...real, exclude_title_words: ['intern'] };
    await form.updateComplete;

    sandbox.start();
    await until(() => expect(root.querySelector('hud-jobs-prefs')).toBeNull());
    await settle(stage);
    expect(root.querySelector('[data-testid="jobs-prefs-unsaved"]')).toBeNull();
    const demo = await openDrawer(stage);
    await until(() => expect(locationsText(demo)).toContain('Demo City'));
    expect(demo.querySelector('[data-testid="prefs-titles"]')!.textContent).not.toContain('intern');

    sandbox.stop();
    await until(() => expect(root.querySelector('hud-jobs-prefs')).toBeNull());
    await settle(stage);
    expect(root.querySelector('[data-testid="jobs-prefs-unsaved"]')).not.toBeNull();
    const back = await openDrawer(stage);
    await until(() => expect(back.querySelector('[data-testid="prefs-titles"]')!.textContent).toContain('intern'));
    expect(locationsText(back)).toContain('Real Town');
  });

  it('exiting the tutorial closes the Save this search dialog and forgets its demo query', async () => {
    realServer();
    const stage = await mount<LitElement>('<hud-stage-jobs></hud-stage-jobs>');
    const root = stage.shadowRoot!;
    sandbox.start();
    const s = stage as unknown as { q: string; openSaveSearch(): void; ssQuery: unknown };
    s.q = 'demo search';
    await settle(stage);
    s.openSaveSearch();
    await settle(stage);
    const dialog = root.querySelector('[data-testid="save-search-dialog"]') as HTMLDialogElement;
    expect(dialog.hasAttribute('open')).toBe(true);
    sandbox.stop();
    await settle(stage);
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(s.ssQuery).toBeNull();
  });
});

describe('Settings: its Preferences form across the tutorial sandbox', () => {
  it('reloads on each change: demo values during the tutorial, the real ones (and a real draft) after it', async () => {
    const net = realServer();
    const el = await mount<HudSettingsPreferences>('<hud-settings-preferences></hud-settings-preferences>');
    el.active = true;
    await until(() => expect(locationsText(el)).toContain('Real Town'));
    (el as unknown as { draft: Prefs }).draft = { ...real, exclude_title_words: ['intern'] };
    await el.updateComplete;

    sandbox.start();
    await until(() => expect(locationsText(el)).toContain('Demo City'));
    expect(el.querySelector('[data-testid="prefs-titles"]')!.textContent).not.toContain('intern');
    (el as unknown as { draft: Prefs }).draft = { ...(el as unknown as { draft: Prefs }).draft, exclude_companies: ['DemoCo'] };
    await el.updateComplete;

    sandbox.stop();
    await until(() => expect(locationsText(el)).toContain('Real Town'));
    expect(locationsText(el)).not.toContain('Demo City');
    expect(el.querySelector('[data-testid="prefs-titles"]')!.textContent).toContain('intern');
    expect(el.querySelector('[data-testid="prefs-companies"]')!.textContent).not.toContain('DemoCo');
    expect(net.calls.filter((c) => c.method === 'PUT')).toEqual([]);
  });

  it('exiting while the first, still-loading demo GET is in flight drops its answer: no demo values, and Save sends none', async () => {
    const net = realServer();
    sandbox.delayMs = 60;
    const el = await mount<HudSettingsPreferences>('<hud-settings-preferences></hud-settings-preferences>');
    sandbox.start();
    el.active = true;
    await el.updateComplete;
    sandbox.stop();
    await new Promise((r) => setTimeout(r, 150));
    await until(() => expect(locationsText(el)).toContain('Real Town'));
    expect(locationsText(el)).not.toContain('Demo City');
    expect(el.dirty).toBe(false);
    (el as unknown as { draft: Prefs }).draft = { ...(el as unknown as { draft: Prefs }).draft, exclude_title_words: ['intern'] };
    await el.updateComplete;
    await (el as unknown as { save(): Promise<void> }).save();
    const puts = net.calls.filter((c) => c.method === 'PUT');
    expect(puts.length).toBe(1);
    expect(JSON.stringify(puts[0])).not.toContain('Demo City');
    expect(JSON.stringify(puts[0])).toContain('Real Town');
  });

  it('starting a tutorial while the first real GET is in flight drops its answer and shows the demo values', async () => {
    const net = realServer();
    const slow = () => new Promise((r) => setTimeout(() => r({ preferences: real, saved: true, defaults: real, levels: [], currencies: ['USD'] }), 60));
    net.set('GET /api/preferences', slow);
    const el = await mount<HudSettingsPreferences>('<hud-settings-preferences></hud-settings-preferences>');
    el.active = true;
    await el.updateComplete;
    expect(net.calls.some((c) => c.method === 'GET' && c.path === '/api/preferences')).toBe(true);
    sandbox.start();
    await until(() => expect(locationsText(el)).toContain('Demo City'));
    await new Promise((r) => setTimeout(r, 120));
    expect(locationsText(el)).toContain('Demo City');
    expect(locationsText(el)).not.toContain('Real Town');
  });
});
