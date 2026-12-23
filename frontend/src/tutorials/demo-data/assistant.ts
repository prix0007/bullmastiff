/**
 * The tutorial's demo assistant (add-assistant D15). It answers the assistant routes in the sandbox
 * with the server's shapes: Claude is never called and nothing reaches the server. Everything is
 * fixed, fictional text; accept and undo change only the demo profile (settings.ts).
 *
 * - status: available ("demo"), 2 of 60 used today;
 * - a message that mentions a role: one card, "Add role: Demo researcher at Demo Labs", from the
 *   message;
 * - "Improve …" with a demo profile item as context (the "Improve this item" chip on a selected
 *   item): one card that rewrites that item, from the profile;
 * - "Review my whole profile …": a short prioritised list of demo items, no cards;
 * - with a demo letter as the context ("Improve this letter"): one `letter.update_draft` card that
 *   tightens the demo letter. Accept makes it a draft again (an approval is cleared), Undo puts the
 *   text back (it stays a draft);
 * - with a demo resume as the context (the open mission, add-assistant 7.1): the demo chat's two
 *   line proposals as `mission.edit_line` cards, one safe and one the guard blocked (a skill the
 *   demo profile lacks). Accept edits the demo resume's line (a demo rebuild), Undo resets it;
 * - anything else: a short demo answer without cards;
 * - accept applies a profile card to the demo profile, undo takes it out again (Undo last change).
 *
 * remove-ask-claude-entry-points: the context comes from what is selected (a focused profile item,
 * the open letter or mission), never from a per-item button.
 */
import { ApiError } from '../../api';
import type { ActionCard, AssistantStatus, AssistantMessage, CardsResponse, ThreadMessage, TurnResponse } from '../../lib/assistant-api';
import { demoAddRole, demoApplyProfileTexts, demoProfileUndo, demoProfileUnits } from './settings';
import { demoChat, demoEdit } from './resumes';
import { DEMO_APP_IDS, demoApplyLetterImprovement, demoDraft, demoLetterById, demoLettersOverview, demoOutreachOverview, demoUndoLetterImprovement } from './comms';

export const DEMO_ROLE = { title: 'Demo researcher', company: 'Demo Labs', dates: '2021 – 2022', bullet: 'Demo bullet: ran demo user interviews' } as const;
const CAP = 60;

interface DemoThread {
  id: string;
  title: string;
  messages: ThreadMessage[];
}

let used = 2;
let seq = 0;
/** The demo Auto-accept switch (add-assistant-auto-accept): off at the start of every tutorial. */
let autoAccept = false;
let threads: DemoThread[] = [];
/** What each text card writes, by `session:id` (a role card writes the demo role). */
let edits = new Map<string, { id: string; before: string; after: string }>();
/** What each demo mission card edits: `${session}:${card}` -> the demo resume and its line. */
let lineEdits = new Map<string, { app: string; line: string; text: string }>();
/** What each demo letter card writes, by `session:id`; `produced` is the version its accept made. */
let letterEdits = new Map<string, { id: string; version: number; before: string; after: string; produced?: number }>();

export function resetAssistant(): void {
  used = 2;
  seq = 0;
  autoAccept = false;
  threads = [];
  edits = new Map();
  lineEdits = new Map();
  letterEdits = new Map();
}

const usage = () => ({ used, cap: CAP, day: new Date().toISOString().slice(0, 10) });
const clone = <T>(v: T): T => structuredClone(v);

function fail(status: number, code: string, message: string): never {
  throw new ApiError({ status, kind: 'http', message, body: { error: message, code } });
}

export function demoAssistantStatus(): AssistantStatus & { tutorial: true } {
  return { available: true, provider: 'demo', plan: null, can_connect: false, usage: usage(), web: { search: true, fetch: true }, tutorial: true, auto_accept: autoAccept };
}

/** `PUT /api/assistant/settings` in the sandbox: only the demo switch changes. */
export function demoAssistantSettings(body: unknown): { auto_accept: boolean } {
  autoAccept = !!(body as { auto_accept?: unknown } | null)?.auto_accept;
  return { auto_accept: autoAccept };
}

