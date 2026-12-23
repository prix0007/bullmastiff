import { ApiError, setInterceptor, type Intercept, type Listing, type Method } from '../api';
import { HUD_EVENTS, emit } from '../lib/events';
import { signal } from '../lib/signal';
import { jobsDemo } from './demo-data';
import * as rd from './demo-data/resumes';
import * as comms from './demo-data/comms';
import * as cfg from './demo-data/settings';
import * as src from './demo-data/sources';
import * as lib from './demo-data/library';
import * as ap from './demo-data/apply';
import * as asst from './demo-data/assistant';

/**
 * The tutorial sandbox (design D7, D8). While it is on, every API call is classified:
 *
 * - **mock**: answered here from fixed demo data, nothing is sent (searches, feedback, the
 *   shortlist in T1; T2 teams turn more `block` rows into mocks for their tutorials);
 * - **server**: sent with `X-Resume-Tutorial: 1` (reads, and the reviewed progress write); the
 *   server refuses every other write under that header with 409, as defence in depth;
 * - **block**: refused on the client with "Not available in a tutorial", nothing is sent.
 *
 * Fail-closed: a route with no row here is blocked and recorded (`unclassified()`), and the unit
 * test fails until it is classified. Demo state lives only in memory and is dropped on stop.
 */
export type Mode = 'mock' | 'server' | 'block';

interface Rule {
  method: Method;
  pattern: string;
  mode: Mode;
  mock?: (path: string, body: unknown) => unknown;
}

// ------------------------------------------------------------------ demo state (memory only)

interface DemoState {
  shortlist: Listing[];
  seq: number;
}
let demo: DemoState = { shortlist: [], seq: 0 };
const nextId = () => `tutorial-${++demo.seq}`;
const lastSegment = (path: string, from = 1) => decodeURIComponent(path.split('?')[0]?.split('/').at(-from) ?? '');

// ------------------------------------------------------------------ the classification

const server = (method: Method, pattern: string): Rule => ({ method, pattern, mode: 'server' });
const block = (method: Method, pattern: string): Rule => ({ method, pattern, mode: 'block' });
const mock = (method: Method, pattern: string, fn: Rule['mock']): Rule => ({ method, pattern, mode: 'mock', mock: fn });

