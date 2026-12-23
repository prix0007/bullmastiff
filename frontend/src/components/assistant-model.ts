/**
 * The assistant panel's pure logic (add-assistant D1, D2, D9, D10): context labels, suggestion
 * chips per context, which cards "Accept all" takes, web chip text, progress text and a safe
 * Markdown subset parsed into tokens (the panel renders them as Lit templates, never as HTML).
 */
import type { ActionCard, AssistantContext, WebChip } from '../lib/assistant-api';

const STAGE_LABEL: Record<string, string> = {
  jobs: 'Jobs',
  resumes: 'Resumes',
  pipeline: 'Pipeline',
  outreach: 'Outreach',
  inbox: 'Inbox',
  letters: 'Letters',
  settings: 'Settings',
};

/** "Settings → Profile", "Resumes → Acme Frontend", "Jobs", or "" with no context. */
export function contextLabel(ctx: AssistantContext | null | undefined): string {
  if (!ctx?.stage) return '';
  const stage = STAGE_LABEL[ctx.stage] ?? ctx.stage.charAt(0).toUpperCase() + ctx.stage.slice(1);
  const item = ctx.item?.label?.trim();
  return item ? `${stage} → ${item}` : stage;
}

export interface Suggestion {
  label: string;
  /** Sent at once, or put in the composer when `fill` (the user completes it). */
  prompt: string;
  fill?: boolean;
  /** A tutorial anchor (`data-tutorial`) on the chip. */
  tutorial?: string;
}

/** What "Improve this item" asks about a profile item (its label, e.g. "bullet 1 of Engineer"). */
export function improveItemPrompt(label: string): string {
  return `Improve ${label}: make it clearer and stronger. Use only facts already in my profile.`;
}

/** What "Review my whole profile" asks. */
export const REVIEW_PROFILE_PROMPT = 'Review my whole profile: list what to improve first, most important first, and propose changes I can accept. Use only facts already in my profile.';

/** What "Improve this letter" asks about the open letter. */
export const IMPROVE_LETTER_PROMPT = 'Improve this letter: tighten it and make it more specific. Use only what my recommender witnessed and keep their voice.';

/**
 * What "Improve this match" asks about the open resume (ats-align D5). It names no job and no skill
 * on purpose: the user's message is a source for profile edits, so a gap term written here could
 * pass the fact guard. Claude reads the gaps from the context (the ATS facts) instead.
 */
export const IMPROVE_MATCH_PROMPT =
  "Improve this match: compare this resume's gaps with my profile. Propose profile edits only for skills I can prove (my profile, my own words, or my own pages under my profile's links), tell me plainly which gaps are real gaps, then offer to rebuild this resume.";

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

const TIGHTEN_SUMMARY: Suggestion = { label: 'Tighten my summary', prompt: 'Tighten my summary' };
const REVIEW_PROFILE: Suggestion = { label: 'Review my whole profile', prompt: REVIEW_PROFILE_PROMPT, tutorial: 'assistant-suggest-review' };
const ADD_ROLE: Suggestion = { label: 'Add a role', prompt: 'Add a role: <title> at <company>, <location>, <dates>. <one bullet>', fill: true };
// assistant-full-coverage C4: chips for the new actions.
const WRITE_COVER_LETTER: Suggestion = { label: 'Write a cover letter', prompt: 'Write a cover letter' };
const MAKE_RESUME_PASTE: Suggestion = { label: 'Make a resume for this job', prompt: 'Make a resume for this job: <paste the job description>', fill: true };
/** missions-filter: Resumes → Missions filtered by the assistant (`missions.filter`). */
const SHOW_INTERVIEWS: Suggestion = { label: 'Show my interviews', prompt: 'Show my interviews' };
const SHOW_APPLIED_WEEK: Suggestion = { label: 'Show applied this week', prompt: 'Show applied this week' };
const ADD_RECOMMENDER: Suggestion = { label: 'Add a recommender', prompt: 'Add a recommender: <name>, <email>, <title> at <organization>, <how you know them>', fill: true };

