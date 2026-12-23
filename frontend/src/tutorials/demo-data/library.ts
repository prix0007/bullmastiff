/**
 * Demo data for "Find and copy your documents" (add-documents-library, design D15). Five fixed,
 * fictional items for "Demo Frontend Engineer · Example Corp", plus any demo document, letter or
 * email made earlier in the same sandbox session (read from the other demo stores). Filtered,
 * sorted and paged by the server's rules (D7). Nothing here is sent or stored.
 */
import { ApiError, type LibraryDoc, type LibraryItem, type LibraryKind, type LibraryPage, type LibraryStatus } from '../../api';
import { toPlainText } from '../../lib/clipboard';
import { approveLink, sourceLink } from '../../lib/deep-links';
import { demoLettersOverview, demoOutreachOverview } from './comms';
import { demoApps, demoDocs } from './resumes';

const HOUR = 3_600_000;
const MISSION = 'tutorial-lib-mission';
const JOB = 'Demo Frontend Engineer';
const COMPANY = 'Example Corp';

const KIND_LABEL: Record<LibraryKind, string> = {
  cover_letter: 'Cover letter',
  answers: 'Application answers',
  interview_prep: 'Interview prep',
  recommendation_letter: 'Recommendation letter',
  outreach_email: 'Email',
};
const STATUS_LABEL: Record<LibraryStatus, string> = { draft: 'Draft', in_review: 'In review', approved: 'Approved', sent: 'Sent', failed: 'Not sent' };
const KINDS = Object.keys(KIND_LABEL) as LibraryKind[];
const STATUSES = Object.keys(STATUS_LABEL) as LibraryStatus[];

interface Seed {
  id: string;
  kind: LibraryKind;
  variant?: 'initial' | 'follow_up' | null;
  title: string;
  mission_id: string | null;
  job: string | null;
  company: string | null;
  counterpart?: string | null;
  status: LibraryStatus;
  needs_approval: boolean;
  ago: number;
  text: string;
  subject?: string | null;
  items?: LibraryDoc['items'];
}

/** The fixed demo items (D15). Every name and company is fictional. */
const SEEDS: readonly Seed[] = [
  {
    id: 'tutorial-lib-cover',
    kind: 'cover_letter',
    title: `Cover letter · ${JOB}`,
    mission_id: MISSION,
    job: JOB,
    company: COMPANY,
    status: 'approved',
    needs_approval: false,
    ago: 2 * HOUR,
    text: `Dear ${COMPANY} hiring team,\n\nThis is a demo cover letter from the tutorial. I am applying for the ${JOB} role; in a demo role I built a demo dashboard used by every demo support agent.\n\nThank you for your time,\nJordan Sample`,
  },
  {
    id: 'tutorial-lib-answers',
    kind: 'answers',
    title: `Application answers · ${JOB}`,
    mission_id: MISSION,
    job: JOB,
    company: COMPANY,
    status: 'draft',
    needs_approval: true,
    ago: 5 * HOUR,
    text: `Why ${COMPANY}?\nThis is a demo answer: I want to work on a demo product used daily by demo developers.\n\nDescribe a hard project.\nThe demo profile has nothing that answers this yet.`,
    items: [
      { question: `Why ${COMPANY}?`, answered: true, note: null },
      { question: 'Describe a hard project.', answered: false, note: 'Add a project to your profile first.' },
    ],
  },
  {
    id: 'tutorial-lib-letter',
    kind: 'recommendation_letter',
    title: `Recommendation from Avery Demo · ${JOB}`,
    mission_id: MISSION,
    job: JOB,
    company: COMPANY,
    counterpart: 'Avery Demo',
    status: 'in_review',
    needs_approval: true,
    ago: 26 * HOUR,
    text: `To the hiring team at ${COMPANY},\n\nThis is a demo letter from the tutorial. I recommend Jordan Sample for the ${JOB} role.\n\nSincerely,\nAvery Demo`,
  },
  {
    id: 'tutorial-lib-email-sent',
    kind: 'outreach_email',
    variant: 'initial',
    title: `Following up on the ${COMPANY} role`,
    mission_id: MISSION,
    job: JOB,
    company: COMPANY,
    counterpart: 'Riley Example',
    status: 'sent',
    needs_approval: false,
    ago: 50 * HOUR,
    subject: `Following up on the ${COMPANY} role`,
    text: `Hi Riley,\n\nThis is a demo email from the tutorial. Nothing here was sent.\n\nBest,\nJordan`,
  },
  {
    id: 'tutorial-lib-email-draft',
    kind: 'outreach_email',
    variant: 'follow_up',
    title: `A short follow-up on the ${COMPANY} role`,
    mission_id: MISSION,
    job: JOB,
    company: COMPANY,
    counterpart: 'Riley Example',
    status: 'draft',
    needs_approval: false,
    ago: 1 * HOUR,
    subject: `A short follow-up on the ${COMPANY} role`,
    text: `Hi Riley,\n\nThis is a demo follow-up from the tutorial. Nothing here is sent.\n\nBest,\nJordan`,
  },
];

