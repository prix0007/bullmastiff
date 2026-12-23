/**
 * Demo data for the Outreach, Inbox and Letters tutorials (T2c, design D9). Everything is fictional
 * and fixed: invented people and companies, addresses only on reserved example domains, letters and
 * drafts that say they are demo text. It lives in memory, is reset whenever the sandbox starts or
 * stops (`resetComms`), and every item carries `tutorial: true`. Nothing here is ever sent, stored
 * or generated: the "polish" and the letter are canned text, never a model call.
 */
import { ApiError, type Application } from '../../api';
import { serverRefusal } from '../../stages/letters/logic';
import type { CatalogBullet, Contact, Letter, LettersOverview, MailView, OutreachEmail, OutreachOverview, Recommender, RecommenderInput, Reply, SentimentLabel, SentimentView } from '../../lib/outreach-api';

const DAY = 86_400_000;
const HOUR = 3_600_000;

/** The demo Gmail the tutorials send "from" (nothing is sent). */
export const DEMO_GMAIL = 'you@demo.example.com';
export const DEMO_LEARNER = 'Demo Learner';
/** The contact the Outreach tutorial suggests (Show me types it). */
export const DEMO_OUTREACH_CONTACT = { name: 'Sam Example', email: 'sam@demo.example.com', role: 'Demo recruiter' } as const;
/** The recommender the Letters tutorial suggests (Show me types it). */
export const DEMO_RECOMMENDER = { name: 'Alex Demo', email: 'alex@demo.example.com', title: 'Demo engineering lead', org: 'Sample Studio', relationship: 'Demo manager on the sample team', known_since: '2023' } as const;

export const DEMO_APP_IDS = ['tutorial-app-1', 'tutorial-app-2'] as const;

function demoApp(id: string, job: string, now: number): Application {
  return {
    id,
    job,
    slug: id,
    status: 'applied',
    notes: '',
    created_ms: now - 9 * DAY,
    updated_ms: now - 6 * DAY,
    builds: 1,
    downloads: 0,
    last_download_ms: null,
    jd_file: '',
    pdf: '',
    tex: '',
    report: { match_pct: 0, claim_pct: 0, verified_pct: null, headline: '', total_terms: 0, matched: [], cut: [], gaps: [], unknown: [], trimmed: [], lost_in_pdf: [], pages: 1, confidence: [], confidence_score: 0, rounds: [], source: null, document: [] },
    events: [],
    tutorial: true,
  } as Application;
}

/** Demo bullets a demo recommender can have witnessed (instead of the user's profile). */
export const DEMO_BULLETS: readonly CatalogBullet[] = [
  { id: 'tutorial-bullet-1', section: 'Demo Co · Demo designer', text: 'Demo achievement: led the redesign of a demo checkout.' },
  { id: 'tutorial-bullet-2', section: 'Demo Co · Demo designer', text: 'Demo achievement: ran weekly demo user interviews.' },
  { id: 'tutorial-bullet-3', section: 'Demo Project', text: 'Demo achievement: built a demo design system.' },
];

interface CommsState {
  now: number;
  seq: number;
  apps: Application[];
  contacts: Contact[];
  emails: OutreachEmail[];
  replies: Reply[];
  settings: MailView;
  sentToday: number;
  checks: number;
  recommenders: Recommender[];
  letters: Letter[];
}

