/**
 * Go to item (remove-ask-claude-entry-points, the user's "Go to item from assistant doesn't work"):
 * one router-based helper for every assistant card. It opens the item's stage through the hash
 * router and keeps the request pending until that stage has loaded its data and takes it
 * (`takeGoto`), so it works from any stage and in either assistant layout. Letters and documents
 * use their deep links (their stages already open them). A request no stage takes in time, or one
 * a stage cannot find (`gotoMissing`), says "That item isn't there any more."
 * The `hud-assistant-goto` event still fires on window for a stage that is already showing.
 */
import { signal } from './signal';
import { toasts } from './toast';
import { announce } from './announce';
import { documentsHref, emailHref, generatorHref, letterHref } from './deep-links';

export interface GotoTarget {
  /** profile_item, mission, letter, recommender, document, application, contact, job, preferences, saved_search, watchlist. */
  kind: string;
  id?: string | null;
  /** A mission line (`exp/0/b/1`). */
  line?: string | null;
  /**
   * A profile line's section prefix (headline, summary, skillgroup, exp, proj) and its text once applied;
   * or a whole entry (profile-entry-add-delete): `role` ("title · company"), `edu` ("degree · school") or
   * `project` (its name), with `id` hinting `role/R`, `edu/E` or `proj/P`.
   */
  section?: string | null;
  text?: string | null;
  category?: string | null;
  removed?: boolean;
  /** The server resolved `id` on the data as it is now (harden-assistant H5): use it as is. */
  resolved?: boolean;
  /** assistant-full-coverage: a Jobs stage action (`jobs_run`): what Jobs runs. */
  op?: 'search' | 'refilter' | 'more' | 'rerank';
  q?: string;
  location?: string | null;
  remote_only?: boolean;
  /** missions-filter: the assistant's `missions_filter` (Resumes applies it as its filter bar does). */
  statuses?: string[];
  sort?: string;
  days?: number | null;
}

export const GOTO_EVENT = 'hud-assistant-goto';
/** How long a stage has to load and take the request. */
export const GOTO_TIMEOUT_MS = 12_000;
export const GOTO_MISSING = "That item isn't there any more.";

/** The request waiting for its stage. */
export const pendingGoto = signal<GotoTarget | null>(null);

const STAGE: Readonly<Record<string, string>> = {
  profile_item: '#settings-profile',
  mission: '#resumes',
  application: '#pipeline',
  contact: '#outreach',
  job: '#jobs',
  preferences: '#jobs',
  saved_search: '#settings-saved',
  watchlist: '#settings-sources',
  recommender: '#letters',
  resume_defaults: '#settings-resume',
  // assistant-full-coverage C4: a Jobs stage action, a new build, Inbox.
  jobs_run: '#jobs',
  missions_filter: '#resumes',
  run: '#resumes',
  inbox: '#inbox',
  // gmail-ack-flow: New mission from an email opens Resumes' Paste JD with the job name filled in.
  new_mission: '#resumes',
};
/** Kinds whose stage takes the request (the rest: opening the stage is the whole job). */
const TAKEN = new Set(['profile_item', 'mission', 'application', 'contact', 'job', 'preferences', 'saved_search', 'watchlist', 'jobs_run', 'missions_filter', 'new_mission']);
const SETTINGS_TABS = new Set(['sources', 'learning', 'connections', 'preferences', 'saved', 'resume', 'profile', 'account', 'privacy']);

let timer: ReturnType<typeof setTimeout> | null = null;

/** Where a target leads (a hash route), or null. */
export function gotoHref(t: GotoTarget): string | null {
  if (t.kind === 'letter' && t.id) return letterHref(t.id);
  if (t.kind === 'document' && t.id) return generatorHref(t.id);
  if (t.kind === 'email' && t.id && /^[a-z0-9-]{1,120}$/.test(t.id)) return emailHref(t.id);
  if (t.kind === 'library') return documentsHref();
  if (t.kind === 'settings_tab' && t.id && SETTINGS_TABS.has(t.id)) return `#settings-${t.id}`;
  return STAGE[t.kind] ?? null;
}

export function gotoMissing(): void {
  toasts.show({ message: GOTO_MISSING, variant: 'error', key: 'goto' });
  announce(GOTO_MISSING);
}

export function gotoItem(t: GotoTarget): void {
  if (t.removed) return;
  const href = gotoHref(t);
  if (!href) return;
  if (timer) clearTimeout(timer);
  timer = null;
  if (TAKEN.has(t.kind)) {
    pendingGoto.set(t);
    timer = setTimeout(() => {
      timer = null;
      if (pendingGoto.get() !== t) return;
      pendingGoto.set(null);
      gotoMissing();
    }, GOTO_TIMEOUT_MS);
  } else pendingGoto.set(null);
  if (location.hash !== href) location.hash = href;
  window.dispatchEvent(new CustomEvent(GOTO_EVENT, { detail: t }));
}

/** A stage that has loaded takes the pending request when it is one of its kinds. */
export function takeGoto(kinds: readonly string[]): GotoTarget | null {
  const t = pendingGoto.get();
  if (!t || !kinds.includes(t.kind)) return null;
  pendingGoto.set(null);
  if (timer) clearTimeout(timer);
  timer = null;
  return t;
}

/**
 * A stage serves the pending requests of its kinds: once it shows (`host` is laid out) and its data
 * is in (`ready`), it takes the request and runs it; `run` returning false means the item is not
 * there. Returns the unsubscribe (disconnectedCallback).
 */
export function serveGoto(host: HTMLElement, kinds: readonly string[], ready: () => boolean, run: (t: GotoTarget) => Promise<boolean> | boolean): () => void {
  let poll: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (poll) clearInterval(poll);
    poll = null;
  };
  const tryNow = async () => {
    const t = pendingGoto.get();
    if (!t || !kinds.includes(t.kind)) return stop();
    if (!host.isConnected || !host.getClientRects().length || !ready()) {
      if (!poll) poll = setInterval(() => void tryNow(), 150);
      return;
    }
    stop();
    const taken = takeGoto(kinds);
    if (taken && !(await run(taken))) gotoMissing();
  };
  const off = pendingGoto.subscribe(() => void tryNow());
  void tryNow();
  return () => {
    stop();
    off();
  };
}
