// desktop-first-run 8.1 (design D9, D10): the stages' empty states, one primary action each, shown
// only when the stage is truly empty (never over real data, never on a failed load); step 1 of the
// wizard has no stand-in values (test/onboarding-wizard.test.ts); and the offline banner with fast failures for network actions.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, api } from '../src/api';
import { EMPTY, profileIsEmpty } from '../src/lib/empty-states';
import { BACK_ONLINE, OFFLINE_BANNER, OFFLINE_ERROR, isNetworkAction, online, resetNetwork } from '../src/lib/network';
import { outreachStore } from '../src/lib/outreach-store';
import { aiStatus } from '../src/lib/ai-state';
import type { OutreachOverview } from '../src/lib/outreach-api';
import { sandbox } from '../src/tutorials/sandbox';
import { deep, deepAll, deepText, fakeFetch, until } from './fake-fetch';
import '../src/stages/jobs/hud-stage-jobs';
import '../src/stages/resumes/hud-stage-resumes';
import '../src/stages/inbox/hud-stage-inbox';
import '../src/stages/letters/hud-stage-letters';
import '../src/stages/outreach/hud-stage-outreach';
import '../src/components/hud-assistant';
import '../src/shell/hud-offline-banner';

type El = HTMLElement & { updateComplete: Promise<boolean> };

/** The visible calls to action: primaries and solid intents, through shadow roots, outside closed dialogs. */
function primaries(root: Element): HTMLElement[] {
  return deepAll<HTMLElement>(root.shadowRoot ?? root, '.btn.primary, .btn.solid, hud-busy-button[variant="primary"]').filter((b) => {
    if (b.hidden || b.closest('[hidden], dialog:not([open]), sl-dialog:not([open]), sl-drawer:not([open])')) return false;
    return true;
  });
}
const byTestid = <T extends HTMLElement = HTMLElement>(el: Element, id: string) => deep<T>(el.shadowRoot!, `[data-testid="${id}"]`);

beforeEach(() => {
  document.body.innerHTML = '<div id="sr-status" role="status"></div>';
  outreachStore.reset();
  sandbox.delayMs = 0;
  resetNetwork();
});
afterEach(() => {
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
  resetNetwork();
});

// ---------------------------------------------------------------- model

describe('empty-state model', () => {
  it('a profile is empty only with no role, school, skill group or project', () => {
    expect(profileIsEmpty({ experience: [], education: [], skills: [], projects: [] })).toBe(true);
    expect(profileIsEmpty({ experience: [{}], education: [], skills: [], projects: [] })).toBe(false);
    expect(profileIsEmpty({ experience: [], education: [{}], skills: [], projects: [] })).toBe(false);
    expect(profileIsEmpty({ experience: [], education: [], skills: [{}], projects: [] })).toBe(false);
    expect(profileIsEmpty({ experience: [], education: [], skills: [], projects: [{}] })).toBe(false);
    // Unknown is never "empty": no warning on a guess.
    expect(profileIsEmpty(null)).toBe(false);
    expect(profileIsEmpty({} as never)).toBe(false);
  });

  it('names the actions that need the internet', () => {
    expect(isNetworkAction('POST', '/api/jobs/search')).toBe(true);
    expect(isNetworkAction('POST', '/api/jobs/index/refresh')).toBe(true);
    expect(isNetworkAction('POST', '/api/assistant')).toBe(true);
    expect(isNetworkAction('POST', '/api/inbox/check')).toBe(true);
    expect(isNetworkAction('POST', '/api/emails/e1/send')).toBe(true);
    expect(isNetworkAction('PUT', '/api/mail/account')).toBe(true);
    // Local work keeps going offline.
    expect(isNetworkAction('GET', '/api/jobs/index/status')).toBe(false);
    expect(isNetworkAction('POST', '/api/profile/ops')).toBe(false);
    expect(isNetworkAction('GET', '/api/applications')).toBe(false);
    expect(isNetworkAction('POST', '/api/letters/generate')).toBe(false);
  });
});

// ---------------------------------------------------------------- offline (D10)