/** The suggestion chips for a context: what the assistant can do on this page. */
export function suggestionsFor(ctx: AssistantContext | null | undefined): Suggestion[] {
  const stage = ctx?.stage ?? '';
  const item = ctx?.item;
  if (stage === 'settings' && item?.kind === 'profile_item') {
    return [
      { label: 'Improve this item', prompt: improveItemPrompt(lowerFirst(item.label.trim() || 'this item')), tutorial: 'assistant-suggest-improve' },
      TIGHTEN_SUMMARY,
      REVIEW_PROFILE,
      ADD_ROLE,
    ];
  }
  if (stage === 'settings' && (item?.id === 'profile' || item?.kind === 'profile_section')) {
    return [
      TIGHTEN_SUMMARY,
      REVIEW_PROFILE,
      ADD_ROLE,
      { label: 'Remove a role', prompt: 'Remove the role at ', fill: true },
      { label: 'Import from this link', prompt: 'Import from this link: ', fill: true },
    ];
  }
  if (stage === 'resumes' && item) {
    return [
      { label: 'Review against the JD', prompt: `Review the resume for ${item.label} against its job description. What should change?`, tutorial: 'assistant-suggest-review' },
      // ats-align: close the gaps with true evidence only, then rebuild (only here, never on the page).
      { label: 'Improve this match', prompt: IMPROVE_MATCH_PROMPT },
      { label: 'Weakest bullets?', prompt: `Which bullets of the resume for ${item.label} are weakest for this job, and why?` },
      { label: 'Punchier top bullet', prompt: 'Make my top bullet punchier.' },
      { label: 'Mark as applied', prompt: `Set application ${item.id} to applied` },
      { label: 'Rebuild this resume', prompt: `Rebuild the resume for ${item.label}.` },
      { label: 'Make this a 1-page resume', prompt: `Make the resume for ${item.label} a 1-page resume.` },
      // assistant-full-coverage: a document for this job, and the user-gated delete.
      WRITE_COVER_LETTER,
    ];
  }
  if (stage === 'resumes') {
    return [
      { label: 'Which resume is strongest?', prompt: 'Which of my resumes is strongest for its job, and which needs the most work?' },
      { label: 'What skills do I lack?', prompt: 'Which skills do my job descriptions ask for most that my profile lacks?' },
      MAKE_RESUME_PASTE,
      // missions-filter: the missions.filter stage action.
      SHOW_INTERVIEWS,
      SHOW_APPLIED_WEEK,
    ];
  }
  if (stage === 'pipeline' || stage === 'outreach' || stage === 'inbox') return pipelineSuggestions(stage, item);
  if (stage === 'jobs' && item?.kind === 'job') {
    // The listing's title is a job board's text: the prompt says "this job" and the server finds it by id.
    return [
      { label: 'Why am I seeing this?', prompt: 'Why am I seeing this job?' },
      { label: 'Save this job', prompt: 'Save this job' },
      { label: 'Dismiss this job', prompt: 'Dismiss this job' },
      { label: 'Make a resume for this job', prompt: 'Make a resume for this job' },
    ];
  }
  if (stage === 'jobs') {
    return [
      { label: 'Which jobs fit me?', prompt: 'Which of my recent job listings fit my profile best?' },
      { label: 'What is hidden?', prompt: 'What is hidden in my last search, and why?' },
      { label: 'Save this search', prompt: 'Save this search' },
      { label: 'Search for senior frontend roles in Bengaluru', prompt: 'Search for senior frontend roles in Bengaluru' },
      { label: 'Load more results', prompt: 'Load more results' },
    ];
  }
  if (stage === 'letters' && item?.kind === 'letter') {
    return [
      { label: 'Improve this letter', prompt: IMPROVE_LETTER_PROMPT, tutorial: 'assistant-suggest-improve' },
      { label: 'Make it shorter', prompt: 'Make this letter shorter. Keep every fact my recommender witnessed and their voice.' },
      { label: 'My letters', prompt: 'Summarise my recommenders and letters.' },
      { label: 'Approve this letter', prompt: 'Approve this letter' },
    ];
  }
  if (stage === 'letters') return [{ label: 'My letters', prompt: 'Summarise my recommenders and letters.' }, ADD_RECOMMENDER];
  if (stage === 'settings') {
    return [
      { label: 'What is on my profile?', prompt: 'What is on my profile?' },
      { label: 'Start a tutorial', prompt: 'Which tutorial should I take next? Start it for me.' },
      { label: 'Pause a saved search', prompt: 'Pause saved search ', fill: true },
    ];
  }
  return [
    { label: 'What is on my profile?', prompt: 'What is on my profile?' },
    { label: 'Search the web', prompt: 'Search the web for ', fill: true },
  ];
}