export const SANDBOX_ROUTES: readonly Rule[] = [
  // Shell, account, stats
  server('GET', '/api/health'),
  server('GET', '/api/about'),
  server('GET', '/api/stats'),
  server('GET', '/api/account'),
  mock('PUT', '/api/account', (_p, b) => cfg.demoSaveAccount(b)),
  block('POST', '/api/account/tour'),
  // Tutorial progress: the one reviewed write
  server('GET', '/api/tutorials/progress'),
  server('PUT', '/api/tutorials/progress'),
  // Builds and applications (T2b: demo missions and demo builds, design D10/D37; the batch stays blocked)
  mock('POST', '/api/analyze', (_p, b) => rd.demoScan(String((b as { jd?: string } | undefined)?.jd ?? ''))),
  mock('POST', '/api/runs', (_p, b) => rd.demoStartRun(b)),
  mock('GET', '/api/runs', () => rd.demoRuns()),
  mock('GET', '/api/runs/:id', (p) => rd.demoRun(p)),
  // T3: Batch builds from a file: the links are parsed here and each becomes a demo build
  mock('POST', '/api/batch/parse', (_p, b) => rd.demoBatchParse(b)),
  mock('POST', '/api/batch', (_p, b) => rd.demoBatch(b)),
  // One demo application store (T3): the Resumes demo missions, plus the Pipeline tutorial's cards (jobsDemo.seedApplications adds them)
  mock('GET', '/api/applications', () => rd.demoApps()),
  // add-resume-rebuild / add-resume-build-options: demo missions are never stale and use the defaults;
  // their options and the Resume defaults are demo answers, nothing is saved.
  mock('GET', '/api/applications/build-state', () => ({ items: {}, stale: 0 })),
  mock('GET', '/api/applications/:id/options', () => ({ options: null, effective: {}, label: 'Uses your defaults' })),
  // jd-cleaning: a demo mission's JD is the demo JD, as pasted (nothing was cleaned).
  mock('GET', '/api/applications/:id/jd', () => ({ text: rd.DEMO_JD, original: null, removed: [], sections: [], meta: {} })),
  mock('PUT', '/api/applications/:id/options', (p) => ({ ok: true, rebuild_pending: false, label: 'Uses your defaults', ...rd.demoRebuild(p.replace(/\/options$/, '')) })),
  mock('GET', '/api/resume-defaults', () => rd.demoResumeDefaults()),
  mock('PUT', '/api/resume-defaults', (_p, b) => ({ options: (b as { options?: unknown } | undefined)?.options ?? {}, stale: 0 })),
  mock('DELETE', '/api/resume-defaults', () => ({ options: {}, stale: 0 })),
  mock('GET', '/api/applications/:id', (p) => rd.demoApp(p)),
  mock('PATCH', '/api/applications/:id', (p, b) => rd.demoUpdateApp(p, b)),
  mock('DELETE', '/api/applications/:id', (p) => rd.demoRemoveApp(p)),
  mock('POST', '/api/applications/:id/rebuild', (p) => rd.demoRebuild(p.replace(/\/rebuild$/, ''))),
  // Profile, edits, chat
  // Profile (T2c: the demo profile, never the learner's; bullets for Outreach's demo draft)
  mock('GET', '/api/profile/doc', () => cfg.demoProfileDoc()),
  mock('POST', '/api/profile/ops', (_p, b) => cfg.demoProfileOp(b)),
  mock('POST', '/api/profile/undo', () => cfg.demoProfileUndo()),
  mock('GET', '/api/profile/bullets', () => comms.demoBullets()),
  // Edits and the per-resume chat (T2b): a demo reply, no Claude call; connecting stays blocked
  mock('POST', '/api/edits', (_p, b) => rd.demoEdit(b)),
  mock('GET', '/api/chat/status', () => rd.demoChatStatus()),
  block('POST', '/api/chat/connect'),
  block('POST', '/api/chat/disconnect'),
  // desktop-ai-provider: the AI card shows the demo provider; nothing can be switched or saved
  mock('GET', '/api/ai/status', () => rd.demoAiStatus()),
  mock('GET', '/api/ai/usage', () => rd.demoAiUsage()),
  mock('GET', '/api/chat/threads', () => rd.demoThreads()),
  mock('GET', '/api/chat/thread/:id', (p) => rd.demoThread(p)),
  mock('PUT', '/api/chat/thread/:id', (p, b) => rd.demoSaveThread(p, b)),
  mock('DELETE', '/api/chat/thread/:id', (p) => rd.demoDeleteThread(p)),
  mock('POST', '/api/chat', (_p, b) => rd.demoChat(b)),
  // Jobs (T1: the jobs-search tutorial)
  mock('POST', '/api/jobs/search', (_p, b) => jobsDemo.search(b)),
  // T2a: a fixed demo order with reasons; Claude is never called (improve-job-search D22: before results too)
  mock('POST', '/api/jobs/rerank', () => jobsDemo.rerank(sandbox.delayMs)),
  // improve-job-search (D22): the filter bar re-filters the demo listings from their demo facets;
  // the demo has one page; the one-time ranking offer is never answered in a tutorial.
  mock('POST', '/api/jobs/refilter', (_p, b) => jobsDemo.refilter(b)),
  mock('POST', '/api/jobs/search/more', (_p, b) => jobsDemo.more(b)),
  block('POST', '/api/jobs/rerank/offer'),
  server('GET', '/api/jobs/filter-options'),
  mock('GET', '/api/jobs/shortlist', () => ({ items: demo.shortlist.map((l) => ({ ...l })) })),
  mock('POST', '/api/jobs/shortlist', (_p, body) => {
    const l = (body as { listing?: Listing } | undefined)?.listing;
    if (l && !demo.shortlist.some((x) => x.id === l.id)) demo.shortlist = [...demo.shortlist, { ...l, tutorial: true }];
    return { ok: true, count: demo.shortlist.length };
  }),
  mock('DELETE', '/api/jobs/shortlist/:id', (p) => {
    const id = lastSegment(p);
    demo.shortlist = demo.shortlist.filter((l) => l.id !== id);
    return { ok: true, count: demo.shortlist.length };
  }),
  // Go to item for a listing (harden-assistant H5): the demo has no stored listings, and real ones never show.
  mock('GET', '/api/jobs/listing/:id', () => {
    throw new ApiError({ status: 404, kind: 'http', message: "There's no such listing any more." });
  }),
  server('GET', '/api/jobs/watchlist'),
  mock('PUT', '/api/jobs/watchlist', (_p, b) => cfg.demoSaveWatchlist(b)),
  // Feedback and learning: tutorial feedback is never recorded or trained on
  server('GET', '/api/feedback'),
  mock('POST', '/api/feedback', (_p, body) => {
    const b = (body ?? {}) as { job_id?: string; kind?: string };
    return { id: nextId(), created: true, has_features: false, kind: b.kind ?? 'save', job_id: b.job_id ?? '', removed: [], unsaved: false };
  }),
  mock('DELETE', '/api/feedback/:id', () => ({ ok: true })),
  mock('GET', '/api/learning/status', () => cfg.demoLearningStatus()),
  mock('POST', '/api/learning/retrain', () => cfg.demoRetrain(sandbox.delayMs)),
  mock('PUT', '/api/learning/settings', (_p, b) => cfg.demoLearningSettings(b)),
  // Saved searches and notifications: one demo store (T3) behind T2a's Save this search, Run now and
  // the bell and T2c's Settings → Saved searches (edit, pause, delete)
  mock('GET', '/api/saved-searches', () => jobsDemo.savedList()),
  mock('POST', '/api/saved-searches', (_p, body) => jobsDemo.createSaved(body)),
  mock('PUT', '/api/saved-searches/:id', (p, b) => jobsDemo.updateSaved(p, b)),
  mock('DELETE', '/api/saved-searches/:id', (p) => jobsDemo.removeSaved(p)),
  mock('POST', '/api/saved-searches/:id/run', (p) => jobsDemo.runSaved(p, sandbox.delayMs)),
  mock('POST', '/api/saved-searches/:id/cancel', (p) => jobsDemo.cancelSaved(p)),
  mock('GET', '/api/search-runs/:id', (p) => jobsDemo.runResults(p)),
  mock('GET', '/api/notifications', () => jobsDemo.notifications()),
  mock('POST', '/api/notifications/read-all', () => jobsDemo.readAll()),
  mock('POST', '/api/notifications/:id/read', (p) => jobsDemo.readOne(p)),
  // Portals (T2c) and preferences: one demo store (T3) for Jobs' drawer and Settings → Preferences
  server('GET', '/api/portals'),
  mock('PUT', '/api/portals/:id', (p, b) => cfg.demoSetPortal(p, b)),
  // Read hard pages (desktop-security-hardening D5): shown as it is, never changed by a tutorial.
  server('GET', '/api/fetch-fallback'),
  block('PUT', '/api/fetch-fallback'),
  // job-index: the company list and the refresh status are read for real; changing them is never
  // part of a tutorial (blocked).
  server('GET', '/api/companies'),
  server('GET', '/api/jobs/index/status'),
  block('POST', '/api/companies/resolve'),
  block('POST', '/api/companies'),
  block('PATCH', '/api/companies/:id'),
  block('DELETE', '/api/companies/:id'),
  block('POST', '/api/companies/:id/restore'),
  block('POST', '/api/companies/:id/retry'),
  block('POST', '/api/companies/restore-seed'),
  block('POST', '/api/jobs/index/refresh'),
  block('POST', '/api/jobs/index/cancel'),
  // job-index phase B: the interval is read for real, never changed in a tutorial; a tutorial is
  // not a visit to Jobs (New since your last visit stays the user's).
  server('GET', '/api/jobs/index/settings'),
  block('PUT', '/api/jobs/index/settings'),
  block('POST', '/api/jobs/visit'),
  block('POST', '/api/jobs/visit/seen'),
  // job-index phase E: the aggregators are read for real; keys and the place never change in a tutorial.
  server('GET', '/api/aggregators'),
  block('PUT', '/api/aggregators/config'),
  block('PUT', '/api/aggregators/:id/key'),
  block('DELETE', '/api/aggregators/:id/key'),
  block('POST', '/api/aggregators/:id/test'),
  mock('GET', '/api/preferences', () => jobsDemo.preferences()),
  mock('PUT', '/api/preferences', (_p, body) => jobsDemo.savePreferences(body)),
  // Outreach and inbox (T2c): a demo Gmail, demo applications, contacts, drafts and replies.
  // Connecting Gmail is never mocked: the Connections tutorial shows it disabled.
  mock('GET', '/api/outreach', () => comms.demoOutreachOverview()),
  // Track applications from Gmail: no demo emails; every action is the real app's only.
  mock('GET', '/api/tracking', () => ({ settings: { enabled: false, chosen: null, interval_min: 15, gmail_connected: false, last_check_ms: null, last_moved: 0, last_error: null, next_check_ms: null, running: false, ai_match_threshold: 0.8 }, items: [], unread: 0, waiting: 0, wait_cause: null, needs_you: 0, agent_ready: true })),
  mock('GET', '/api/tracking/log', () => ({ entries: [], next_before: null, counts: { moved: 0, no_change: 0, needs_you: 0, skipped: 0, waiting: 0, undone: 0 } })),
  // pipeline-card-details: a demo card's details show its demo emails and contacts.
  mock('GET', '/api/pipeline/mail', () => ({ missions: {} })),
  mock('GET', '/api/applications/:id/related', (p) => comms.demoRelated(p)),
  block('PATCH', '/api/tracking/settings'),
  block('POST', '/api/tracking/check'),
  block('POST', '/api/tracking/read-all'),
  block('POST', '/api/tracking/:id/undo'),
  block('POST', '/api/tracking/:id/confirm'),
  block('POST', '/api/tracking/:id/assign'),
  block('POST', '/api/tracking/:id/dismiss'),
  block('POST', '/api/tracking/:id/not-job'),
  block('POST', '/api/tracking/:id/read'),
  block('PUT', '/api/mail/account'),
  // Test connection signs in to the real Gmail: never in a tutorial.
  block('POST', '/api/mail/test'),
  mock('DELETE', '/api/mail/account', () => comms.demoDisconnectMail()),
  mock('PATCH', '/api/mail/settings', (_p, b) => comms.demoMailSettings(b)),
  mock('POST', '/api/contacts', (_p, b) => comms.demoAddContact(b)),
  mock('DELETE', '/api/contacts/:id', (p) => comms.demoRemoveContact(p)),
  mock('POST', '/api/emails/draft', (_p, b) => comms.demoDraft(b)),
  mock('PATCH', '/api/emails/:id', (p, b) => comms.demoEditEmail(p, b)),
  mock('DELETE', '/api/emails/:id', (p) => comms.demoDeleteEmail(p)),
  mock('POST', '/api/emails/:id/polish', (p) => comms.demoPolish(p)),
  mock('POST', '/api/emails/:id/send', (p) => comms.demoSend(p)),
  // A real check takes a few seconds: the demo one too, so the busy state and elapsed time show.
  mock('POST', '/api/inbox/check', async () => {
    await wait(sandbox.delayMs);
    return comms.demoCheckInbox();
  }),
  mock('POST', '/api/replies/:id/seen', (p) => comms.demoMarkSeen(p)),
  mock('GET', '/api/sentiment', () => comms.demoSentiment()),
  // Letters (T2c): demo recommenders and letters; render, approve and send are dry runs.
  mock('GET', '/api/letters', () => comms.demoLettersOverview()),
  mock('POST', '/api/recommenders', (_p, b) => comms.demoAddRecommender(b)),
  mock('PUT', '/api/recommenders/:id', (p, b) => comms.demoUpdateRecommender(p, b)),
  mock('DELETE', '/api/recommenders/:id', (p) => comms.demoRemoveRecommender(p)),
  mock('POST', '/api/letters/generate', (_p, b) => comms.demoGenerateLetter(b)),
  mock('PATCH', '/api/letters/:id', (p, b) => comms.demoEditLetter(p, b)),
  mock('DELETE', '/api/letters/:id', (p) => comms.demoRemoveLetter(p)),
  mock('POST', '/api/letters/:id/render', (p) => comms.demoRenderLetter(p)),
  mock('POST', '/api/letters/:id/approve', (p) => comms.demoApproveLetter(p)),
  mock('POST', '/api/letters/:id/send', (p) => comms.demoSendLetter(p)),
  // Generators and documents (T2b): demo drafts; a demo approval is only a flag in memory
  mock('POST', '/api/generate/:id', (p, b) => rd.demoGenerate(p, b)),
  mock('GET', '/api/generate/jobs/:id', (p) => rd.demoGenJob(p)),
  mock('DELETE', '/api/generate/jobs/:id', (p) => rd.demoCancelGen(p)),
  mock('GET', '/api/documents', (p) => rd.demoDocs(p)),
  mock('GET', '/api/documents/:id', (p) => rd.demoDoc(p)),
  mock('PUT', '/api/documents/:id', (p, b) => rd.demoEditDoc(p, b)),
  mock('POST', '/api/documents/:id/approve', (p) => rd.demoApproveDoc(p)),
  mock('POST', '/api/documents/:id/regenerate', (p) => rd.demoRegenerate(p)),
  block('GET', '/pdf/doc/:id'),
  // The Documents library (add-documents-library D15): the fixed demo items plus this session's
  // demo documents, letters and emails. Read-only, like the real routes.
  mock('GET', '/api/library', (p) => lib.demoLibraryList(p)),
  mock('GET', '/api/library/:kind/:id', (p) => lib.demoLibraryGet(p)),
  // Your links and resume (add-onboarding-sources, D23): Jordan Sample's demo sources and demo
  // resume. The upload is never sent (requestUpload reports 0, 50 and 100 % and answers from here).
  mock('GET', '/api/profile/sources', () => src.demoSources()),
  mock('PUT', '/api/profile/sources', (_p, b) => src.demoSaveSources(b)),
  mock('POST', '/api/profile/imports', () => src.demoUpload(sandbox.delayMs)),
  mock('GET', '/api/profile/imports/:id', (p) => src.demoImportGet(p)),
  mock('DELETE', '/api/profile/imports/:id', (p) => src.demoImportDelete(p)),
  mock('POST', '/api/profile/imports/:id/apply', (p, b) => src.demoApply(p, b)),
  // Auto-apply (add-auto-apply D28): a demo session on a fictional ATS. Every route is answered here:
  // no browser is opened, nothing is filled or sent, and the event stream is never opened (the store
  // polls the demo session instead). Specific rows first, so `/api/apply/:id/...` never shadows them.
  mock('GET', '/api/apply/missions', () => ap.demoApplyMissions(rd.demoApps())),
  mock('GET', '/api/apply/current', () => ap.demoApplyCurrent()),
  mock('GET', '/api/apply/defaults', () => ap.demoApplyDefaults()),
  mock('PUT', '/api/apply/defaults', (_p, b) => ap.demoSaveApplyDefaults(b)),
  mock('GET', '/api/apply/fill-all', () => ap.demoFillAll()),
  mock('PUT', '/api/apply/fill-all', (_p, b) => ap.demoSaveFillAll(b)),
  // desktop-first-run D6: the browser choice is shown but never saved, launched or reset.
  mock('GET', '/api/apply/browser', () => ap.demoApplyBrowser()),
  mock('PUT', '/api/apply/browser', () => ap.demoApplyBrowser()),
  mock('POST', '/api/apply/browser/test', () => ({ ok: true })),
  mock('POST', '/api/apply/browser/permission', () => ({ ok: true })),
  mock('DELETE', '/api/apply/browser/profile', () => ({ ok: true })),
  mock('GET', '/api/apply/attempts', () => ap.demoApplyAttempts()),
  mock('GET', '/api/apply/attempts/:id/screenshot', () => ({})),
  mock('GET', '/api/apply/sessions/:id', (p) => ap.demoApplySession(p)),
  mock('GET', '/api/apply/sessions/:id/events', () => ({})),
  mock('POST', '/api/apply/sessions/:id/fill-overrides', (p, b) => ap.demoApplyOverrides(p, b)),
  mock('POST', '/api/apply/sessions/:id/rescan', (p) => ap.demoApplyRescan(p)),
  mock('POST', '/api/apply/sessions/:id/submit', (p, b) => ap.demoApplySubmit(p, b)),
  mock('POST', '/api/apply/sessions/:id/cancel', (p) => ap.demoApplyCancel(p)),
  mock('POST', '/api/apply/sessions/:id/focus', () => ap.demoApplyFocus()),
  mock('POST', '/api/apply/sessions/:id/mark-applied', (p) => ap.demoApplyMarkApplied(p)),
  mock('GET', '/api/apply/:id/details', (p) => ap.demoApplyDetails(p)),
  mock('POST', '/api/apply/:id/start', (p) => ap.demoApplyStart(p)),
  // Privacy and data (T2c): a demo export bundle and demo audit rows; Delete everything never runs.
  mock('POST', '/api/export', () => cfg.demoExport(sandbox.delayMs)),
  block('POST', '/api/delete-all'),
  mock('GET', '/api/audit-log', (p) => cfg.demoAuditLog(p)),
  // Local tools (desktop-security-hardening D6): the real list is read-only; Rescan waits for real use.
  server('GET', '/api/tools/status'),
  block('POST', '/api/tools/rescan'),
  // The PDF text reader (desktop-core-portable D6): shown as it is; the choice waits for real use.
  server('GET', '/api/tools/pdf-text'),
  block('PUT', '/api/tools/pdf-text'),
  // First-run setup (desktop-first-run D2, D3, D7): the status is read as it is; a restore and the
  // PDF engine download wait for real use.
  server('GET', '/api/setup/status'),
  block('POST', '/api/import'),
  block('POST', '/api/import/check'),
  block('DELETE', '/api/import/check'),
  block('POST', '/api/import/replace'),
  block('POST', '/api/tools/latex/warmup'),
  // The global assistant (add-assistant D15): the demo assistant on the demo profile.
  mock('GET', '/api/assistant/status', () => asst.demoAssistantStatus()),
  mock('GET', '/api/assistant/threads', () => asst.demoAssistantThreads()),
  mock('GET', '/api/assistant/threads/:id', (p) => asst.demoAssistantThread(p)),
  mock('DELETE', '/api/assistant/threads/:id', (p) => asst.demoAssistantDeleteThread(p)),
  mock('POST', '/api/assistant', (_p, b) => asst.demoAssistantSend(b)),
  mock('POST', '/api/assistant/accept', (_p, b) => asst.demoAssistantAccept(b)),
  mock('POST', '/api/assistant/reject', (_p, b) => asst.demoAssistantReject(b)),
  mock('POST', '/api/assistant/undo', (_p, b) => asst.demoAssistantUndo(b)),
  // add-assistant-auto-accept: the demo switch and Undo all (the real setting never changes here).
  mock('PUT', '/api/assistant/settings', (_p, b) => asst.demoAssistantSettings(b)),
  mock('POST', '/api/assistant/undo-all', (_p, b) => asst.demoAssistantUndoAll(b)),
  // assistant-full-coverage: a user-gated card's check and done (the demo send itself is Outreach's mock).
  mock('POST', '/api/assistant/gate', (_p, b) => asst.demoAssistantGate(b)),
  mock('POST', '/api/assistant/gate-done', (_p, b) => asst.demoAssistantGateDone(b)),
];