describe('offline', () => {
  it('a network action fails at once with "You\'re offline." (retryable); a local one still goes to the server', async () => {
    const f = fakeFetch({ 'POST /api/jobs/search': () => ({ results: [] }), 'GET /api/applications': () => [] });
    online.set(false);
    const err = await api.jobs.search({ q: 'react' } as never).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe(OFFLINE_ERROR);
    expect((err as ApiError).retryable).toBe(true);
    expect((err as ApiError).code).toBe('offline');
    expect(f.calls.some((c) => c.path === '/api/jobs/search')).toBe(false);
    await api.applications.list();
    expect(f.calls.some((c) => c.path === '/api/applications')).toBe(true);
  });

  it('one status banner: the live region is there empty, fills when the network drops, no Retry; "Back online" clears it', async () => {
    fakeFetch({});
    const el = document.createElement('hud-offline-banner') as El;
    document.body.append(el);
    await el.updateComplete;
    expect(el.getAttribute('role')).toBe('status');
    expect(byTestid(el, 'offline-banner')).toBeNull();
    window.dispatchEvent(new Event('offline'));
    await until(() => expect(byTestid(el, 'offline-banner')).not.toBeNull());
    const banner = byTestid(el, 'offline-banner')!;
    expect(deepText(banner)).toContain(OFFLINE_BANNER);
    expect(deep(banner.shadowRoot!, 'button.retry')).toBeNull();
    expect(deep(banner.shadowRoot!, 'button.dismiss')).toBeNull();
    // Not a second live region inside the first.
    expect(banner.getAttribute('role')).not.toBe('alert');
    window.dispatchEvent(new Event('online'));
    await until(() => expect(byTestid(el, 'offline-banner')).toBeNull());
    await until(() => expect(document.getElementById('sr-status')!.textContent).toBe(BACK_ONLINE));
  });

  it('the server confirming it is online clears a false drop', async () => {
    fakeFetch({ 'GET /api/setup/status': () => ({ network: { online: true } }) });
    const el = document.createElement('hud-offline-banner') as El;
    document.body.append(el);
    await el.updateComplete;
    window.dispatchEvent(new Event('offline'));
    await until(() => expect(online.get()).toBe(true));
    await el.updateComplete;
    expect(byTestid(el, 'offline-banner')).toBeNull();
  });

  it('offline, a job search fails at once with Retry', async () => {
    const f = fakeFetch({ ...jobsBase(idleIndex(5)), 'POST /api/jobs/search': () => ({}) });
    const el = await jobsStage();
    online.set(false);
    await jobsSearch(el);
    await until(() => expect(byTestid(el, 'jobs-error')).not.toBeNull());
    const err = byTestid(el, 'jobs-error')!;
    expect(deepText(err)).toContain(OFFLINE_ERROR);
    expect(deep(err.shadowRoot!, 'button.retry')).not.toBeNull();
    expect(f.calls.some((c) => c.path === '/api/jobs/search')).toBe(false);
  });
});

// ---------------------------------------------------------------- Jobs

const NOW = Date.now();
function idleIndex(open: number, refreshed = open > 0) {
  return {
    running: false,
    cancelling: false,
    progress: null,
    last_run: null,
    index: { open, companies: 3, sources: 3, last_refresh_ms: refreshed ? NOW - 3_600_000 : null, interval_hours: 6, stale: false },
    next_due_ms: null,
    background: true,
    new_since_visit: 0,
  };
}
function jobsBase(status: unknown) {
  return {
    'GET /api/preferences': () => ({ preferences: { work_regions: [] }, saved: true }),
    'GET /api/jobs/filter-options': () => ({ regions: [], posted_within: ['any'], work_modes: [], employment_types: [], sources: [], currencies: ['USD'], levels: [] }),
    'GET /api/jobs/shortlist': () => ({ items: [] }),
    'GET /api/portals': () => ({ portals: [] }),
    'POST /api/jobs/visit': () => ({ visit: { previous_ms: null, current_ms: NOW }, new_since_visit: 0 }),
    'GET /api/jobs/index/status': () => status,
  };
}
async function jobsStage(): Promise<El> {
  const el = document.createElement('hud-stage-jobs') as El;
  document.body.append(el);
  await el.updateComplete;
  return el;
}
async function jobsSearch(el: El, text = 'react') {
  const root = el.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>('[data-testid="jobs-query"]')!;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  root.querySelector<HTMLFormElement>('form.bar')!.requestSubmit();
}