function fresh(): CommsState {
  const now = Date.now();
  const sentMs = now - 6 * DAY;
  return {
    now,
    seq: 0,
    apps: [demoApp(DEMO_APP_IDS[0], 'Demo Product Designer · Demo Co', now), demoApp(DEMO_APP_IDS[1], 'Demo UX Researcher · Sample Studio', now)],
    contacts: [
      { id: 'tutorial-contact-1', app_id: DEMO_APP_IDS[1], name: 'Riley Sample', email: 'riley@sample.example.com', role: 'Demo hiring manager', added_ms: sentMs - DAY, tutorial: true },
      { id: 'tutorial-contact-2', app_id: DEMO_APP_IDS[1], name: 'Jordan Placeholder', email: 'jordan@placeholder.example.test', role: 'Demo recruiter', added_ms: sentMs - DAY, tutorial: true },
    ],
    emails: [
      {
        id: 'tutorial-email-1',
        app_id: DEMO_APP_IDS[1],
        contact_id: 'tutorial-contact-1',
        kind: 'initial',
        subject: 'Demo UX Researcher role (demo email)',
        body: 'Hi Riley,\n\nThis is a demo email from the tutorial. Nothing here was sent.\n\nBest regards,\nDemo Learner',
        attach_pdf: true,
        status: 'sent',
        created_ms: sentMs - HOUR,
        sent_ms: sentMs,
        message_id: '<tutorial-1@demo.example.com>',
        in_reply_to: null,
        error: null,
        polished: false,
        tutorial: true,
      },
      {
        id: 'tutorial-email-2',
        app_id: DEMO_APP_IDS[1],
        contact_id: 'tutorial-contact-2',
        kind: 'initial',
        subject: 'Demo UX Researcher role (demo email)',
        body: 'Hi Jordan,\n\nThis is a demo email from the tutorial. Nothing here was sent.\n\nBest regards,\nDemo Learner',
        attach_pdf: true,
        status: 'sent',
        created_ms: sentMs - DAY - HOUR,
        sent_ms: sentMs - DAY,
        message_id: '<tutorial-2@demo.example.com>',
        in_reply_to: null,
        error: null,
        polished: false,
        tutorial: true,
      },
    ],
    replies: [
      {
        id: 'tutorial-reply-1',
        app_id: DEMO_APP_IDS[1],
        contact_id: 'tutorial-contact-1',
        from: 'Riley Sample <riley@sample.example.com>',
        subject: 'Re: Demo UX Researcher role (demo email)',
        snippet: 'Thanks for reaching out. We will review your demo application and come back to you.',
        message_id: '<tutorial-reply-1@sample.example.com>',
        received_ms: sentMs + 20 * HOUR,
        sentiment: { label: 'neutral', score: 0.05, cues: ['will review', 'come back to you'] },
        seen: true,
        tutorial: true,
      },
    ],
    settings: { email: DEMO_GMAIL, from_name: DEMO_LEARNER, daily_cap: 20, follow_up_days: 5, configured: true, polish_available: true, last_check_ms: now - 2 * HOUR, last_error: null },
    sentToday: 0,
    checks: 0,
    recommenders: [],
    letters: [],
  };
}

let st: CommsState = fresh();

/** Forget every demo change (the sandbox calls this when it starts and when it stops). */
export function resetComms(): void {
  st = fresh();
}

const nextId = (kind: string) => `tutorial-${kind}-${++st.seq + 100}`;
const now = () => Date.now();
const lastSegment = (path: string, from = 1) => decodeURIComponent(path.split('?')[0]?.split('/').at(-from) ?? '');
const clone = <T>(v: T): T => structuredClone(v);
type Body = Record<string, unknown> | undefined;
const str = (b: Body, k: string) => (typeof b?.[k] === 'string' ? (b[k] as string) : '');

// ------------------------------------------------------------------ Outreach

function dueFollowUps(): string[] {
  const cutoff = now() - st.settings.follow_up_days * DAY;
  return st.emails
    .filter((m) => m.status === 'sent' && m.kind === 'initial' && (m.sent_ms ?? 0) < cutoff)
    .filter((m) => !st.replies.some((r) => r.contact_id === m.contact_id))
    .filter((m) => !st.emails.some((x) => x.kind === 'follow_up' && x.contact_id === m.contact_id))
    .map((m) => m.id);
}

/** GET /api/outreach in the sandbox, with the demo applications the stages show instead of the real ones. */
export function demoOutreachOverview(): OutreachOverview {
  return clone({
    contacts: st.contacts,
    emails: st.emails,
    replies: [...st.replies].sort((a, b) => b.received_ms - a.received_ms),
    due_follow_ups: dueFollowUps(),
    sent_today: st.sentToday,
    unseen_replies: st.replies.filter((r) => !r.seen).length,
    settings: st.settings,
    demo_apps: st.apps,
  });
}

/** GET /api/applications/{id}/related in the sandbox. */
export function demoRelated(path: string) {
  const id = lastSegment(path, 2);
  const of = <T extends { app_id: string }>(list: T[]) => list.filter((x) => x.app_id === id);
  return clone({ gmail: [], emails: of(st.emails), replies: of(st.replies), contacts: of(st.contacts), dates: [] });
}

export function demoAddContact(body: unknown): Contact {
  const b = body as Body;
  const c: Contact = { id: nextId('contact'), app_id: str(b, 'app_id') || DEMO_APP_IDS[0], name: str(b, 'name'), email: str(b, 'email'), role: str(b, 'role'), added_ms: now(), tutorial: true };
  st.contacts = [...st.contacts, c];
  return clone(c);
}

export function demoRemoveContact(path: string): { ok: true } {
  const id = lastSegment(path);
  st.contacts = st.contacts.filter((c) => c.id !== id);
  st.emails = st.emails.filter((m) => m.contact_id !== id);
  return { ok: true };
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] || 'there';
}

