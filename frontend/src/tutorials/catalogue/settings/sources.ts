import { DEMO_PORTAL_SEARCH, DEMO_WATCH } from '../../demo-data';
import type { TutorialDef } from '../../types';
import { onTab, press, sel, shown, typeInto, waitFor } from './helpers';

const onSources = onTab('sources', 'sources-search');

/** A portal row to switch: clear a search that hides them all (setup must be idempotent). */
async function aPortalShows(): Promise<void> {
  await onSources();
  if (!shown('sources-switch')) {
    await typeInto(sel('sources-search'), '');
    await waitFor(sel('sources-switch'), 2000);
  }
}

/**
 * Settings → Job sources (T2c): search the portal catalogue, tell a searched feed from a link,
 * switch a portal and add a watchlist company. The switch and the watchlist save are demo answers:
 * nothing is stored, and the real catalogue and watchlist come back after.
 */
export const settingsSources: TutorialDef = {
  id: 'settings-sources',
  title: 'Settings → Job sources',
  area: 'settings-sources',
  summary: 'Find a portal, tell searched feeds from links, switch one (demo) and watch a company.',
  minutes: 2,
  entry: { stage: 'settings', sub: 'sources' },
  sandbox: true,
  steps: [
    { kind: 'sandbox', id: 'sandbox-on', on: true },
    {
      kind: 'do',
      id: 'search',
      target: 'sources-search',
      instruction: 'Search the portals',
      detail: `Type a name, region or category, for example “${DEMO_PORTAL_SEARCH}”.`,
      setup: onSources,
      until: { kind: 'input', test: (v) => v.trim().length >= 2 },
      showMe: async () => {
        await typeInto(sel('sources-search'), DEMO_PORTAL_SEARCH);
      },
    },
    {
      kind: 'point',
      id: 'access',
      target: 'sources-access',
      instruction: 'Read how this portal is used',
      detail: 'A feed is searched with your search words only. A search link is never fetched: Jobs offers it under “Also search on…” and opens it in a new tab.',
      setup: aPortalShows,
    },
    {
      kind: 'do',
      id: 'switch',
      target: 'sources-switch',
      instruction: 'Switch a portal on or off',
      detail: 'A switched-on feed is searched from now on. In the tutorial the switch is a demo: your portals stay as they were.',
      setup: aPortalShows,
      until: { kind: 'signal', name: 'settings:portal-switched' },
      showMe: async () => {
        await press(sel('sources-switch'));
      },
    },
    {
      kind: 'do',
      id: 'watch',
      target: 'sources-watchlist',
      instruction: 'Type a company to watch',
      detail: `One per line, like “${DEMO_WATCH}”. Their job boards are searched with every search.`,
      until: { kind: 'input', test: (v) => v.trim().length > 0 },
      showMe: async () => {
        const ta = await waitFor<HTMLTextAreaElement>(sel('sources-watchlist'));
        if (!ta) throw new Error('the watchlist field did not open');
        ta.value = ta.value.trim() ? `${ta.value.trim()}\n${DEMO_WATCH}` : DEMO_WATCH;
        ta.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      },
    },
    {
      kind: 'do',
      id: 'save-watch',
      target: 'sources-watchlist-save',
      instruction: 'Click Save watchlist',
      detail: 'A demo save in the tutorial: the note counts the companies, and your watchlist stays as it was.',
      until: { kind: 'signal', name: 'settings:watchlist-saved' },
      showMe: async () => {
        await press(sel('sources-watchlist-save'));
      },
    },
  ],
  finish: { message: 'You searched the catalogue, read how a portal is used, switched one and saved a watchlist company, all as demos. Your sources are unchanged.' },
};