/** The comms demo store's own seed emails: not made in this session. */
const COMMS_SEED_EMAILS = new Set(['tutorial-email-1', 'tutorial-email-2']);

const excerptOf = (text: string) => {
  const one = toPlainText(text).replace(/\s+/g, ' ').trim();
  return [...one].length > 140 ? `${[...one].slice(0, 140).join('').trimEnd()}…` : one;
};

function toDoc(s: Seed, updated: number, linked = true): LibraryDoc {
  const base = { kind: s.kind, id: s.id, mission_id: s.mission_id, needs_approval: s.needs_approval };
  return {
    id: s.id,
    kind: s.kind,
    kind_label: s.kind === 'outreach_email' && s.variant === 'follow_up' ? 'Follow-up email' : KIND_LABEL[s.kind],
    variant: s.kind === 'outreach_email' ? s.variant ?? 'initial' : null,
    title: s.title,
    mission_id: s.mission_id,
    job: s.job,
    company: s.company,
    counterpart: s.counterpart ?? null,
    status: s.status,
    status_label: STATUS_LABEL[s.status],
    needs_approval: s.needs_approval,
    updated_at: new Date(updated).toISOString(),
    updated_ms: updated,
    excerpt: excerptOf(s.text),
    // Demo PDFs are never built (the sandbox blocks /pdf/doc): no download is offered for them.
    has_pdf: false,
    pdf_url: null,
    // The fixed items exist only here (no demo mission, letter or email holds them): no links.
    source_link: linked ? sourceLink(base) : null,
    approve_link: linked ? approveLink(base) : null,
    text: toPlainText(s.text),
    subject: s.kind === 'outreach_email' ? s.subject ?? '' : null,
    items: s.items ?? [],
    version: s.kind === 'outreach_email' ? null : updated,
  };
}

/** The fixed items, fresh (their times follow the clock). */
export function demoLibraryFixed(now = Date.now()): LibraryDoc[] {
  return SEEDS.map((s) => toDoc(s, now - s.ago, false));
}

/** The five fixed demo items, for tests and the tutorial's copy. */
export const DEMO_LIBRARY: readonly LibraryDoc[] = demoLibraryFixed();

/** Demo documents, letters and emails made earlier in this sandbox session. */
function madeInSession(): LibraryDoc[] {
  const out: LibraryDoc[] = [];
  const apps = new Map(demoApps().map((a) => [a.id, a]));
  for (const d of demoDocs('/api/documents').documents) {
    const app = d.app_id ? apps.get(d.app_id) : undefined;
    const job = d.job || app?.job || null;
    const s: Seed = { id: d.id, kind: d.kind, title: job ? `${KIND_LABEL[d.kind]} · ${job}` : KIND_LABEL[d.kind], mission_id: d.app_id, job, company: d.company, status: d.status, needs_approval: d.status !== 'approved', ago: 0, text: d.body, items: d.items };
    out.push(toDoc(s, d.updated_ms));
  }
  const letters = demoLettersOverview();
  const lApps = new Map((letters.demo_apps ?? []).map((a) => [a.id, a]));
  for (const l of letters.letters) {
    const r = letters.recommenders.find((x) => x.id === l.recommender_id);
    const job = l.app_id ? lApps.get(l.app_id)?.job ?? null : null;
    const status: LibraryStatus = l.status === 'sent_for_review' ? 'in_review' : l.status;
    const name = r?.name || 'the recommender';
    out.push(toDoc({ id: l.id, kind: 'recommendation_letter', title: `Recommendation from ${name}${job ? ` · ${job}` : ''}`, mission_id: l.app_id, job, company: null, counterpart: r?.name ?? null, status, needs_approval: status !== 'approved', ago: 0, text: l.body }, l.updated_ms));
  }
  const mail = demoOutreachOverview();
  const mApps = new Map((mail.demo_apps ?? []).map((a) => [a.id, a]));
  for (const m of mail.emails) {
    if (COMMS_SEED_EMAILS.has(m.id)) continue;
    const c = mail.contacts.find((x) => x.id === m.contact_id);
    const status: LibraryStatus = m.status;
    const subject = m.subject.replace(/\s+/g, ' ').trim();
    out.push(toDoc({ id: m.id, kind: 'outreach_email', variant: m.kind, title: subject || '(no subject)', mission_id: m.app_id, job: mApps.get(m.app_id)?.job ?? null, company: null, counterpart: c?.name ?? null, status, needs_approval: false, ago: 0, text: m.body, subject }, m.sent_ms ?? m.created_ms));
  }
  return out;
}