/** A rule's pattern as a regex: every `:name` segment (`:id`, `:kind`) matches one path segment. */
export const patternRe = (pattern: string): RegExp => new RegExp(`^${pattern.replace(/:[a-z_]+/g, '[^/]+')}$`);
const compiled = SANDBOX_ROUTES.map((r) => ({ rule: r, re: patternRe(r.pattern) }));

/** The rule for a request, or null (unclassified: blocked). */
export function classify(method: Method, path: string): Rule | null {
  const p = path.split('?')[0] ?? path;
  return compiled.find((c) => c.rule.method === method && c.re.test(p))?.rule ?? null;
}

// ------------------------------------------------------------------ on / off

const unknown = new Set<string>();
const active = signal(false);
/** One per sandbox session: a demo answer from an earlier session is never delivered (r12 a8-1). */
let session = 0;

/** The tutorial ended while a demo answer was on its way: the call is cancelled, never answered. */
const ended = () => new ApiError({ status: 0, kind: 'aborted', message: 'Cancelled: the tutorial ended' });

const wait = (ms: number, sig?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0) return void queueMicrotask(resolve);
    const t = setTimeout(resolve, ms);
    sig?.addEventListener('abort', () => clearTimeout(t), { once: true });
  });

function intercept(method: Method, path: string, body: unknown): Intercept {
  const rule = classify(method, path);
  if (!rule) {
    unknown.add(`${method} ${path.split('?')[0]}`);
    return { kind: 'block' };
  }
  if (rule.mode === 'mock' && rule.mock) {
    const fn = rule.mock;
    const mine = session;
    // Round 12 (a8-1, SAFETY): a demo answer still on its way when the sandbox stops (Exit, Esc,
    // Done) used to land after the stage's real reload, so a demo card (the demo Gmail, with a live
    // Disconnect) stayed on screen. It is cancelled instead: no demo data outlives its sandbox.
    const live = () => {
      if (mine !== session || !active.get()) throw ended();
    };
    return {
      kind: 'mock',
      run: async (sig) => {
        // A short, visible "working" moment, like the real call (0 in unit tests).
        await wait(sandbox.delayMs, sig);
        live();
        const out = await fn(path, body);
        live();
        return out;
      },
    };
  }
  return rule.mode === 'server' ? { kind: 'server' } : { kind: 'block' };
}

export const sandbox = {
  /** Whether the demo sandbox is on (the shell shows the "Tutorial · demo data" banner). */
  active,
  /** How long a mocked call takes, so busy states show as they do for real. */
  delayMs: 700,

  start(): void {
    if (active.get()) return;
    session++;
    demo = { shortlist: [], seq: 0 };
    comms.resetComms();
    cfg.resetSettings();
    src.resetSources();
    asst.resetAssistant();
    ap.resetApply();
    unknown.clear();
    setInterceptor(intercept);
    active.set(true);
    emit(HUD_EVENTS.sandbox, { on: true });
  },

  /** Drop every demo item; stages listening for the event reload their real data. */
  stop(): void {
    if (!active.get()) return;
    session++;
    setInterceptor(null);
    demo = { shortlist: [], seq: 0 };
    comms.resetComms();
    cfg.resetSettings();
    src.resetSources();
    asst.resetAssistant();
    ap.resetApply();
    active.set(false);
    emit(HUD_EVENTS.sandbox, { on: false });
  },

  /** Requests seen in tutorial mode that no rule classifies (blocked). */
  unclassified(): string[] {
    return [...unknown];
  },
};