describe('Jobs empty state', () => {
  it('a new install: one empty state, Search the only primary, Build index secondary (busy, cancellable)', async () => {
    let running = false;
    const f = fakeFetch({
      ...jobsBase(null),
      'GET /api/jobs/index/status': () => (running ? { ...idleIndex(0, false), running: true, progress: { trigger: 'manual', started_ms: Date.now(), total: 10, done: 1, requests: 1, not_modified: 0, new: 0, closed: 0, errors: 0, skipped: 0, details: 0, current: {} } } : idleIndex(0, false)),
      'POST /api/jobs/index/refresh': () => {
        running = true;
        return { status: 202, body: { running: true, joined: false, progress: null } };
      },
    });
    const el = await jobsStage();
    await until(() => expect(byTestid(el, 'jobs-empty-start')).not.toBeNull());
    const empty = byTestid(el, 'jobs-empty-start')!;
    expect(empty.tagName.toLowerCase()).toBe('hud-state');
    expect(empty.getAttribute('heading')).toBe(EMPTY.jobs.heading);
    // The old banner is merged in: no second call to action above the search bar.
    expect(deep(el.shadowRoot!, 'hud-index-status')!.shadowRoot!.querySelector('.cta')).toBeNull();
    const build = byTestid(el, 'index-build')!;
    expect(build.tagName.toLowerCase()).toBe('hud-busy-button');
    expect(build.getAttribute('variant')).toBe('secondary');
    expect((build as HTMLElement & { cancellable: boolean }).cancellable).toBe(true);
    expect(primaries(el).map((b) => b.dataset.testid)).toEqual(['jobs-search']);
    build.shadowRoot!.querySelector<HTMLButtonElement>('button')!.click();
    await until(() => expect(f.calls.some((c) => c.method === 'POST' && c.path === '/api/jobs/index/refresh')).toBe(true));
    // The refresh runs: its progress shows in the status line, and the build offer goes.
    await until(() => expect(deep(el.shadowRoot!, '[data-testid="index-progress"]')).not.toBeNull());
    await until(() => expect(byTestid(el, 'jobs-empty-start')).toBeNull());
  });

  it('an index with jobs: no empty state (the plain hint before a search, as before)', async () => {
    fakeFetch(jobsBase(idleIndex(19_519)));
    const el = await jobsStage();
    await until(() => expect(deep(el.shadowRoot!, 'hud-index-status')!.shadowRoot!.querySelector('[data-testid="index-line"]')).not.toBeNull());
    await el.updateComplete;
    expect(byTestid(el, 'jobs-empty-start')).toBeNull();
    expect(byTestid(el, 'jobs-results')!.textContent).toContain('Search to see listings');
  });

  it('the index status failing to load: no empty state on a guess', async () => {
    fakeFetch({ ...jobsBase(null), 'GET /api/jobs/index/status': () => ({ status: 500, body: { error: 'disk' } }) });
    const el = await jobsStage();
    await new Promise((r) => setTimeout(r, 30));
    expect(byTestid(el, 'jobs-empty-start')).toBeNull();
  });
});

// ---------------------------------------------------------------- Resumes

const emptyDoc = { headlines: [], summaries: [], skills: [], experience: [], projects: [], education: [], can_undo: false };
const fullDoc = { ...emptyDoc, experience: [{ id: 'role/0', title: 'Engineer', company: 'Demo', bullets: [] }] };
function resumesRoutes(apps: unknown[], doc: unknown) {
  return fakeFetch({
    'GET /api/applications': () => apps,
    'GET /api/stats': () => ({ total: apps.length, by_status: {}, avg_match: 0, downloads: 0, top_gaps: [] }),
    'GET /api/applications/build-state': () => ({ items: {}, stale: 0 }),
    'GET /api/runs': () => [],
    'GET /api/account': () => ({ name: 'Jordan Sample', email: 'jordan.sample@example.com', tour_done: true }),
    'GET /api/apply/missions': () => ({ missions: [] }),
    'GET /api/apply/current': () => ({ session: null }),
    'GET /api/profile/doc': () => doc,
  });
}
async function resumesStage(): Promise<El> {
  const el = document.createElement('hud-stage-resumes') as El;
  document.body.append(el);
  await until(() => expect(el.shadowRoot!.querySelector('[data-testid="mission-log"]')?.textContent).not.toContain('Loading missions'));
  return el;
}