/**
 * The empty state's first line: what the assistant can do on this page (the chips below say it
 * too). With no item selected it says how to give it one.
 */
export function emptyHint(ctx: AssistantContext | null | undefined): string {
  const stage = ctx?.stage ?? '';
  const item = ctx?.item;
  const name = item?.label?.trim() ?? '';
  if (stage === 'settings' && item?.kind === 'profile_item') return `On your profile I can improve ${name || 'the selected item'}, tighten your summary, add or remove a role, or review the whole profile.`;
  if (stage === 'settings' && (item?.id === 'profile' || item?.kind === 'profile_section')) {
    return 'On your profile I can tighten your summary, add or remove a role, import from a link, or review the whole profile. Click an item first to improve just that one.';
  }
  if (stage === 'letters' && item?.kind === 'letter') return 'I can improve this letter or make it shorter. A rewrite comes back as a card; accepting it makes the letter a draft again.';
  if (stage === 'letters') return 'Open a letter and I can improve it, or ask me about your recommenders and letters.';
  if (stage === 'resumes' && item) return `I can review the resume for ${name || 'this job'} against its job, find its weakest bullets, edit a line, or mark it applied.`;
  if (stage === 'resumes') return 'Open a resume in Missions and I can review it against its job or edit its lines.';
  if (stage === 'jobs' && item?.kind === 'job') return 'I can explain why you see this job, save it or dismiss it.';
  if (stage === 'jobs') return 'I can search for jobs, load more, say which listings fit your profile and what your search hid, save the search, or make a resume for a listing.';
  if (stage === 'pipeline') return 'I can say what to do next for an application, add a note, or draft a follow-up.';
  if (stage === 'outreach') return 'I can draft or rewrite a follow-up, add or update a contact, and offer to send a draft: the card shows the email and only your click sends it.';
  if (stage === 'inbox') return 'I can check for new mail, say which replies need you and draft an answer.';
  return 'I can read your profile, resumes, letters, jobs and pipeline, and search the web.';
}

const FOLLOW_UP: Suggestion = { label: 'What should I follow up on?', prompt: 'What should I follow up on this week?' };
const DRAFT_FOLLOW_UP: Suggestion = { label: 'Draft a follow-up', prompt: 'Draft a follow-up to the recruiter at ', fill: true };

