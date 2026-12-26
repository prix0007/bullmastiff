import type { ApplyBrowserDoc, ApplyDefaults, ApplyField, FillAllDoc, ApplySnapshot, ApplyState, Application, DetailsDoc, MissionsDoc, OverridesRequest } from '../../api';

/**
 * Auto-apply to a listing (add-auto-apply, design D28): a fictional demo session on a fictional ATS.
 * Everything is in memory: no browser is opened and nothing is sent. The employer is "Demo
 * Robotics", the host `demo-ats.example.com` (a reserved example domain), and the person is the
 * tutorials' Jordan Sample. The session steps detecting → opening → filling → needs_input on 400 ms
 * steps, computed from the time since start (no timer outlives the sandbox).
 */
export const DEMO_APPLY_HOST = 'demo-ats.example.com';
export const DEMO_APPLY_EMPLOYER = 'Demo Robotics';
export const DEMO_APPLY_ATS_LABEL = 'Greenhouse (demo)';
export const DEMO_APPLY_URL = 'https://demo-ats.example.com/demo-robotics/jobs/4001';
export const DEMO_APPLY_RESUME = 'Jordan-Sample-Demo-Robotics-Resume.pdf';
export const DEMO_APPLY_STEP_MS = 400;
export const DEMO_APPLY_WARNING = 'Tutorial: nothing was sent.';
const SID = 'ap-1765000000000-d3e0a1';
const DRAFT_ID = 'tutorial-answers-draft';

const field = (f: Partial<ApplyField> & Pick<ApplyField, 'id' | 'key' | 'group' | 'label' | 'value' | 'source' | 'status'>): ApplyField => ({
  control: 'text',
  required: false,
  options: null,
  max_length: null,
  blocking: false,
  note: null,
  site_error: null,
  can_save_default: false,
  can_decline: false,
  draft_doc_id: null,
  draft_version: null,
  ...f,
});

/** The demo form's fields, as they stand after filling. */
export const DEMO_APPLY_FIELDS: readonly ApplyField[] = [
  field({ id: 'f01', key: 'first_name', group: 'about', label: 'First Name', required: true, value: 'Jordan', source: 'profile', status: 'filled' }),
  field({ id: 'f02', key: 'last_name', group: 'about', label: 'Last Name', required: true, value: 'Sample', source: 'profile', status: 'filled' }),
  field({ id: 'f03', key: 'email', group: 'about', control: 'email', label: 'Email', required: true, value: 'jordan.sample@example.com', source: 'profile', status: 'filled' }),
  field({ id: 'f04', key: 'phone', group: 'about', control: 'tel', label: 'Phone', value: '+1 555 010 0199', source: 'profile', status: 'filled' }),
  field({ id: 'f05', key: 'linkedin', group: 'links', label: 'LinkedIn Profile', value: 'https://linkedin.com/in/demo-jordan-sample', source: 'profile', status: 'filled' }),
  field({ id: 'f06', key: 'resume', group: 'documents', control: 'file', label: 'Resume/CV', required: true, value: DEMO_APPLY_RESUME, source: 'resume', status: 'filled' }),
  field({
    id: 'f07',
    key: 'custom_question',
    group: 'questions',
    control: 'textarea',
    label: 'Why do you want to work at Demo Robotics?',
    required: true,
    value: 'I enjoy turning demo research into clear visual designs, and the demo role asks for exactly that.',
    source: 'draft_answer',
    status: 'needs_review',
    note: 'A draft from your profile: read it, then use it or change it.',
    draft_doc_id: DRAFT_ID,
    draft_version: 1,
  }),
  field({ id: 'f08', key: 'work_authorized', group: 'eligibility', control: 'select', label: 'Are you authorised to work where the job is?', required: true, value: 'Yes', options: [{ value: 'Yes', label: 'Yes' }, { value: 'No', label: 'No' }], source: 'preference', status: 'filled', can_save_default: true }),
  field({ id: 'f09', key: 'notice_period', group: 'eligibility', label: 'What is your notice period?', required: true, value: '', source: 'needs_you', status: 'needs_input', max_length: 60, can_save_default: true, note: 'Not in your Preferences yet.' }),
  field({
    id: 'f10',
    key: 'eeo_gender',
    group: 'self_id',
    control: 'select',
    label: 'Gender',
    value: '',
    options: [
      { value: 'female', label: 'Female' },
      { value: 'male', label: 'Male' },
      { value: 'decline', label: 'Decline To Self Identify' },
    ],
    source: 'needs_you',
    status: 'left_for_you',
    can_save_default: true,
    can_decline: true,
    note: 'Voluntary: left for you to answer, or decline.',
  }),
];

