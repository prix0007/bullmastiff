import type { Application, DocKind, GeneratedDoc, GenJob, Keyword, Report, Run, RunRequest } from '../../api';
import { HUD_EVENTS } from '../../lib/events';

/**
 * Demo data and sandbox answers for the Resumes & documents tutorials (T2b, design D9, D10, D37).
 * Everything is fictional and fixed: an invented person ("Alex Demo"), invented companies, reserved
 * example domains and "Demo skill" names, so no demo resume claims a real skill. Nothing is built,
 * no model is called and nothing is stored: builds, edits, the chat and the generators are answered
 * here, in memory, and the state is dropped whenever the tutorial sandbox turns on or off.
 *
 * Canned texts are static strings labelled "Demo"; they are never applied to the learner's profile,
 * documents or mail (design D9), so the fact guard is not involved. The demo chat still shows one
 * proposal the guard refuses, to teach the honesty rule.
 */

// ------------------------------------------------------------------ fixed demo content

/** The job link the "Build from a job link" tutorial suggests (never fetched: the build is mocked). */
export const DEMO_LINK = 'https://jobs.demo.example.com/demo-visual-designer';

/** The job description the paste tutorials use. Its first line names the mission. */
export const DEMO_JD = [
  'Demo Interaction Designer at Placeholder Inc',
  'A fictional job description for the tutorial. Nothing here is a real job.',
  'You will use Demo skill A and Demo skill B every day, and Demo skill C for the design system.',
  'Nice to have: Demo skill D and Demo skill E.',
].join('\n');

/** The brief the "Describe the resume you want" tutorial suggests. */
export const DEMO_BRIEF = 'A one-page resume for demo design roles: put Demo skill A and Demo skill C first.';
export const DEMO_BRIEF_NAME = 'Demo brief resume';

/** The demo file "Batch builds from a file" uses: three demo links, a duplicate and a line that is not a link. */
export const DEMO_BATCH_FILE = 'demo-job-links.txt';
export const DEMO_BATCH_TEXT = [
  '# Demo job links for the tutorial (example domains: nothing is fetched)',
  'https://jobs.demo.example.com/demo-interaction-designer',
  'https://careers.sample.example.com/demo-ux-writer',
  'https://placeholder.example.test/jobs/demo-design-ops',
  'https://jobs.demo.example.com/demo-interaction-designer',
  'not a link (the batch skips it)',
].join('\n');

/** The question the chat tutorial suggests. */
export const DEMO_CHAT_QUESTION = 'Make my top bullet punchier.';

/** The served demo PDF (frontend/public/tutorial, built from tests/fixtures/tutorial-demo-resume.tex). */
export const DEMO_PDF = '/tutorial/demo-resume.pdf';

/** The demo profile has these skills; the demo resumes show the first three. */
const PROFILE = ['Demo skill A', 'Demo skill B', 'Demo skill C', 'Demo skill E'];
const ON_RESUME = ['Demo skill A', 'Demo skill B', 'Demo skill C'];
const ALL_TERMS = ['Demo skill A', 'Demo skill B', 'Demo skill C', 'Demo skill D', 'Demo skill E', 'Demo skill F'];

const kw = (surface: string): Keyword => ({ term: surface.toLowerCase(), surface, count: 1, weight: 1 });

/** The keyword scan of a pasted text: which demo skills it names, split as the real scan does. */
export function demoScan(text: string) {
  const low = text.toLowerCase();
  const found = ALL_TERMS.filter((t) => low.includes(t.toLowerCase()));
  const matched = found.filter((t) => ON_RESUME.includes(t)).map(kw);
  const cut = found.filter((t) => PROFILE.includes(t) && !ON_RESUME.includes(t)).map(kw);
  const gaps = found.filter((t) => !PROFILE.includes(t)).map(kw);
  const total = found.length;
  const pctOf = (n: number) => (total ? Math.round((1000 * n) / total) / 10 : 0);
  return { match_pct: pctOf(matched.length), claim_pct: pctOf(matched.length + cut.length), total_terms: total, matched, cut, gaps };
}