describe('Resumes empty state', () => {
  it('no missions and an empty profile: warns first, with Complete your profile as the one primary', async () => {
    resumesRoutes([], emptyDoc);
    const el = await resumesStage();
    await until(() => expect(byTestid(el, 'resumes-empty-profile')).not.toBeNull());
    const st = byTestid(el, 'resumes-empty-profile')!;
    expect(st.tagName.toLowerCase()).toBe('hud-state');
    expect(st.getAttribute('heading')).toBe(EMPTY.profile.heading);
    const cta = st.querySelector<HTMLAnchorElement>('a[slot="action"]')!;
    expect(cta.getAttribute('href')).toBe('#settings-profile');
    expect(cta.textContent).toContain(EMPTY.profile.cta);
    expect(primaries(el)).toEqual([cta]);
    expect(byTestid(el, 'mission-log')!.textContent).not.toContain('No missions yet');
  });

  it('no missions and a filled profile: "No missions yet", no profile warning', async () => {
    resumesRoutes([], fullDoc);
    const el = await resumesStage();
    await until(() => expect(byTestid(el, 'mission-log')!.textContent).toContain('No missions yet'));
    expect(byTestid(el, 'resumes-empty-profile')).toBeNull();
  });

  it('missions on screen: never the profile warning, even with an empty profile', async () => {
    resumesRoutes([{ id: 'acme', job: 'Acme Frontend', status: 'generated', created_ms: NOW, report: { match: 60, source: null } }], emptyDoc);
    const el = await resumesStage();
    await new Promise((r) => setTimeout(r, 30));
    expect(byTestid(el, 'resumes-empty-profile')).toBeNull();
  });

  it('the profile failing to load: no warning on a guess', async () => {
    const f = resumesRoutes([], emptyDoc);
    f.set('GET /api/profile/doc', () => ({ status: 500, body: { error: 'disk' } }));
    const el = await resumesStage();
    await until(() => expect(byTestid(el, 'mission-log')!.textContent).toContain('No missions yet'));
    expect(byTestid(el, 'resumes-empty-profile')).toBeNull();
  });
});

// ---------------------------------------------------------------- Inbox

function overview(configured: boolean, extra: Partial<OutreachOverview> = {}): OutreachOverview {
  return {
    contacts: [],
    emails: [],
    replies: [],
    due_follow_ups: [],
    sent_today: 0,
    unseen_replies: 0,
    settings: { email: configured ? 'jordan.sample@example.com' : null, from_name: '', daily_cap: 20, follow_up_days: 5, configured, polish_available: false, last_check_ms: null, last_error: null },
    ...extra,
  };
}
const noSentiment = { summary: { contacted: 0, replied: 0, response_rate: 0, median_hours_to_reply: null, by_label: {}, net_sentiment: 0 }, apps: [] };

describe('Inbox empty state', () => {
  it('without Gmail and no replies: "Connect Gmail to see replies…" with Connect Gmail, the one primary', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(false), 'GET /api/applications': () => [], 'GET /api/sentiment': () => noSentiment, 'GET /api/tracking/emails': () => ({ items: [] }) });
    const el = document.createElement('hud-stage-inbox') as El;
    document.body.append(el);
    await until(() => expect(byTestid(el, 'inbox-connect')).not.toBeNull());
    const st = byTestid(el, 'inbox-connect')!;
    expect(st.tagName.toLowerCase()).toBe('hud-state');
    expect(st.getAttribute('message')).toBe(EMPTY.inbox.message);
    const cta = st.querySelector<HTMLAnchorElement>('a[slot="action"]')!;
    expect(cta.getAttribute('href')).toBe('#settings-connections-gmail');
    expect(cta.textContent).toContain('Connect Gmail');
    expect(primaries(el)).toEqual([cta]);
  });

  it('with Gmail connected: no Connect Gmail state', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(true), 'GET /api/applications': () => [], 'GET /api/sentiment': () => noSentiment, 'GET /api/tracking/emails': () => ({ items: [] }) });
    const el = document.createElement('hud-stage-inbox') as El;
    document.body.append(el);
    await until(() => expect(byTestid(el, 'replies')).not.toBeNull());
    expect(byTestid(el, 'inbox-connect')).toBeNull();
  });
});

// ---------------------------------------------------------------- Letters

describe('Letters empty state', () => {
  it('no recommender and no letter: one empty state; drafting needs no AI, so no Turn on AI gate', async () => {
    fakeFetch({
      'GET /api/letters': () => ({ recommenders: [], letters: [] }),
      'GET /api/profile/bullets': () => [],
      'GET /api/applications': () => [],
      'GET /api/outreach': () => overview(false),
    });
    const el = document.createElement('hud-stage-letters') as El;
    document.body.append(el);
    await until(() => expect(byTestid(el, 'letters-empty')).not.toBeNull());
    const st = byTestid(el, 'letters-empty')!;
    expect(st.tagName.toLowerCase()).toBe('hud-state');
    expect(st.getAttribute('heading')).toBe(EMPTY.letters.heading);
    expect(deep(el.shadowRoot!, 'hud-ai-needed')).toBeNull();
    // The one primary is the form's Save recommender (the empty state's Add recommender moves focus there).
    expect(primaries(el).map((b) => b.dataset.testid)).toEqual(['rec-save']);
    st.querySelector<HTMLButtonElement>('button[slot="action"]')!.click();
    await until(() => expect(el.shadowRoot!.activeElement?.id).toBe('rec-name'));
  });
});