const STEPS: ReadonlyArray<[ApplyState, string]> = [
  ['detecting', 'Starting the browser'],
  ['opening', 'Opening the listing'],
  ['filling', 'Filling 10 fields'],
];

interface Demo {
  app_id: string;
  job: string;
  started: number;
  fields: ApplyField[];
  rev: number;
  seq: number;
  /** Once filling is over, the state the user's actions set (null while still stepping). */
  state: ApplyState | null;
  submitted_ms: number | null;
}

let demo: Demo | null = null;

/** Drop the demo session (the sandbox turned on or off). */
export function resetApply(): void {
  demo = null;
}

const clone = <T>(v: T): T => structuredClone(v);
const seg = (path: string, fromEnd = 1) => decodeURIComponent(path.split('?')[0]?.split('/').at(-fromEnd) ?? '');

const isBlocking = (f: ApplyField): boolean => (f.required && ['needs_input', 'needs_review', 'fill_failed', 'site_error'].includes(f.status)) || f.status === 'needs_review';

function stateOf(d: Demo): ApplyState {
  if (d.state) return d.state;
  const i = Math.floor((Date.now() - d.started) / DEMO_APPLY_STEP_MS);
  if (i < STEPS.length) return STEPS[i]![0];
  d.state = d.fields.some(isBlocking) ? 'needs_input' : 'review';
  d.seq += 1;
  return d.state;
}

function view(d: Demo): ApplySnapshot {
  const state = stateOf(d);
  const filling = !['review', 'needs_input', 'submitted', 'cancelled'].includes(state);
  const fields = filling ? [] : d.fields.map((f) => ({ ...f, blocking: isBlocking(f) }));
  const blocking = fields.filter((f) => f.blocking).map((f) => ({ field_id: f.id, reason: f.status === 'needs_review' ? ('needs_review' as const) : ('needs_input' as const) }));
  const step = STEPS.find(([s]) => s === state)?.[1] ?? (state === 'submitted' ? 'Submitted (tutorial: nothing was sent)' : state === 'cancelled' ? 'Cancelled' : 'Check what was filled');
  const done = state === 'submitted';
  return {
    session_id: SID,
    attempt_id: SID,
    app_id: d.app_id,
    job: d.job,
    company: DEMO_APPLY_EMPLOYER,
    ats: 'greenhouse',
    ats_label: DEMO_APPLY_ATS_LABEL,
    listing_url: DEMO_APPLY_URL,
    apply_url: DEMO_APPLY_URL,
    target_host: DEMO_APPLY_HOST,
    employer: 'demo-robotics',
    state,
    state_since_ms: d.started,
    started_ms: d.started,
    step,
    progress: state === 'filling' ? { done: 4, total: 10 } : null,
    review_rev: d.rev,
    fields,
    blocking,
    counts: {
      filled: fields.filter((f) => f.status === 'filled').length,
      needs_you: blocking.length,
      skipped: fields.filter((f) => f.status === 'skipped').length,
    },
    documents: { resume: { file: DEMO_APPLY_RESUME }, cover_letter: { status: 'none', doc_id: null, version: null }, answers_approved_id: null, answers_draft_id: DRAFT_ID },
    handoff: null,
    site_errors: [],
    result: done ? { submitted_ms: d.submitted_ms ?? Date.now(), submitted_by: 'app', attempt_id: SID, screenshot_url: null, warnings: [DEMO_APPLY_WARNING], applied: false, needs_mark_applied: false } : null,
    error: state === 'cancelled' ? { code: 'cancelled', message: 'Cancelled. Nothing was sent.', retryable: true } : null,
    can_cancel: !['submitted', 'cancelled'].includes(state),
    can_submit: state === 'review',
    submit_label: `Submit application to ${DEMO_APPLY_EMPLOYER}`,
    cooldown_until_ms: null,
    event_seq: d.seq,
    claude: { connected: false, asked: 0, used: 0, failed: false, calls: 0 },
    fill_all: false,
    pages_done: 0,
    page_line: null,
    trail: [],
    captcha_waiting: false,
  };
}