interface DemoLine {
  id: string;
  text: string;
  raw: string;
  section: string;
  overridden?: boolean;
  /** The profile's text, put back by Reset. */
  original: string;
}

const LINES: ReadonlyArray<Omit<DemoLine, 'raw' | 'original'>> = [
  { id: 'summary/0', section: 'Summary', text: 'Product designer (demo) who turns research into clear, tested interfaces.' },
  { id: 'exp/0/0', section: 'Experience · Placeholder Inc (demo)', text: 'Led the redesign of a demo checkout using Demo skill A.' },
  { id: 'exp/0/1', section: 'Experience · Placeholder Inc (demo)', text: 'Ran weekly usability sessions with Demo skill B.' },
  { id: 'exp/0/2', section: 'Experience · Placeholder Inc (demo)', text: 'Built a demo component library with Demo skill C.' },
  { id: 'skillgroup/0', section: 'Skills', text: 'Demo skill A, Demo skill B, Demo skill C' },
];

const freshLines = (): DemoLine[] => LINES.map((l) => ({ ...l, raw: l.text, original: l.text }));

type DemoApp = Application & { tutorial: true };

interface DemoSource {
  url: string;
  title: string;
  company: string;
}

function makeApp(id: string, job: string, now: number, opts: { source?: DemoSource; brief?: boolean; text?: string } = {}): DemoApp {
  const scan = demoScan(opts.text ?? DEMO_JD);
  const report = {
    match_pct: scan.match_pct,
    claim_pct: scan.claim_pct,
    verified_pct: 100,
    headline: 'Product Designer (demo)',
    total_terms: scan.total_terms,
    matched: scan.matched,
    cut: scan.cut,
    gaps: scan.gaps,
    unknown: [],
    trimmed: [],
    lost_in_pdf: [],
    pages: 1,
    confidence: [
      { surface: 'Demo skill A', confidence: 0.9, level: 'strong', evidence: '2 demo bullets' },
      { surface: 'Demo skill B', confidence: 0.7, level: 'good', evidence: '1 demo bullet' },
      { surface: 'Demo skill C', confidence: 0.5, level: 'some', evidence: 'skills line only' },
    ],
    confidence_score: 0.7,
    rounds: [
      { round: 1, label: 'Demo first pass', score: Math.max(0, scan.match_pct - 10) },
      { round: 2, label: 'Demo reorder', score: scan.match_pct, best: true },
    ],
    source: opts.source ? { ...opts.source, strategy: 'demo', quality: 0.92, checks: [] } : null,
    document: freshLines(),
    from_brief: !!opts.brief,
  } as unknown as Report;
  const slug = job.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return {
    id,
    job,
    slug,
    status: 'generated',
    notes: '',
    created_ms: now,
    updated_ms: now,
    builds: 1,
    downloads: 0,
    last_download_ms: null,
    jd_file: `tutorial/${slug}.txt`,
    pdf: 'tutorial/demo-resume.pdf',
    tex: `tutorial/${slug}.tex`,
    report,
    events: [],
    tutorial: true,
  };
}

/** The two demo missions every Resumes tutorial starts with. */
function seedApps(now: number): DemoApp[] {
  return [
    makeApp('tutorial-app-1', 'Demo Product Designer · Demo Co', now - 3_600_000, {
      source: { url: 'https://jobs.demo.example.com/product-designer', title: 'Demo Product Designer', company: 'Demo Co' },
      text: `${DEMO_JD}\nAlso Demo skill F.`,
    }),
    makeApp('tutorial-app-2', 'Demo UX Researcher · Sample Studio', now - 7_200_000),
  ];
}

// ------------------------------------------------------------------ the in-memory demo store

/** How long a demo build and a demo generator job take (ms): long enough to watch, short to wait. */
export const BUILD_MS = 3500;
export const REBUILD_MS = 1500;
export const GEN_MS = 2500;
/** Regenerating takes longer, so the learner has time to press Cancel (the tutorial teaches it there). */
export const REGEN_MS = 20_000;