export function demoDraft(body: unknown): OutreachEmail {
  const b = body as Body;
  const contact = st.contacts.find((c) => c.id === str(b, 'contact_id'));
  const app = st.apps.find((a) => a.id === str(b, 'app_id')) ?? st.apps[0];
  const follow = str(b, 'kind') === 'follow_up';
  const job = app?.job.split(' · ')[0] ?? 'Demo role';
  const m: OutreachEmail = {
    id: nextId('email'),
    app_id: app?.id ?? DEMO_APP_IDS[0],
    contact_id: contact?.id ?? str(b, 'contact_id'),
    kind: follow ? 'follow_up' : 'initial',
    subject: follow ? `Following up: ${job} (demo)` : `${job} role (demo draft)`,
    body: `Hi ${firstName(contact?.name ?? '')},\n\nThis is a demo draft from the tutorial. For real, the draft is written from the strongest matching bullets in your profile, and nothing is sent until you confirm.\n\nBest regards,\n${DEMO_LEARNER}`,
    attach_pdf: false,
    status: 'draft',
    created_ms: now(),
    sent_ms: null,
    message_id: null,
    in_reply_to: null,
    error: null,
    polished: false,
    tutorial: true,
  };
  st.emails = [...st.emails, m];
  return clone(m);
}

function email(path: string, from = 1): OutreachEmail | undefined {
  const id = lastSegment(path, from);
  return st.emails.find((m) => m.id === id);
}

function replaceEmail(next: OutreachEmail): OutreachEmail {
  st.emails = st.emails.map((m) => (m.id === next.id ? next : m));
  return clone(next);
}

export function demoEditEmail(path: string, body: unknown): OutreachEmail | { ok: true } {
  const m = email(path);
  if (!m) return { ok: true };
  const b = body as Body;
  return replaceEmail({ ...m, subject: typeof b?.subject === 'string' ? b.subject : m.subject, body: typeof b?.body === 'string' ? b.body : m.body, attach_pdf: typeof b?.attach_pdf === 'boolean' ? b.attach_pdf : m.attach_pdf });
}

export function demoDeleteEmail(path: string): { ok: true } {
  const id = lastSegment(path);
  st.emails = st.emails.filter((m) => m.id !== id);
  return { ok: true };
}

/** A canned "polish": labelled Demo, adds no fact (no model is called in a tutorial). */
export function demoPolish(path: string): OutreachEmail | { ok: true } {
  const m = email(path, 2);
  if (!m) return { ok: true };
  const body = m.body.startsWith('Demo polish:') ? m.body : `Demo polish: the same facts, worded more warmly.\n\n${m.body}`;
  return replaceEmail({ ...m, body, polished: true });
}

/** The dry-run send: the demo email shows as sent; no mail, no send count, no audit entry for real. */
export function demoSend(path: string): OutreachEmail | { ok: true } {
  const m = email(path, 2);
  if (!m) return { ok: true };
  st.sentToday += 1;
  return replaceEmail({ ...m, status: 'sent', sent_ms: now(), message_id: `<${m.id}@demo.example.com>` });
}

export function demoMailSettings(body: unknown) {
  const b = body as Body;
  const n = (k: string, v: number) => (typeof b?.[k] === 'number' && Number.isFinite(b[k]) ? (b[k] as number) : v);
  st.settings = { ...st.settings, daily_cap: n('daily_cap', st.settings.daily_cap), follow_up_days: n('follow_up_days', st.settings.follow_up_days) };
  const s = st.settings;
  return { email: s.email, from_name: s.from_name, daily_cap: s.daily_cap, follow_up_days: s.follow_up_days, has_secret: s.configured, last_check_ms: s.last_check_ms, last_error: s.last_error };
}

export function demoDisconnectMail(): { ok: true } {
  st.settings = { ...st.settings, configured: false, email: null };
  return { ok: true };
}

// ------------------------------------------------------------------ Inbox