/** The demo's Auto-accept: safe cards apply at once (as the server's), the rest say why they ask. */
function demoAutoAccept(reply: AssistantMessage): void {
  const session = String(reply.session);
  const ids: string[] = [];
  for (const c of reply.actions ?? []) {
    if (c.guard.status === 'blocked') c.needs_ok = 'the fact check blocked it';
    // assistant-full-coverage: a user-gated card is never auto-accepted, in the demo too.
    else if (c.kind === 'user_gated') {
      c.needs_ok = 'you confirm this yourself: it sends, submits, approves or deletes';
      c.needs_ok_kind = 'user_gated';
    }
    else if (c.destructive) c.needs_ok = 'it removes or replaces something';
    else if (c.alone) c.needs_ok = 'one listing or company at a time';
    else ids.push(c.id);
  }
  // One at a time, as the server: a card that fails keeps asking and the rest still apply.
  const applied: string[] = [];
  const runs: string[] = [];
  for (const id of ids) {
    const c = reply.actions?.find((x) => x.id === id);
    try {
      const r = demoAssistantAccept({ session, ids: [id] });
      applied.push(...r.applied);
      runs.push(...(r.runs ?? []));
      if (c && r.applied.includes(id)) c.auto = true;
    } catch (e) {
      if (c) c.needs_ok = `it couldn't be applied by itself (${e instanceof Error ? e.message : String(e)})`;
    }
  }
  reply.auto = { applied, runs };
}