/** Pipeline, Outreach and Inbox (add-assistant 6.4): follow-ups, notes, drafts and replies. */
function pipelineSuggestions(stage: string, item: AssistantContext['item']): Suggestion[] {
  if (item?.kind === 'application') {
    return [
      { label: 'What next?', prompt: `What should I do next for ${item.label}?` },
      { label: 'Add a note', prompt: `Add a note to application ${item.id}: `, fill: true },
      { ...DRAFT_FOLLOW_UP, prompt: `Draft a follow-up for ${item.label} to ` },
    ];
  }
  if (item?.kind === 'contact') {
    return [
      { label: 'Draft a follow-up', prompt: `Draft a follow-up to ${item.label}` },
      { label: 'Update this contact', prompt: `Update ${item.label}: `, fill: true },
      // assistant-full-coverage: a user-gated send of their draft (the card shows it; the user clicks Send).
      { label: `Send the follow-up to ${item.label}`, prompt: `Send the follow-up to ${item.label}` },
    ];
  }
  if (item?.kind === 'reply') {
    // A sender who is not a contact has no label: their display name is never put in the user's words.
    const who = item.label.trim();
    return [
      { label: 'What does this reply mean?', prompt: who ? `What does the reply from ${who} mean, and what should I do?` : 'What does this reply mean, and what should I do?' },
      { label: 'Draft an answer', prompt: who ? `Draft a follow-up to ${who} answering their reply` : 'Draft a follow-up answering this reply' },
    ];
  }
  if (stage === 'inbox') return [{ label: 'Which replies need me?', prompt: 'Which replies need an answer from me, and what should I say?' }, FOLLOW_UP, { label: 'Check for new mail', prompt: 'Check for new mail' }];
  return [FOLLOW_UP, DRAFT_FOLLOW_UP];
}

/** What a blocked card (or a blocked accept) suggests instead. Outreach has no contact edit. */
export function blockedHint(c: Pick<ActionCard, 'name'>): string {
  return c.name === 'contact.update' ? 'If it is true, delete the contact in Outreach and add it again with the new details.' : 'You can still type it by hand if it is true.';
}

/** What is said after an accept: a saved draft still has to be sent by the user; a mission change rebuilds its resume; Undo is named only where there is one (a rebuild has none). */
export function acceptAnnouncement(cards: readonly ActionCard[], applied: readonly string[], runs: readonly string[] = []): string {
  const done = cards.filter((c) => applied.includes(c.id));
  const drafts = done.filter((c) => c.name === 'outreach.draft_email').length;
  // A card the response doesn't carry is assumed undoable (the server says otherwise when it isn't).
  const undoable = done.length < applied.length || done.some((c) => c.can_undo);
  const rebuild = runs.length ? ' The resume rebuilds.' : '';
  if (applied.length > 1) {
    const extra = drafts ? `, including ${drafts} draft${drafts === 1 ? '' : 's'} to send in Outreach` : '';
    return `Applied ${applied.length} changes${extra}.${rebuild}${undoable ? ' Undo is on each card.' : ''}`;
  }
  const undo = undoable ? ' Undo is on the card.' : '';
  return drafts ? `Draft saved. Review and send it in Outreach.${undo}` : `Applied.${rebuild}${undo}`;
}

/** An applied card's outcome and its in-app link (only an Outreach hash route; anything else is dropped). */
export function cardDone(c: ActionCard): { text: string; href: string | null } | null {
  if (c.status !== 'applied' || !c.done) return null;
  const href = c.link && /^#\/outreach\/email\/[A-Za-z0-9-]+$/.test(c.link) ? c.link : null;
  return { text: c.done, href };
}

/** The note under a reply about a resume that states facts the profile lacks (the guard's list; 7.1). */
export function unverifiedText(problem: string): string {
  const facts = /\(([^()]+)\)\s*$/.exec(problem)?.[1]?.trim() || problem.trim();
  return `This reply mentions facts that aren't in your profile: ${facts.replace(/[.\s]+$/, '')}. Check them before you use them.`;
}

/** Whether Ctrl/⌘ J may open the assistant: never during onboarding or over another modal. */
export function shortcutAllowed(s: { onboarding: boolean; otherModal: boolean }): boolean {
  return !s.onboarding && !s.otherModal;
}

/** The cards "Accept all" applies: open, safe, never a remove (D10), never one that is accepted alone (a listing or a company, tasks 6.3), never a stale one, never one an open editor's unsaved edits hold (tasks 6.2), never a user-gated card (each needs its own click) and never a stage action (it runs a page's button). */
export function acceptAllIds(cards: readonly ActionCard[], unsaved: ReadonlySet<string> = new Set()): string[] {
  return cards.filter((c) => c.status === 'open' && c.guard.status === 'ok' && !c.destructive && !c.alone && !c.stale && !heldByEdits(c, unsaved) && c.kind !== 'user_gated' && c.kind !== 'stage').map((c) => c.id);
}