interface DemoRun {
  id: string;
  job: string;
  started: number;
  duration: number;
  link: string | null;
  done?: { app_id: string };
  make: () => DemoApp;
}

interface DemoGen {
  id: string;
  kind: DocKind;
  app_id: string | null;
  started: number;
  cancelled: boolean;
  /** Regenerating replaces this document when the job ends. */
  replaces: string | null;
  duration: number;
  doc?: GeneratedDoc;
}

interface Store {
  apps: DemoApp[];
  runs: DemoRun[];
  threads: Record<string, unknown[]>;
  gens: DemoGen[];
  docs: GeneratedDoc[];
  seq: number;
}

let store: Store | null = null;

/** The clock (tests move it). */
export const resumesDemoClock = { now: () => Date.now() };

function db(): Store {
  if (!store) store = { apps: seedApps(resumesDemoClock.now()), runs: [], threads: {}, gens: [], docs: [], seq: 0 };
  return store;
}

const next = (p: string) => `tutorial-${p}-${++db().seq}`;

/** Drop all demo state (the sandbox turned on or off). */
export function resetResumesDemo(): void {
  store = null;
}

// The sandbox announces on and off; either way the demo starts over (design D7: nothing kept).
if (typeof window !== 'undefined') window.addEventListener(HUD_EVENTS.sandbox, () => resetResumesDemo());

const seg = (path: string, fromEnd = 1) => decodeURIComponent(path.split('?')[0]?.split('/').at(-fromEnd) ?? '');
const clone = <T>(v: T): T => structuredClone(v);

// ------------------------------------------------------------------ builds (design D10)

const LOG = ['Build slot acquired.', 'Scanning the job description (demo)', 'Choosing what is already in the demo profile', 'Typesetting the demo PDF'];

function runView(r: DemoRun): Run {
  const t = resumesDemoClock.now() - r.started;
  const queuedFor = Math.min(400, r.duration / 4);
  const steps = [...(r.link ? [`Fetching job link: ${r.link}`, 'Extraction accepted: Demo Visual Designer via demo (quality 0.92)'] : []), ...LOG];
  const log = [`Mission accepted: ${r.job}`, 'Queued; waiting for a build slot ...'];
  if (t < queuedFor) return { id: r.id, job: r.job, status: 'queued', log, app_id: null, error: null, started_ms: r.started, running_ms: null, finished_ms: null, position: 1 };
  const shown = Math.min(steps.length, 1 + Math.floor(((t - queuedFor) / (r.duration - queuedFor)) * steps.length));
  log.push(...steps.slice(0, shown));
  if (t < r.duration) return { id: r.id, job: r.job, status: 'running', log, app_id: null, error: null, started_ms: r.started, running_ms: r.started + queuedFor, finished_ms: null, position: null };
  if (!r.done) {
    const app = r.make();
    const s = db();
    s.apps = [app, ...s.apps.filter((a) => a.id !== app.id && a.job !== app.job)];
    r.done = { app_id: app.id };
  }
  log.push(...steps.slice(shown), 'Mission complete.');
  return { id: r.id, job: r.job, status: 'done', log, app_id: r.done.app_id, error: null, started_ms: r.started, running_ms: r.started + queuedFor, finished_ms: r.started + r.duration, position: null };
}

function startRun(job: string, link: string | null, duration: number, make: () => DemoApp): { run_id: string } {
  const r: DemoRun = { id: next('run'), job, started: resumesDemoClock.now(), duration, link, make };
  db().runs = [r, ...db().runs];
  return { run_id: r.id };
}