/** `POST /api/assistant/undo-all`: the answer's auto-accepted cards, newest first. */
export function demoAssistantUndoAll(body: unknown): CardsResponse {
  const session = String((body as { session?: string } | null)?.session);
  const undone: string[] = [];
  const failed: Array<{ id: string; error: string }> = [];
  const runs: string[] = [];
  for (const c of [...cardsOf(session)].reverse()) {
    if (!c.auto || c.status !== 'applied') continue;
    try {
      const r = demoAssistantUndo({ session, id: c.id });
      undone.push(...(r.undone ?? []));
      runs.push(...(r.runs ?? []));
      c.auto = false;
    } catch (e) {
      failed.push({ id: c.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { applied: [], undone, failed, actions: clone(cardsOf(session)), profile_can_undo: false, runs };
}

export function demoAssistantThreads() {
  return { threads: threads.map((t) => ({ id: t.id, title: t.title, updated_ms: Date.now(), count: t.messages.length })) };
}

export function demoAssistantThread(path: string) {
  const id = decodeURIComponent(path.split('/').at(-1) ?? '');
  const t = threads.find((x) => x.id === id) ?? fail(404, 'not_found', "There's no such thread.");
  return { id: t.id, title: t.title, messages: clone(t.messages) };
}

export function demoAssistantDeleteThread(path: string) {
  const id = decodeURIComponent(path.split('/').at(-1) ?? '');
  threads = threads.filter((x) => x.id !== id);
  return { ok: true };
}

function card(): ActionCard {
  return {
    id: 'a1',
    name: 'profile.add',
    area: 'profile',
    title: `Add role: ${DEMO_ROLE.title} at ${DEMO_ROLE.company}`,
    summary: '',
    before: null,
    after: `${DEMO_ROLE.title} · ${DEMO_ROLE.company} · ${DEMO_ROLE.dates}\n• ${DEMO_ROLE.bullet}`,
    destructive: false,
    source: { kind: 'message', url: null, label: 'From your message' },
    reason: 'Tutorial demo: Claude is not called.',
    guard: { status: 'ok' },
    status: 'open',
    can_undo: false,
  };
}

/** The demo rewrite of an item: the same facts, a clearer scope. */
export function demoImproved(text: string): string {
  return `${text.trim().replace(/[.\s]+$/, '')}, end to end.`;
}

/** assistant-full-coverage: "Send the follow-up to Riley …" makes a demo follow-up draft and a
 * user-gated Send card for it (green, the whole email). Its Send is Outreach's demo send. */
function gatedSendCard(): { card: ActionCard; reply: string } {
  const contact = demoOutreachOverview().contacts.find((c) => c.id === 'tutorial-contact-1');
  const draft = demoDraft({ app_id: DEMO_APP_IDS[1], contact_id: 'tutorial-contact-1', kind: 'follow_up' });
  const name = contact?.name ?? 'Riley Sample';
  const confirm = `Send this email to ${name} at Sample Studio`;
  return {
    reply: 'Here is the follow-up, ready to send. Read it on the card: it goes only when you click Send.',
    card: {
      id: 'a1',
      name: 'outreach.send_email',
      area: 'outreach',
      kind: 'user_gated',
      title: confirm,
      summary: 'Only your click on Send email does this, through the app’s own checks. There is no Undo.',
      before: null,
      after: null,
      destructive: false,
      source: { kind: 'profile', url: null, label: 'From your Outreach draft' },
      reason: 'Tutorial demo: Claude is not called.',
      guard: { status: 'ok' },
      status: 'open',
      can_undo: false,
      goto: { kind: 'email', id: draft.id },
      gate: {
        kind: 'send_email',
        id: draft.id,
        version: 'demo',
        intent: 'success',
        confirm,
        button: 'Send email',
        preview: {
          fields: [
            { label: 'To', value: `${name} <${contact?.email ?? 'riley@sample.example.com'}>` },
            { label: 'From', value: 'Your Gmail (demo)' },
            { label: 'Subject', value: draft.subject },
            { label: 'Attachment', value: 'None' },
          ],
          body: draft.body,
        },
        web_note: null,
      },
    },
  };
}

/** `POST /api/assistant/gate` in the sandbox: the demo card is always as shown. */
export function demoAssistantGate(body: unknown): { gate: NonNullable<ActionCard['gate']> } {
  const b = (body ?? {}) as { session?: string; id?: string };
  const c = cardsOf(String(b.session)).find((x) => x.id === b.id && x.status === 'open') ?? fail(409, 'stale', 'This card was done already.');
  return { gate: clone(c.gate ?? fail(400, 'bad_request', 'not a confirm card')) };
}

/** `POST /api/assistant/gate-done`: the demo send ran (Outreach's mock); the card says so. */
export function demoAssistantGateDone(body: unknown): CardsResponse {
  const b = (body ?? {}) as { session?: string; id?: string };
  const cards = cardsOf(String(b.session));
  const c = cards.find((x) => x.id === b.id) ?? fail(400, 'bad_request', 'no such suggestion here');
  c.status = 'applied';
  c.applied_label = 'Sent';
  c.done = 'Demo send: nothing was sent (tutorial).';
  return { applied: [c.id], actions: clone(cards), profile_can_undo: false };
}

/** The card and reply for "Improve this item" on a demo profile item, or null when the item isn't one. */
function improveCard(itemId: string, session: string): { card: ActionCard; reply: string } | null {
  const unit = demoProfileUnits().find((u) => u.id === itemId);
  if (!unit) return null;
  const after = demoImproved(unit.text);
  edits.set(`${session}:a1`, { id: unit.id, before: unit.text, after });
  return {
    reply: 'Here is a clearer version. It uses only what your profile already says; nothing changes until you accept it.',
    card: {
      id: 'a1',
      name: 'profile.update',
      area: 'profile',
      title: `Update ${unit.label}`,
      summary: '',
      before: unit.text,
      after,
      destructive: false,
      source: { kind: 'profile', url: null, label: 'From your profile' },
      reason: 'Tutorial demo: Claude is not called.',
      guard: { status: 'ok' },
      status: 'open',
      can_undo: false,
    },
  };
}

/** The demo rewrite of a demo letter: the same facts, a tighter opening. */
export function demoImprovedLetter(body: string): string {
  const next = body.replace(/\bI am ([^,\n]+(?:, [^,\n]+)*), and I recommend /, 'As $1, I recommend ');
  return next !== body ? next : `${body.trimEnd()}\n\nI recommend them without reservation.`;
}

/** The card and reply for "Improve this letter" on a demo letter, or null when it isn't one. */
function letterCard(letterId: string, session: string): { card: ActionCard; reply: string } | null {
  const l = demoLetterById(letterId);
  if (!l) return null;
  const rec = demoLettersOverview().recommenders.find((r) => r.id === l.recommender_id);
  const after = demoImprovedLetter(l.body);
  letterEdits.set(`${session}:a1`, { id: l.id, version: l.updated_ms, before: l.body, after });
  const note = l.status === 'draft' ? 'It stays a draft.' : 'The letter becomes a draft again: its approval is cleared until your recommender sees this version.';
  return {
    reply: "Here is a tighter version. It keeps only what your recommender witnessed, in their voice; nothing changes until you accept it.",
    card: {
      id: 'a1',
      name: 'letter.update_draft',
      area: 'letters',
      title: `Rewrite the letter from ${rec?.name ?? 'your recommender'}`,
      summary: `A tighter opening. ${note}`,
      before: l.body,
      after,
      destructive: false,
      source: { kind: 'profile', url: null, label: 'From the letter and its evidence' },
      reason: 'Tutorial demo: Claude is not called.',
      guard: { status: 'ok' },
      status: 'open',
      can_undo: false,
      target: { kind: 'letter', id: l.id },
    },
  };
}

function reviewReply(): string {
  const top = demoProfileUnits()
    .filter((u) => /summary|bullet/i.test(u.label))
    .slice(0, 3);
  return `Here is what to improve first:\n\n${top.map((u, i) => `${i + 1}. **${u.label}**: lead with the result.`).join('\n')}\n\nAsk me to rewrite any of them and I'll send a card you can accept.`;
}

interface DemoProposal {
  id: string;
  section: string;
  old_text: string;
  new_text: string;
  reason: string;
  allowed: boolean;
  problem?: string;
}

/** The demo chat's proposals for a demo resume, as mission cards (the same facts and refusal). */
function missionReply(app: { id: string; label: string }, session: string): { content: string; actions: ActionCard[] } {
  const chat = demoChat({ app_id: app.id }) as { reply: string; proposals: DemoProposal[] };
  const actions = chat.proposals.map((p, i): ActionCard => {
    const id = `a${i + 1}`;
    lineEdits.set(`${session}:${id}`, { app: app.id, line: p.id, text: p.new_text });
    return {
      id,
      name: 'mission.edit_line',
      area: 'missions',
      title: `Edit a line on ${app.label} (this resume only)`,
      summary: `${p.section}: only this resume changes; it rebuilds.`,
      before: p.old_text,
      after: p.new_text,
      destructive: false,
      source: { kind: 'profile', url: null, label: 'From your profile' },
      reason: p.reason,
      guard: p.allowed ? { status: 'ok' } : { status: 'blocked', reason: p.problem ?? 'not in your profile' },
      status: 'open',
      can_undo: false,
    };
  });
  return { content: chat.reply, actions };
}

export function demoAssistantSend(body: unknown): TurnResponse {
  const b = (body ?? {}) as { thread?: string | null; message?: string; context?: { item?: { kind?: string; id?: string; label?: string } | null } | null };
  const message = String(b.message ?? '').trim();
  if (!message) fail(400, 'bad_request', 'a message is 1 to 2000 characters');
  used += 1;
  let t = threads.find((x) => x.id === b.thread);
  if (!t) {
    t = { id: `t-tutorial-${++seq}`, title: message.slice(0, 60), messages: [] };
    threads = [t, ...threads];
  }
  const session = `as-tutorial-${seq}-${t.messages.length}`;
  const item = b.context?.item;
  // assistant-full-coverage: a send is a user-gated card, whatever is selected (Outreach selects an application).
  const gated = /^send (the|my) follow-?up to /i.test(message) ? gatedSendCard() : null;
  const mission = !gated && item?.kind === 'application' && item.id ? missionReply({ id: item.id, label: item.label || item.id }, session) : null;
  const lettered = !gated && !mission && item?.kind === 'letter' && item.id ? letterCard(item.id, session) : null;
  const improved = !gated && !mission && !lettered && /^improve /i.test(message) && item?.kind === 'profile_item' && item.id ? improveCard(item.id, session) : null;
  const review = !gated && !mission && !lettered && /^review my whole profile/i.test(message);
  const withRole = !mission && !lettered && !improved && !review && !gated && /role/i.test(message);
  const reply: AssistantMessage = {
    role: 'assistant',
    content: gated
      ? gated.reply
      : mission
      ? mission.content
      : lettered
        ? lettered.reply
        : improved
        ? improved.reply
        : review
          ? reviewReply()
          : withRole
            ? `Here is the role **${DEMO_ROLE.title}** at **${DEMO_ROLE.company}**, ready to add. Nothing changes until you accept it.`
            : 'This is the tutorial demo assistant: ask it to **add a role** to see a card.',
    session,
    actions: gated ? [gated.card] : mission ? mission.actions : lettered ? [lettered.card] : improved ? [improved.card] : withRole ? [card()] : [],
    web: [],
    tools: mission ? [{ name: 'applications.get', ok: true }] : lettered ? [{ name: 'letters.get', ok: true }] : [],
    notes: [],
  };
  t.messages.push({ role: 'user', content: message }, reply);
  if (autoAccept) demoAutoAccept(reply);
  return { thread: t.id, title: t.title, message: clone(reply), usage: usage() };
}

function cardsOf(session: string): ActionCard[] {
  for (const t of threads) for (const m of t.messages) if (m.role === 'assistant' && m.session === session) return m.actions ?? [];
  return fail(404, 'session_expired', 'These suggestions expired. Ask again.');
}

export function demoAssistantAccept(body: unknown): CardsResponse {
  const b = (body ?? {}) as { session?: string; ids?: string[] };
  const cards = cardsOf(String(b.session));
  const applied: string[] = [];
  const runs: string[] = [];
  for (const c of cards) {
    if (!b.ids?.includes(c.id) || c.status !== 'open') continue;
    if (c.guard.status === 'blocked') fail(422, 'blocked', `Blocked: ${c.guard.reason}`);
    const line = lineEdits.get(`${String(b.session)}:${c.id}`);
    const edit = edits.get(`${String(b.session)}:${c.id}`);
    const lor = letterEdits.get(`${String(b.session)}:${c.id}`);
    if (lor) {
      const r = demoApplyLetterImprovement(lor.id, lor.version, lor.after);
      if (!r) fail(409, 'stale', 'This letter changed since the demo assistant answered. Nothing was changed; ask again.');
      lor.produced = r.letter.updated_ms;
    } else if (line) {
      const r = demoEdit({ app_id: line.app, id: line.line, text: line.text, scope: 'resume' });
      if (r.run_id) runs.push(r.run_id);
    } else if (edit) {
      const r = demoApplyProfileTexts([{ id: edit.id, expected: edit.before, text: edit.after }]);
      if ('stale' in r) fail(409, 'stale', 'This item changed since the demo assistant answered. Ask again.');
    } else {
      demoAddRole(DEMO_ROLE.title, DEMO_ROLE.company, DEMO_ROLE.dates, DEMO_ROLE.bullet);
    }
    c.status = 'applied';
    c.can_undo = true;
    applied.push(c.id);
  }
  return { applied, actions: clone(cards), profile_can_undo: true, runs };
}

export function demoAssistantReject(body: unknown): CardsResponse {
  const b = (body ?? {}) as { session?: string; ids?: string[] };
  const cards = cardsOf(String(b.session));
  for (const c of cards) if (b.ids?.includes(c.id) && c.status === 'open') c.status = 'rejected';
  return { applied: [], actions: clone(cards), profile_can_undo: false };
}

export function demoAssistantUndo(body: unknown): CardsResponse {
  const b = (body ?? {}) as { session?: string; id?: string };
  const cards = cardsOf(String(b.session));
  const c = cards.find((x) => x.id === b.id && x.status === 'applied') ?? fail(409, 'nothing_to_undo', "That suggestion wasn't applied.");
  const edit = lineEdits.get(`${b.session}:${c.id}`);
  const lor = letterEdits.get(`${b.session}:${c.id}`);
  const runs: string[] = [];
  if (lor) {
    if (lor.produced === undefined || !demoUndoLetterImprovement(lor.id, lor.produced, lor.before)) fail(409, 'stale', 'The letter changed after this suggestion. Undo it by editing the letter.');
    lor.produced = undefined;
  } else if (edit) {
    const r = demoEdit({ app_id: edit.app, id: edit.line, reset: true });
    if (r.run_id) runs.push(r.run_id);
  } else demoProfileUndo();
  c.status = 'open';
  c.can_undo = false;
  return { applied: [], undone: [c.id], actions: clone(cards), profile_can_undo: false, runs };
}