/** An open card whose target has unsaved edits in an open editor: Accept would replace them, so it waits (tasks 6.2). */
export function heldByEdits(c: ActionCard, unsaved: ReadonlySet<string>): boolean {
  return c.status === 'open' && !!c.target && unsaved.has(`${c.target.kind}:${c.target.id}`);
}

/** "Needs your OK: <reason>" on an open card Auto-accept left for the user (never on a blocked one: it says Blocked). */
export function needsOkText(c: ActionCard): string | null {
  if (c.status !== 'open' || c.guard.status === 'blocked' || !c.needs_ok) return null;
  // A stale or held card has its own live note (it may change: edits saved, the line edited again).
  if (c.needs_ok_kind === 'stale' || c.needs_ok_kind === 'held' || c.stale) return null;
  return `Needs your OK: ${c.needs_ok}`;
}

/** The answer's line while some of its auto-accepted cards are applied: "Applied 3 changes". */
export function autoSummary(cards: readonly ActionCard[]): { count: number; text: string } | null {
  const count = cards.filter((c) => c.auto && c.status === 'applied').length;
  return count ? { count, text: `Applied ${count} change${count === 1 ? '' : 's'}` } : null;
}

/** What Undo all did, and what it couldn't undo. */
export function undoAllAnnouncement(undone: readonly string[], failed: ReadonlyArray<{ id: string; error: string }>): string {
  const n = undone.length;
  const did = n ? `Undid ${n} change${n === 1 ? '' : 's'}.` : failed.length ? '' : 'Nothing to undo.';
  const why = failed.length ? ` ${failed.length} couldn't be undone: ${[...new Set(failed.map((f) => f.error.trim()))].join(' ')}` : '';
  return `${did}${why}`.trim();
}

/** "this letter", "this recommender", "this document": what a held card's note names. */
export function targetNoun(kind: string): string {
  return kind === 'letter'
    ? 'this letter'
    : kind === 'recommender'
      ? 'this recommender'
      : kind === 'document'
        ? 'this document'
        : kind === 'application'
          ? "this application's notes"
          : kind === 'profile_item'
            ? 'this profile line'
            : kind === 'email'
              ? 'this draft'
              : 'this item';
}

/** A URL as "host/path" (no scheme, no trailing slash). */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname === '/' ? '' : u.pathname.replace(/\/$/, '');
    return `${u.host.replace(/^www\./, '')}${path}`;
  } catch {
    return url;
  }
}

/** "Searched: q", "Read: host/path", "Couldn't read host: reason. Paste the text here instead." */
export function chipText(c: WebChip): string {
  if (c.kind === 'searched') return `Searched: ${c.query}`;
  if (c.ok) return `Read: ${shortUrl(c.url)}`;
  let host = c.url;
  try {
    host = new URL(c.url).host.replace(/^www\./, '');
  } catch {
    /* keep the url */
  }
  return `Couldn't read ${host}${c.error ? `: ${c.error}` : ''}. Paste the text here instead.`;
}

/** The icon of a web chip. */
export function chipIcon(c: WebChip): string {
  if (c.kind === 'searched') return 'search';
  return c.ok ? 'globe2' : 'exclamation-triangle';
}

const TOOL_LABEL: Record<string, string> = {
  'profile.get': 'Read your profile',
  'applications.list': 'Read your resumes',
  'applications.get': 'Read a resume',
  'letters.list': 'Read your letters',
  'letters.get': 'Read a letter',
  'documents.list': 'Read your documents',
  'jobs.list': 'Read your job listings',
  'jobs.get': 'Read a job listing',
  'jobs.explain': 'Checked why listings show or hide',
  'preferences.get': 'Read your preferences',
  'contacts.list': 'Read your contacts',
  'contacts.get': 'Read a contact',
  'pipeline.overview': 'Read your pipeline',
  'outreach.list': 'Read your outreach emails',
  'inbox.list': 'Read your inbox',
  'inbox.get': 'Read a reply',
  'settings.get': 'Read your settings',
};