function all(): LibraryDoc[] {
  return [...demoLibraryFixed(), ...madeInSession()];
}

const refuse = (message: string, field?: string) => new ApiError({ status: 400, kind: 'http', message, field: field ?? null, body: { error: message, retryable: false, ...(field ? { field } : {}) } });

function list<T extends string>(raw: string | null, allowed: readonly T[], field: string, message: string): T[] {
  if (!raw) return [];
  const parts = raw.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.some((p) => !(allowed as readonly string[]).includes(p))) throw refuse(message, field);
  return parts as T[];
}

function intParam(raw: string | null, field: string, min: number, max: number, dflt: number, message: string): number {
  if (raw === null || raw === '') return dflt;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw refuse(message, field);
  return n;
}

/** The list row of a detail: everything but the text, subject, answers and version. */
function itemOf(d: LibraryDoc): LibraryItem {
  const item: Partial<LibraryDoc> = { ...d };
  delete item.text;
  delete item.subject;
  delete item.items;
  delete item.version;
  return item as LibraryItem;
}

const cmp = (a: string, b: string) => (a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0);
const tie = (a: LibraryItem, b: LibraryItem) => cmp(a.kind, b.kind) || cmp(a.id, b.id);

/** GET /api/library in the sandbox: the D7 filters, search, sorts and paging. */
export function demoLibraryList(path: string): LibraryPage {
  const p = new URLSearchParams(path.split('?')[1] ?? '');
  const kinds = list(p.get('kind'), KINDS, 'kind', 'kind must be one or more of cover_letter, answers, interview_prep, recommendation_letter, outreach_email');
  const statuses = list(p.get('status'), STATUSES, 'status', 'status must be one or more of draft, in_review, approved, sent, failed');
  const q = (p.get('q') ?? '').trim();
  if ([...q].length > 200) throw refuse('q is too long: at most 200 characters', 'q');
  const sort = p.get('sort') || 'updated_desc';
  if (!['updated_desc', 'updated_asc', 'title', 'job'].includes(sort)) throw refuse('sort must be updated_desc, updated_asc, title or job', 'sort');
  const limit = intParam(p.get('limit'), 'limit', 1, 200, 50, 'limit must be between 1 and 200');
  const offset = intParam(p.get('offset'), 'offset', 0, Number.MAX_SAFE_INTEGER, 0, 'offset must be 0 or more');
  const mission = p.get('mission_id');
  const job = p.get('job')?.toLowerCase();
  const needle = q.toLowerCase();
  const matches = all().filter((d) => {
    if (kinds.length && !kinds.includes(d.kind)) return false;
    if (statuses.length && !statuses.includes(d.status)) return false;
    if (mission && d.mission_id !== mission) return false;
    if (job && d.job?.toLowerCase() !== job) return false;
    if (needle && ![d.title, d.job, d.company, d.counterpart, d.subject, d.text].some((f) => (f ?? '').toLowerCase().includes(needle))) return false;
    return true;
  });
  matches.sort((a, b) => {
    if (sort === 'updated_asc') return a.updated_ms - b.updated_ms || tie(a, b);
    if (sort === 'title') return cmp(a.title, b.title) || tie(a, b);
    if (sort === 'job') {
      if (a.job === null && b.job !== null) return 1;
      if (b.job === null && a.job !== null) return -1;
      return cmp(a.job ?? '', b.job ?? '') || b.updated_ms - a.updated_ms || tie(a, b);
    }
    return b.updated_ms - a.updated_ms || tie(a, b);
  });
  const items = matches.slice(offset, offset + limit).map(itemOf);
  const next = offset + items.length;
  return { items, total: matches.length, limit, offset, next_offset: next < matches.length ? next : null };
}

/** GET /api/library/{kind}/{id} in the sandbox: the detail, or a 404 as the server gives. */
export function demoLibraryGet(path: string): LibraryDoc {
  const parts = path.split('?')[0]!.split('/');
  const id = decodeURIComponent(parts.at(-1) ?? '');
  const kind = decodeURIComponent(parts.at(-2) ?? '');
  const d = all().find((x) => x.id === id && x.kind === kind);
  if (!d) throw new ApiError({ status: 404, kind: 'http', message: 'document not found', body: { error: 'document not found', retryable: false } });
  return structuredClone(d);
}