// ---------------------------------------------------------------- Assistant

describe('Assistant with AI off', () => {
  it('shows "AI is off" with Turn on AI (the one primary) instead of a chat box', async () => {
    aiStatus.set(undefined);
    fakeFetch({
      'GET /api/assistant/status': () => ({ available: false, provider: null, plan: null, can_connect: false, usage: { used: 0, cap: 60, day: '2026-12-13' }, web: { search: false, fetch: false } }),
      'GET /api/ai/status': () => ({ provider: 'off', model: 'claude-opus-5-5', key: { stored: false, last4: null, source: null }, cli: { found: false, signed_in: false, version: null } }),
      'GET /api/assistant/threads': () => ({ threads: [] }),
    });
    const el = document.createElement('hud-assistant') as El & { open: boolean };
    document.body.append(el);
    el.open = true;
    await until(() => expect(byTestid(el, 'assistant-not-connected')).not.toBeNull());
    const st = byTestid(el, 'assistant-not-connected')!;
    expect(st.getAttribute('heading')).toBe(EMPTY.assistant.heading);
    const cta = st.querySelector<HTMLAnchorElement>('a[slot="action"]')!;
    expect(cta.textContent).toContain(EMPTY.assistant.cta);
    expect(cta.getAttribute('href')).toBe('#settings-connections');
    expect(byTestid(el, 'assistant-input')).toBeNull();
    expect(primaries(el)).toEqual([cta]);
  });
});

// ---------------------------------------------------------------- Outreach

describe('Outreach empty state', () => {
  it('no resume yet: only "Build a resume first" plus a one-line Gmail status', async () => {
    fakeFetch({ 'GET /api/outreach': () => overview(false), 'GET /api/applications': () => [] });
    const el = document.createElement('hud-stage-outreach') as El;
    document.body.append(el);
    await until(() => expect(byTestid(el, 'outreach-empty')).not.toBeNull());
    const st = byTestid(el, 'outreach-empty')!;
    expect(st.getAttribute('heading')).toBe(EMPTY.outreach.heading);
    expect(st.querySelector('hud-info-tip')?.getAttribute('text')).toMatch(/Outreach tutorial[^.]*without a resume/);
    const cards = el.shadowRoot!.querySelectorAll('hud-state, .notice, .panel');
    expect(cards).toHaveLength(1);
    const line = byTestid(el, 'outreach-gmail-note')!;
    expect(line.tagName.toLowerCase()).toBe('p');
    expect(line.textContent).toContain('Gmail is not connected');
    expect(line.querySelector('button')).toBeNull();
    expect(primaries(el).map((b) => b.textContent!.trim())).toEqual([EMPTY.outreach.cta]);
  });
});

describe('jobs stage styles: the empty-state action row does not leak into q1-3', () => {
  /** Each top-level rule's selector list and body, from the stage's own css sheets. */
  function rules(): { sels: string[]; body: string }[] {
    const Ctor = customElements.get('hud-stage-jobs') as unknown as { styles: unknown };
    const flat = (s: unknown): string[] => (Array.isArray(s) ? s.flatMap(flat) : [(s as { cssText: string }).cssText]);
    const text = flat(Ctor.styles).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
    return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sels: (m[1] ?? '').split(',').map((s) => s.trim()), body: m[2] ?? '' }));
  }

  it('a lone small ghost button in .acts keeps its negative inline margin and gets no flex row rules', () => {
    const lone = rules().filter((r) => r.sels.includes('.acts > .btn.ghost.sm:only-child'));
    expect(lone.length).toBeGreaterThan(0);
    for (const r of lone) {
      expect(r.body).toMatch(/margin-inline-start:\s*calc\(var\(--sp-2\) \* -1\)/);
      expect(r.body).not.toMatch(/display|gap|flex-wrap/);
      expect(r.sels).toContain('.empty .actions > .btn.ghost.sm:only-child');
    }
  });

  it('.start-actions is its own rule', () => {
    const sa = rules().filter((r) => r.sels.includes('.start-actions'));
    expect(sa.length).toBe(1);
    expect(sa[0]!.sels).toEqual(['.start-actions']);
    expect(sa[0]!.body).toMatch(/display:\s*inline-flex/);
  });
});