export function demoStartRun(body: unknown): { run_id: string } {
  const b = (body ?? {}) as RunRequest;
  const link = b.url?.trim() || null;
  const job = b.job?.trim() || (link ? 'Demo Visual Designer · Placeholder Inc' : 'Demo resume');
  const text = b.brief ?? b.jd ?? DEMO_JD;
  return startRun(job, link, BUILD_MS, () =>
    makeApp(next('built'), job, resumesDemoClock.now(), {
      ...(link ? { source: { url: link, title: 'Demo Visual Designer', company: 'Placeholder Inc' } } : {}),
      brief: !!b.brief,
      text,
    }),
  );
}

export const demoRuns = (): Run[] => db().runs.map(runView);

export function demoRun(path: string): Run {
  const r = db().runs.find((x) => x.id === seg(path));
  return r ? runView(r) : { id: seg(path), job: 'Demo', status: 'failed', log: ['Not a demo build.'], app_id: null, error: 'not found', started_ms: 0, running_ms: null, finished_ms: null, position: null };
}

/** A rebuild after an edit: the same mission, a short demo run. */
function rebuildRun(app: DemoApp): { run_id: string } {
  return startRun(app.job, null, REBUILD_MS, () => {
    app.updated_ms = resumesDemoClock.now();
    app.builds += 1;
    return app;
  });
}

// ------------------------------------------------------------------ missions

export const demoApps = (): Application[] => db().apps.map(clone);

const appOf = (id: string | null | undefined) => db().apps.find((a) => a.id === id);

export function demoApp(path: string): Application {
  return clone(appOf(seg(path)) ?? db().apps[0]!);
}

export function demoUpdateApp(path: string, body: unknown): Application {
  const a = appOf(seg(path)) ?? db().apps[0]!;
  const b = (body ?? {}) as { status?: Application['status']; notes?: string };
  if (b.status) a.status = b.status;
  if (typeof b.notes === 'string') a.notes = b.notes;
  a.updated_ms = resumesDemoClock.now();
  return clone(a);
}

export function demoRemoveApp(path: string): null {
  const s = db();
  s.apps = s.apps.filter((a) => a.id !== seg(path));
  return null;
}

export function demoRebuild(path: string): { run_id: string } {
  return rebuildRun(appOf(seg(path)) ?? db().apps[0]!);
}

/**
 * Add demo applications other tutorials need on the board (the Pipeline tutorial's cards), into the
 * one demo application store (T3). Idempotent: an id already there is left as it is.
 */
export function demoAddApps(seeds: ReadonlyArray<{ id: string; job: string; company: string; status: Application['status']; match: number }>): void {
  const s = db();
  const now = resumesDemoClock.now();
  const add = seeds
    .filter((x) => !s.apps.some((a) => a.id === x.id))
    .map((x, i) => {
      const app = makeApp(x.id, x.job, now - (i + 1) * 86_400_000);
      app.status = x.status;
      app.report = { ...app.report, match_pct: x.match };
      return app;
    });
  s.apps = [...s.apps, ...add];
}

// ------------------------------------------------------------------ batch builds (T3)

const isLink = (u: string) => /^https?:\/\/\S+$/i.test(u);