/** Check inbox: the first check brings one new demo reply (an interview invitation), later ones none. */
export function demoCheckInbox(): { new: number; checked: number } {
  st.checks += 1;
  st.settings = { ...st.settings, last_check_ms: now(), last_error: null };
  if (st.checks > 1) return { new: 0, checked: st.emails.filter((m) => m.status === 'sent').length };
  const sent = st.emails.find((m) => m.status === 'sent');
  st.replies = [
    ...st.replies,
    {
      id: 'tutorial-reply-2',
      app_id: sent?.app_id ?? DEMO_APP_IDS[1],
      contact_id: sent?.contact_id ?? 'tutorial-contact-1',
      from: 'Riley Sample <riley@sample.example.com>',
      subject: 'Re: Demo UX Researcher role (demo email)',
      snippet: 'Could you join a demo interview call next week? Please share two times that suit you.',
      message_id: '<tutorial-reply-2@sample.example.com>',
      received_ms: now(),
      sentiment: { label: 'interview', score: 0.8, cues: ['interview call', 'times that suit you'] },
      seen: false,
      tutorial: true,
    },
  ];
  return { new: 1, checked: st.emails.filter((m) => m.status === 'sent').length };
}

export function demoMarkSeen(path: string): { ok: true } {
  const id = lastSegment(path, 2);
  st.replies = st.replies.map((r) => (r.id === id ? { ...r, seen: true } : r));
  return { ok: true };
}

export function demoSentiment(): SentimentView {
  // Per application, as the server counts: applications emailed, and those with a reply.
  const contacted = new Set(st.emails.filter((m) => m.status === 'sent').map((m) => m.app_id)).size;
  const replied = new Set(st.replies.map((r) => r.app_id)).size;
  const byLabel: Record<string, number> = {};
  for (const r of st.replies) byLabel[r.sentiment.label] = (byLabel[r.sentiment.label] ?? 0) + 1;
  const net = st.replies.length ? st.replies.reduce((a, r) => a + r.sentiment.score, 0) / st.replies.length : 0;
  const apps = st.apps
    .filter((a) => st.emails.some((m) => m.app_id === a.id && m.status === 'sent'))
    .map((a) => {
      const rs = st.replies.filter((r) => r.app_id === a.id).sort((x, y) => y.received_ms - x.received_ms);
      const last = rs[0];
      return { app_id: a.id, job: a.job, sent_ms: st.emails.find((m) => m.app_id === a.id && m.status === 'sent')?.sent_ms ?? 0, label: (last?.sentiment.label ?? null) as SentimentLabel | null, score: last?.sentiment.score ?? null, snippet: last?.snippet ?? null, replies: rs.length };
    });
  return clone({ summary: { contacted, replied, response_rate: contacted ? replied / contacted : 0, median_hours_to_reply: replied ? 20 : null, by_label: byLabel, net_sentiment: net }, apps });
}

// ------------------------------------------------------------------ Letters

export function demoLettersOverview(): LettersOverview {
  return clone({ recommenders: st.recommenders, letters: st.letters, candidate_name: DEMO_LEARNER, demo_apps: st.apps });
}

export function demoBullets(): CatalogBullet[] {
  return clone([...DEMO_BULLETS]);
}

function recFrom(body: unknown, id: string): Recommender {
  const b = (body ?? {}) as Partial<RecommenderInput>;
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  return { id, name: s(b.name), email: s(b.email), title: s(b.title), org: s(b.org), relationship: s(b.relationship), known_since: s(b.known_since), notes: s(b.notes), evidence: Array.isArray(b.evidence) ? b.evidence.filter((x): x is string => typeof x === 'string') : [], tutorial: true };
}

/** The real server's refusal (a 400 with its message): the demo accepts only what the app would. */
function checkRecommender(body: unknown): void {
  const refusal = serverRefusal((body ?? {}) as Partial<RecommenderInput>);
  if (refusal) throw new ApiError({ status: 400, kind: 'http', message: refusal });
}

export function demoAddRecommender(body: unknown): Recommender {
  checkRecommender(body);
  const r = recFrom(body, nextId('recommender'));
  st.recommenders = [...st.recommenders, r];
  return clone(r);
}

export function demoUpdateRecommender(path: string, body: unknown): Recommender {
  checkRecommender(body);
  const r = recFrom(body, lastSegment(path));
  st.recommenders = st.recommenders.map((x) => (x.id === r.id ? r : x));
  return clone(r);
}

export function demoRemoveRecommender(path: string): { ok: true } {
  const id = lastSegment(path);
  st.recommenders = st.recommenders.filter((r) => r.id !== id);
  st.letters = st.letters.filter((l) => l.recommender_id !== id);
  return { ok: true };
}