export function toolLabel(name: string): string {
  return TOOL_LABEL[name] ?? name;
}

/** What the progress line says after `s` seconds. */
export function progressText(s: number, web: boolean): string {
  if (s < 2) return 'Thinking…';
  if (web && s < 8) return 'Searching and reading…';
  if (s < 12) return 'Reading your data…';
  return 'Checking facts…';
}

export function statusText(c: ActionCard): string {
  switch (c.status) {
    case 'applied':
      return c.applied_label || (c.auto ? 'Auto-accepted' : 'Applied');
    case 'rejected':
      return 'Rejected';
    case 'stale':
      return 'Changed since: ask again';
    default:
      return c.guard.status === 'blocked' ? 'Blocked' : c.kind === 'user_gated' ? 'Needs your click' : 'Safe';
  }
}

// ------------------------------------------------------------------ markdown subset

export type Inline = { t: 'text' | 'b' | 'i' | 'code'; text: string } | { t: 'link'; text: string; href: string };
export type Block = { type: 'p'; inl: Inline[] } | { type: 'ul' | 'ol'; items: Inline[][] } | { type: 'code'; text: string } | { type: 'h'; inl: Inline[] };

/** Inline Markdown: `code`, **bold**, *italic*, [text](https://url) and bare https URLs. */
export function inlines(s: string): Inline[] {
  const out: Inline[] = [];
  const re = /`([^`]+)`|\*\*(.+?)\*\*|\*([^*\s][^*]*?)\*|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()]+)/g;
  let last = 0;
  for (let m = re.exec(s); m; m = re.exec(s)) {
    if (m.index > last) out.push({ t: 'text', text: s.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ t: 'code', text: m[1] });
    else if (m[2] !== undefined) out.push({ t: 'b', text: m[2] });
    else if (m[3] !== undefined) out.push({ t: 'i', text: m[3] });
    else if (m[4] !== undefined && m[5] !== undefined) out.push({ t: 'link', text: m[4], href: m[5] });
    else if (m[6] !== undefined) {
      const url = m[6].replace(/[.,;:!?]+$/, '');
      out.push({ t: 'link', text: url, href: url });
      re.lastIndex = m.index + url.length;
    }
    last = re.lastIndex;
  }
  if (last < s.length) out.push({ t: 'text', text: s.slice(last) });
  return out;
}

/** Block Markdown: paragraphs, `#` headings, `-`/`*`/`1.` lists and ``` fences. */
export function markdown(src: string): Block[] {
  const blocks: Block[] = [];
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: 'p', inl: inlines(para.join(' ')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim().startsWith('```')) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !(lines[i] ?? '').trim().startsWith('```'); i++) code.push(lines[i] ?? '');
      blocks.push({ type: 'code', text: code.join('\n') });
      continue;
    }
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flush();
      const type = ul ? 'ul' : 'ol';
      const prev = blocks[blocks.length - 1];
      const item = inlines((ul ?? ol)![1] ?? '');
      if (prev && prev.type === type) prev.items.push(item);
      else blocks.push({ type, items: [item] });
      continue;
    }
    const h = /^#{1,6}\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ type: 'h', inl: inlines(h[1] ?? '') });
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line.trim());
  }
  flush();
  return blocks;
}

/** Plain text of an answer, for Copy (markup removed). */
export function plainText(src: string): string {
  return src.replace(/\*\*(.+?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)');
}

/** What a card offers for its item: Go to item, a "Removed" note (an applied remove), or nothing
 * (no goto, or an add that is not applied yet: the item does not exist). */
export function gotoView(c: ActionCard): 'go' | 'removed' | null {
  const g = c.goto;
  if (!g) return null;
  if (g.removed) return c.status === 'applied' ? 'removed' : 'go';
  if (c.name === 'profile.add' && c.status !== 'applied') return null;
  return 'go';
}