function current(): Demo {
  if (!demo) demo = { app_id: 'tutorial-app', job: 'Demo Robotics Visual Designer', started: Date.now(), fields: clone([...DEMO_APPLY_FIELDS]), rev: 1, seq: 1, state: null, submitted_ms: null };
  return demo;
}

/** GET /api/apply/missions: every demo mission is on the fictional demo ATS. */
export function demoApplyMissions(apps: readonly Pick<Application, 'id' | 'job'>[]): MissionsDoc {
  const live = demo && !['submitted', 'cancelled'].includes(stateOf(demo)) ? SID : null;
  return {
    browser: { available: true, reason: null },
    active_session_id: live,
    missions: apps.map((a) => ({
      app_id: a.id,
      job: a.job,
      company: DEMO_APPLY_EMPLOYER,
      supported: true,
      reason: null,
      ats: 'greenhouse',
      ats_label: DEMO_APPLY_ATS_LABEL,
      listing_url: DEMO_APPLY_URL,
      target_host: DEMO_APPLY_HOST,
      employer: 'demo-robotics',
      last_attempt: null,
      maybe_applied: null,
    })),
  };
}

/** POST /api/apply/{app_id}/start: a new demo session in `detecting`. */
export function demoApplyStart(path: string): ApplySnapshot {
  const app = seg(path, 2) || 'tutorial-app';
  demo = { app_id: app, job: 'Demo Robotics Visual Designer', started: Date.now(), fields: clone([...DEMO_APPLY_FIELDS]), rev: 1, seq: 1, state: null, submitted_ms: null };
  return view(demo);
}

export const demoApplySession = (_path: string): ApplySnapshot => view(current());

export const demoApplyCurrent = (): { session: ApplySnapshot | null } => {
  if (!demo) return { session: null };
  const s = view(demo);
  return { session: ['submitted', 'cancelled'].includes(s.state) ? null : s };
};

/** POST fill-overrides: set, accept_draft, skip, decline and reload on the demo fields. */
export function demoApplyOverrides(_path: string, body: unknown): ApplySnapshot {
  const d = current();
  const b = (body ?? {}) as Partial<OverridesRequest>;
  for (const o of b.overrides ?? []) {
    const f = d.fields.find((x) => x.id === o.field_id);
    if (!f) continue;
    if (o.action === 'set') Object.assign(f, { value: String(o.value ?? ''), source: 'you', status: 'filled', note: null });
    else if (o.action === 'accept_draft' && f.source === 'draft_answer') Object.assign(f, { status: 'filled', note: null });
    else if (o.action === 'skip' && !f.required) Object.assign(f, { value: '', source: 'skipped', status: 'skipped' });
    else if (o.action === 'decline' && f.can_decline) {
      const opt = f.options?.find((x) => /decline/i.test(x.label));
      if (opt) Object.assign(f, { value: opt.value, source: 'declined', status: 'filled', note: null });
    }
  }
  d.rev += 1;
  d.seq += 1;
  stateOf(d);
  if (d.state === 'review' || d.state === 'needs_input') d.state = d.fields.some(isBlocking) ? 'needs_input' : 'review';
  return view(d);
}