/** A canned demo letter: it names the demo recommender and the demo evidence, nothing else. */
export function demoGenerateLetter(body: unknown): Letter {
  const b = body as Body;
  const r = st.recommenders.find((x) => x.id === str(b, 'recommender_id'));
  const app = st.apps.find((a) => a.id === str(b, 'app_id'));
  const evidence = DEMO_BULLETS.filter((x) => r?.evidence.includes(x.id)).map((x) => x.text.replace(/^Demo achievement: /, ''));
  const saw = evidence.length ? ` I saw first-hand how ${DEMO_LEARNER} ${evidence.join(', and ')}` : ` I worked with ${DEMO_LEARNER} on demo projects.`;
  const t = now();
  const l: Letter = {
    id: nextId('letter'),
    recommender_id: r?.id ?? str(b, 'recommender_id'),
    app_id: app?.id ?? null,
    addressee: app ? `Hiring team, ${app.job.split(' · ')[1] ?? 'Demo Co'}` : 'To whom it may concern',
    body: `This is a demo letter from the tutorial.\n\nI am ${r?.name || 'the recommender'}${r?.title ? `, ${r.title}` : ''}${r?.org ? ` at ${r.org}` : ''}, and I recommend ${DEMO_LEARNER}${app ? ` for the ${app.job.split(' · ')[0]} role` : ''}.${saw}\n\n${r?.name || 'The recommender'}`,
    status: 'draft',
    created_ms: t,
    updated_ms: t,
    sent_for_review_ms: null,
    approved_ms: null,
    polished: false,
    pdf: null,
    tutorial: true,
  };
  st.letters = [...st.letters, l];
  return clone(l);
}

function letter(path: string, from = 1): Letter | undefined {
  const id = lastSegment(path, from);
  return st.letters.find((l) => l.id === id);
}

function replaceLetter(next: Letter): Letter {
  st.letters = st.letters.map((l) => (l.id === next.id ? next : l));
  return clone(next);
}

export function demoEditLetter(path: string, body: unknown): Letter | { ok: true } {
  const l = letter(path);
  if (!l) return { ok: true };
  const b = body as Body;
  const changed = typeof b?.body === 'string' && b.body !== l.body;
  return replaceLetter({ ...l, addressee: typeof b?.addressee === 'string' ? b.addressee : l.addressee, body: typeof b?.body === 'string' ? b.body : l.body, updated_ms: now(), status: changed && l.status === 'approved' ? 'draft' : l.status });
}

export function demoRemoveLetter(path: string): { ok: true } {
  const id = lastSegment(path);
  st.letters = st.letters.filter((l) => l.id !== id);
  return { ok: true };
}

/** "Rendered": a demo answer only; no PDF is built in a tutorial (the stage says so). */
export function demoRenderLetter(path: string): { letter: Letter | null; watermarked: boolean; tutorial: true } {
  const l = letter(path, 2);
  return { letter: l ? clone(l) : null, watermarked: l?.status !== 'approved', tutorial: true };
}

export function demoApproveLetter(path: string): Letter | { ok: true } {
  const l = letter(path, 2);
  if (!l) return { ok: true };
  return replaceLetter({ ...l, status: 'approved', approved_ms: now(), updated_ms: now() });
}

export function demoSendLetter(path: string): Letter | { ok: true } {
  const l = letter(path, 2);
  if (!l) return { ok: true };
  return replaceLetter({ ...l, status: l.status === 'approved' ? 'approved' : 'sent_for_review', sent_for_review_ms: now() });
}

// ------------------------------------------------------------------ the demo assistant's letter rewrite

/** The demo letter the demo assistant improves (a copy). */
export function demoLetterById(id: string): Letter | undefined {
  const l = st.letters.find((x) => x.id === id);
  return l ? clone(l) : undefined;
}

/**
 * An accepted demo change (design D7, on demo data only): the body changes, the letter is a draft
 * again (an approval is cleared), the old PDF is dropped and it shows "· polished". Null when the
 * letter changed since (the demo answer is then "stale").
 */
export function demoApplyLetterImprovement(id: string, version: number, body: string): { letter: Letter; previous_status: Letter['status'] } | null {
  const l = st.letters.find((x) => x.id === id);
  if (!l || l.updated_ms !== version) return null;
  const next: Letter = { ...l, body, updated_ms: Math.max(now(), l.updated_ms + 1), status: 'draft', approved_ms: null, pdf: null, polished: true };
  return { letter: replaceLetter(next), previous_status: l.status };
}

/** Undo of a demo accept: the body comes back, the letter stays a draft (an approval never returns). */
export function demoUndoLetterImprovement(id: string, version: number, body: string): Letter | null {
  const l = st.letters.find((x) => x.id === id);
  if (!l || l.updated_ms !== version) return null;
  return replaceLetter({ ...l, body, updated_ms: Math.max(now(), l.updated_ms + 1), status: 'draft', approved_ms: null, pdf: null });
}