/** POST /api/batch/parse: comma- or newline-separated links, `#` comments, duplicates counted once. */
export function demoBatchParse(body: unknown): { valid: string[]; invalid: string[]; duplicates: number; truncated: number } {
  const text = String((body as { text?: unknown } | undefined)?.text ?? '');
  const items = text
    .split(/[\n,]/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
  const valid: string[] = [];
  const invalid: string[] = [];
  let duplicates = 0;
  for (const it of items) {
    if (!isLink(it)) invalid.push(it);
    else if (valid.includes(it)) duplicates += 1;
    else valid.push(it);
  }
  const max = 50;
  return { valid: valid.slice(0, max), invalid, duplicates, truncated: Math.max(0, valid.length - max) };
}

/** A readable demo mission name from a link (its last path part, then the host). */
function nameFromLink(url: string): string {
  try {
    const u = new URL(url);
    const last = u.pathname.split('/').filter(Boolean).at(-1) ?? 'job';
    const words = last.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    return `${words} · ${u.hostname}`;
  } catch {
    return 'Demo job';
  }
}

/** POST /api/batch: one demo build per link (2 at a time would be real; here each takes the demo build time). */
export function demoBatch(body: unknown): { queued: Array<{ url: string; run_id: string }>; rejected: Array<{ url: string; error: string }> } {
  const urls = ((body as { urls?: unknown } | undefined)?.urls ?? []) as unknown[];
  const queued: Array<{ url: string; run_id: string }> = [];
  const rejected: Array<{ url: string; error: string }> = [];
  urls.forEach((raw, i) => {
    const url = String(raw ?? '').trim();
    if (!isLink(url)) {
      rejected.push({ url, error: 'not an http(s) link' });
      return;
    }
    const job = nameFromLink(url);
    const { run_id } = startRun(job, url, BUILD_MS + i * 600, () => makeApp(next('built'), job, resumesDemoClock.now(), { source: { url, title: job.split(' · ')[0] ?? job, company: 'Demo company' } }));
    queued.push({ url, run_id });
  });
  return { queued, rejected };
}

// ------------------------------------------------------------------ click-to-edit (with Reset as undo)

export function demoEdit(body: unknown): { ok: true; run_id: string | null; rebuild_pending: boolean } {
  const b = (body ?? {}) as { app_id?: string | null; id?: string; text?: string; hide?: boolean; reset?: boolean; scope?: string };
  const app = appOf(b.app_id);
  const doc = (app?.report.document ?? []) as unknown as DemoLine[];
  const line = doc.find((l) => l.id === b.id);
  if (!app || !line) return { ok: true, run_id: null, rebuild_pending: false };
  if (b.reset) {
    line.text = line.original;
    line.raw = line.original;
    line.overridden = false;
  } else if (b.hide) {
    (app.report as unknown as { document: DemoLine[] }).document = doc.filter((l) => l !== line);
  } else if (typeof b.text === 'string') {
    line.text = b.text;
    if (b.scope === 'everywhere') {
      line.raw = b.text;
      line.original = b.text;
      line.overridden = false;
    } else line.overridden = true;
  }
  return { ok: true, ...rebuildRun(app), rebuild_pending: false };
}

// ------------------------------------------------------------------ the per-resume chat (no Claude call)

/** The chat says "Tutorial demo: Claude is not called" for this provider. */
export const demoChatStatus = () => ({ available: true, provider: 'tutorial', plan: null, can_connect: false });
/** The AI card in a tutorial: the demo provider, no key, no cost (desktop-ai-provider). */
export const demoAiStatus = () => ({
  provider: 'tutorial',
  model: null,
  key: { stored: false, last4: null, source: null, unchecked: false },
  cli: { found: false, signed_in: false, version: null, plan: null, outdated: false },
  state: 'ok',
});
export const demoAiUsage = () => ({ api_usd_estimate: 0, calls: 0, tokens: 0, cli_equivalent_usd: null, as_of: '', cap: null });

export function demoThreads(): Record<string, number> {
  return Object.fromEntries(Object.entries(db().threads).map(([k, v]) => [k, v.length]));
}

export const demoThread = (path: string) => ({ messages: clone(db().threads[seg(path)] ?? []) });

export function demoSaveThread(path: string, body: unknown) {
  const messages = ((body ?? {}) as { messages?: unknown[] }).messages ?? [];
  db().threads[seg(path)] = clone(messages);
  return { ok: true as const, count: messages.length };
}

export function demoDeleteThread(path: string) {
  delete db().threads[seg(path)];
  return { ok: true as const };
}

/** A canned reply with one proposal you can apply and one the fact guard refuses (a gap skill). */
export function demoChat(body: unknown) {
  const app = appOf(((body ?? {}) as { app_id?: string | null }).app_id);
  const doc = (app?.report.document ?? []) as unknown as DemoLine[];
  const top = doc.find((l) => l.id.startsWith('exp/')) ?? { id: 'exp/0/0', text: LINES[1]!.text, section: 'Experience' };
  return {
    reply: 'Demo reply (tutorial: no Claude call). Your top bullet can lead with the result. Here is a change you can apply, and one I could not suggest because it is not in your profile.',
    proposals: [
      {
        id: top.id,
        section: top.section,
        old_text: top.text,
        new_text: 'Redesigned the demo checkout with Demo skill A, so demo shoppers finish faster.',
        reason: 'Leads with the outcome, keeps the same facts (demo).',
        allowed: true,
      },
      {
        id: 'exp/0/1',
        section: top.section,
        old_text: LINES[2]!.text,
        new_text: 'Ran weekly usability sessions with Demo skill B and Demo skill D.',
        reason: 'The job asks for Demo skill D.',
        allowed: false,
        problem: 'Demo skill D is not in your profile, so it is never added (the honesty rule).',
      },
    ],
    document_available: true,
  };
}

// ------------------------------------------------------------------ generators (draft, edit, approve, regenerate)

const KIND_OF: Record<string, DocKind> = { 'cover-letter': 'cover_letter', answers: 'answers', 'interview-prep': 'interview_prep' };
const LABEL: Record<DocKind, string> = { cover_letter: 'Cover letter', answers: 'Application answers', interview_prep: 'Interview prep' };
const STEPS = ['Selecting evidence', 'Writing the demo draft', 'Checking every claim against the demo profile'];

const BODY: Record<DocKind, string> = {
  cover_letter: [
    'Dear Demo Co team,',
    '',
    'Demo cover letter (tutorial). I led the redesign of a demo checkout using Demo skill A and ran weekly usability sessions with Demo skill B. I would bring the same care to your demo product.',
    '',
    'Best regards,',
    'Alex Demo',
  ].join('\n'),
  answers: 'Demo answers (tutorial).\n\nWhy this role? I enjoy turning research into clear interfaces, as in my demo checkout redesign with Demo skill A.',
  interview_prep: 'Demo interview prep (tutorial).\n\n1. Walk through the demo checkout redesign (Demo skill A).\n2. Be ready to say you have not used Demo skill D: it is a gap, never claimed.',
};

function makeDoc(g: DemoGen, prev?: GeneratedDoc): GeneratedDoc {
  const app = appOf(g.app_id);
  const now = resumesDemoClock.now();
  const body = BODY[g.kind];
  return {
    id: prev?.id ?? next('doc'),
    kind: g.kind,
    label: LABEL[g.kind],
    app_id: g.app_id,
    job: app?.job ?? 'Demo mission',
    company: 'Demo Co',
    role: 'Demo Product Designer',
    questions: g.kind === 'answers' ? ['Why this role?'] : [],
    status: 'draft',
    watermarked: true,
    body,
    word_count: body.split(/\s+/).filter(Boolean).length,
    covered: ['Demo skill A', 'Demo skill B'],
    missing: ['Demo skill D'],
    notes: ['Demo draft: written for the tutorial, not generated.'],
    items: g.kind === 'answers' ? [{ question: 'Why this role?', answered: true }] : [],
    guard: { ok: true, problem: null, polish_requested: false, polish_applied: false, polish_note: null },
    polished: false,
    version: (prev?.version ?? 0) + 1,
    created_ms: prev?.created_ms ?? now,
    updated_ms: now,
    approved_ms: null,
    edited: false,
    pdf_url: '',
  };
}

function startGen(kind: DocKind, app_id: string | null, replaces: string | null) {
  const g: DemoGen = { id: next('gen'), kind, app_id, started: resumesDemoClock.now(), cancelled: false, replaces, duration: replaces ? REGEN_MS : GEN_MS };
  db().gens.push(g);
  return { job_id: g.id, state: 'running' as const, step: STEPS[0]! };
}

export function demoGenerate(path: string, body: unknown) {
  const b = (body ?? {}) as { app_id?: string };
  return startGen(KIND_OF[seg(path)] ?? 'cover_letter', b.app_id ?? null, null);
}

function genView(g: DemoGen): GenJob {
  const t = resumesDemoClock.now() - g.started;
  const base = { id: g.id, kind: g.kind, started_ms: g.started, elapsed_ms: Math.min(t, g.duration), error: null };
  if (g.cancelled) return { ...base, state: 'cancelled', step: 'Cancelled', steps: STEPS, document: null };
  if (t < g.duration) {
    const n = Math.min(STEPS.length, 1 + Math.floor((t / g.duration) * STEPS.length));
    return { ...base, state: 'running', step: STEPS[n - 1]!, steps: STEPS.slice(0, n), document: null };
  }
  if (!g.doc) {
    const s = db();
    const prev = g.replaces ? s.docs.find((d) => d.id === g.replaces) : undefined;
    g.doc = makeDoc(g, prev);
    s.docs = [g.doc, ...s.docs.filter((d) => d.id !== g.doc!.id)];
  }
  return { ...base, state: 'done', step: 'Done', steps: STEPS, document: clone(g.doc) };
}

const genOf = (path: string) => db().gens.find((g) => g.id === seg(path));

export function demoGenJob(path: string): GenJob {
  const g = genOf(path);
  return g ? genView(g) : { id: seg(path), kind: 'cover_letter', state: 'failed', step: '', steps: [], started_ms: 0, elapsed_ms: 0, document: null, error: { message: 'Not a demo job.', retryable: false } };
}

export function demoCancelGen(path: string): GenJob {
  const g = genOf(path);
  if (g && !g.doc) g.cancelled = true;
  return demoGenJob(path);
}

function query(path: string): URLSearchParams {
  return new URLSearchParams(path.split('?')[1] ?? '');
}

export function demoDocs(path: string): { documents: GeneratedDoc[] } {
  const q = query(path);
  const kind = q.get('kind');
  const app = q.get('app_id');
  return { documents: db().docs.filter((d) => (!kind || d.kind === kind) && (!app || d.app_id === app)).map(clone) };
}

/** The document, or a fresh demo draft (an unknown id never fails in the sandbox). */
function docOf(path: string, fromEnd = 1): GeneratedDoc {
  const s = db();
  const id = seg(path, fromEnd);
  let d = s.docs.find((x) => x.id === id);
  if (!d) {
    d = makeDoc({ id: 'demo', kind: 'cover_letter', app_id: null, started: 0, cancelled: false, replaces: null, duration: GEN_MS });
    s.docs.push(d);
  }
  return d;
}

export const demoDoc = (path: string): GeneratedDoc => clone(docOf(path));

export function demoEditDoc(path: string, body: unknown): GeneratedDoc {
  const d = docOf(path);
  const text = ((body ?? {}) as { body?: string }).body;
  if (typeof text === 'string') {
    d.body = text;
    d.word_count = text.split(/\s+/).filter(Boolean).length;
  }
  d.edited = true;
  d.status = 'draft';
  d.approved_ms = null;
  d.version += 1;
  d.updated_ms = resumesDemoClock.now();
  return clone(d);
}

/** A demo approval: nothing is sent or stored, the draft is only marked approved in memory. */
export function demoApproveDoc(path: string): GeneratedDoc {
  const d = docOf(path, 2);
  d.status = 'approved';
  d.watermarked = false;
  d.approved_ms = resumesDemoClock.now();
  d.version += 1;
  return clone(d);
}

export function demoRegenerate(path: string) {
  const d = docOf(path, 2);
  return startGen(d.kind, d.app_id, d.id);
}

/** Settings → Resume defaults during a tutorial (add-resume-build-options): demo choices only. */
export function demoResumeDefaults(): unknown {
  return {
    options: {},
    profile: {
      page_default: 1,
      headlines: ['Demo headline: product designer for demo teams'],
      summaries: ['Demo summary: a fictional designer used only in the tutorial.'],
      links: [{ label: 'demo.example.com', url: 'https://demo.example.com' }],
      sections: { summary: true, skills: true, experience: true, projects: true, education: true, certifications: false },
    },
    stale: 0,
  };
}