export function demoApplyRescan(_path: string): ApplySnapshot {
  const d = current();
  d.seq += 1;
  return view(d);
}

/** POST submit: a dry run. Nothing is sent anywhere. */
export function demoApplySubmit(_path: string, _body: unknown): ApplySnapshot {
  const d = current();
  d.state = 'submitted';
  d.submitted_ms = Date.now();
  d.seq += 1;
  return view(d);
}

export function demoApplyCancel(_path: string): ApplySnapshot {
  const d = current();
  if (d.state !== 'submitted') d.state = 'cancelled';
  d.seq += 1;
  return view(d);
}

export const demoApplyFocus = (): { ok: true } => ({ ok: true });

export function demoApplyMarkApplied(_path: string): ApplySnapshot {
  return view(current());
}

export const demoApplyAttempts = (): { attempts: [] } => ({ attempts: [] });

/** GET /api/apply/{app_id}/details: the demo person, copy-ready. */
export function demoApplyDetails(path: string): DetailsDoc {
  const app = seg(path, 2) || 'tutorial-app';
  const row = (key: DetailsDoc['rows'][number]['key'], label: string, value: string) => ({ key, label, value, source: 'profile' as const, copyable: true, note: null });
  return {
    app_id: app,
    job: 'Demo Robotics Visual Designer',
    company: DEMO_APPLY_EMPLOYER,
    listing_url: DEMO_APPLY_URL,
    rows: [
      row('full_name', 'Name', 'Jordan Sample'),
      row('first_name', 'First name', 'Jordan'),
      row('last_name', 'Last name', 'Sample'),
      row('email', 'Email', 'jordan.sample@example.com'),
      row('phone', 'Phone', '+1 555 010 0199'),
      row('location', 'Location', 'Springfield, Illinois'),
      row('linkedin', 'LinkedIn', 'https://linkedin.com/in/demo-jordan-sample'),
      row('portfolio', 'Website', 'https://jordan.example.com'),
    ],
    resume: { file: DEMO_APPLY_RESUME, download_url: '/tutorial/demo-resume.pdf' },
    cover_letter: { status: 'none', doc_id: null, text: null, pdf_url: null },
  };
}

const EMPTY_DEFAULTS: ApplyDefaults = { v: 1, work_authorized: null, needs_sponsorship: null, notice_period: null, salary_expectation: null, eeo: { gender: null, race: null, hispanic_latino: null, veteran: null, disability: null } };

/** GET /api/apply/defaults: nothing set (the learner's real answers are never shown in a tutorial). */
export const demoApplyDefaults = (): ApplyDefaults => clone(EMPTY_DEFAULTS);

/** PUT /api/apply/defaults: echoed, never stored. */
export const demoSaveApplyDefaults = (body: unknown): ApplyDefaults => clone((body ?? EMPTY_DEFAULTS) as ApplyDefaults);

/** GET|PUT /api/apply/browser (desktop-first-run D6): one demo browser; a choice is never stored. */
export const demoApplyBrowser = (): ApplyBrowserDoc => {
  const demo = { id: 'chromium', name: 'Chromium', path: '/Applications/Chromium.app/Contents/MacOS/Chromium', version: '120.0' };
  return { state: 'selected', found: [demo], selected: { ...demo, source: 'detected' }, overridden: false, message: null };
};

/** GET /api/apply/fill-all (apply-agent A7): off in every tutorial. */
export const demoFillAll = (): FillAllDoc => ({ enabled: false, since_ms: null });

/** PUT /api/apply/fill-all: echoed, never stored. */
export const demoSaveFillAll = (body: unknown): FillAllDoc => ({ enabled: !!(body as { enabled?: boolean } | null)?.enabled, since_ms: null });
