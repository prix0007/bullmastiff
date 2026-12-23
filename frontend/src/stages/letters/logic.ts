/** Pure Letters rules (p4 T2c). */
import type { CatalogBullet, Letter, LetterStatus, Recommender, RecommenderInput } from '../../lib/outreach-api';

export interface EvidenceGroup {
  section: string;
  items: CatalogBullet[];
}

export function evidenceGroups(bullets: readonly CatalogBullet[]): EvidenceGroup[] {
  const groups: EvidenceGroup[] = [];
  for (const b of bullets) {
    let g = groups.find((x) => x.section === b.section);
    if (!g) groups.push((g = { section: b.section, items: [] }));
    g.items.push(b);
  }
  return groups;
}

/** The letter for this recommender and target, if one exists ("General" = no application). */
export function existingLetter(letters: readonly Letter[], recId: string, appId: string | null): Letter | undefined {
  return letters.find((l) => l.recommender_id === recId && (l.app_id ?? null) === (appId ?? null));
}

export interface GenerateAction {
  label: 'Draft letter' | 'Open draft';
  disabled: boolean;
  title: string;
  primary: boolean;
}

/**
 * The picker's button. Disabled (with the reason) until a recommender exists. Once a letter exists
 * for the pair it opens that letter ("Open draft", secondary): no duplicate drafts. It is the
 * panel's primary only while no letter is open, so the Letter panel never shows two (audit N6).
 */
export function generateAction(s: { hasRecommenders: boolean; existing: Letter | undefined; editorOpen: boolean }): GenerateAction {
  if (!s.hasRecommenders) return { label: 'Draft letter', disabled: true, title: 'Add a recommender first (the form on the left)', primary: false };
  if (s.existing) return { label: 'Open draft', disabled: false, title: 'Open the existing letter for this recommender and job (no duplicate is made)', primary: false };
  return { label: 'Draft letter', disabled: false, title: 'Draft a letter from the evidence this recommender witnessed', primary: !s.editorOpen };
}

export function statusText(s: LetterStatus): string {
  return s.replace(/_/g, ' ');
}

/** The status as a badge reads it, in sentence case ("Sent for review"; polish G5, p4-8). */
export function statusLabel(s: LetterStatus): string {
  const t = statusText(s);
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** The badge variant for a letter status: approved is done, the rest still wait on someone. */
export function statusVariant(s: LetterStatus): 'success' | 'primary' | 'neutral' {
  return s === 'approved' ? 'success' : s === 'sent_for_review' ? 'neutral' : 'primary';
}

export type LetterStep = 'render' | 'send' | 'approve' | 'download';

/**
 * The one primary action of the letter editor (polish G5, p4-5): it follows the next step. A draft
 * is previewed first, then sent for review (or, without Gmail, marked approved); a letter out for
 * review is marked approved; an approved letter is previewed, then opened.
 */
export function letterNextStep(s: { status: LetterStatus; previewed: boolean; canSend: boolean }): LetterStep {
  if (s.status === 'approved') return s.previewed ? 'download' : 'render';
  if (s.status === 'sent_for_review') return 'approve';
  if (!s.previewed) return 'render';
  return s.canSend ? 'send' : 'approve';
}

export function renderStateText(watermarked: boolean): string {
  return watermarked ? 'Preview: DRAFT watermark (not yet approved)' : 'Preview: final (approved, no watermark)';
}

/** The approve confirm in parts: the name is its own part, so a long unbroken one wraps (no-hidden-text). */
export function approveConfirmParts(r: Pick<Recommender, 'name'> | undefined): { lead: string; object: string; tail: string } {
  return { lead: 'Confirm: ', object: r ? r.name : 'the recommender', tail: ' reviewed and approved this exact text' };
}

export function approveConfirmLabel(r: Recommender | undefined): string {
  const p = approveConfirmParts(r);
  return `${p.lead}${p.object}${p.tail}`;
}

/** The review confirm in parts, so the address keeps its case (audit round 5, T8). */
export function reviewConfirmParts(r: Pick<Recommender, 'email'> | undefined): { lead: string; object: string; tail: string } {
  return { lead: 'Confirm: email the draft to ', object: r ? r.email : 'the recommender', tail: '' };
}

export function reviewConfirmLabel(r: Recommender | undefined): string {
  const p = reviewConfirmParts(r);
  return `${p.lead}${p.object}${p.tail}`;
}

export function letterTitle(l: Letter, recs: readonly Recommender[], apps: ReadonlyArray<{ id: string; job: string }>): string {
  const r = recs.find((x) => x.id === l.recommender_id);
  const app = apps.find((a) => a.id === l.app_id);
  return `${r ? r.name : 'Unknown recommender'} → ${app ? app.job : 'General'}`;
}

// ------------------------------------------------------------------ recommender rules

export type RecField = Exclude<keyof RecommenderInput, 'evidence'>;
export type RecErrors = Partial<Record<RecField, string>>;

/**
 * The server's rules (src/generate/lor.rs `validate`, `one_line`), checked before any request so a
 * refusal lands on its field (audit round 12, a5-2): every field but notes is required, one line,
 * with the server's length limits; the email is checked as `valid_email` does.
 */
const ONE_LINE: ReadonlyArray<{ key: Exclude<RecField, 'email' | 'notes'>; what: string; max: number; missing: string }> = [
  { key: 'name', what: 'Name', max: 120, missing: 'Enter their name.' },
  { key: 'title', what: 'Their title', max: 120, missing: 'Enter their job title (the server requires it).' },
  { key: 'org', what: 'Organization', max: 120, missing: 'Enter their organization.' },
  { key: 'relationship', what: 'How they know you', max: 200, missing: 'Say how they know you.' },
  { key: 'known_since', what: 'Known since', max: 60, missing: 'Say since when they know you (a year is fine).' },
];

/** The server's `valid_email` (src/mail/outreach.rs). */
export function validEmail(raw: string): boolean {
  const s = raw.trim().toLowerCase();
  const at = s.indexOf('@');
  if (at < 0) return false;
  const local = s.slice(0, at);
  const domain = s.slice(at + 1);
  if (!local || local.length > 64 || !/^[a-z0-9._+\-%]+$/.test(local)) return false;
  const labels = domain.split('.');
  return domain.length <= 253 && labels.length >= 2 && labels.every((l) => /^[a-z0-9-]+$/.test(l)) && /^[a-z]{2,}$/.test(labels.at(-1)!);
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

export function validateRecommender(f: Record<RecField, string>): RecErrors {
  const e: RecErrors = {};
  for (const r of ONE_LINE) {
    const v = f[r.key].trim();
    if (!v) e[r.key] = r.missing;
    else if ([...v].length > r.max || CONTROL.test(v)) e[r.key] = `${r.what} must be one line of at most ${r.max} characters.`;
  }
  if (!validEmail(f.email)) e.email = f.email.trim() ? 'Enter a valid email address, like alex@company.com.' : 'Enter their email address.';
  if ([...f.notes].length > 3000 || f.notes.includes('\0')) e.notes = 'Notes must be at most 3000 characters.';
  // Field order, so the first error is the first field shown.
  const order: RecField[] = ['name', 'email', 'title', 'org', 'relationship', 'known_since', 'notes'];
  return Object.fromEntries(order.filter((k) => e[k]).map((k) => [k, e[k]!])) as RecErrors;
}

/** A server refusal ("title is required", "not a valid email address") on the field it names. */
export function serverFieldError(message: string): { field: RecField; message: string } | null {
  const m = message.trim();
  if (/valid email/i.test(m)) return { field: 'email', message: m };
  if (/^notes\b/i.test(m)) return { field: 'notes', message: m };
  const names: Array<[string, RecField]> = [
    ['name', 'name'],
    ['title', 'title'],
    ['organization', 'org'],
    ['relationship', 'relationship'],
    ['known since', 'known_since'],
  ];
  for (const [what, field] of names) if (m.toLowerCase().startsWith(`${what} `)) return { field, message: m };
  return null;
}

const joined = (parts: ReadonlyArray<string | undefined>, sep: string) => parts.map((p) => (p ?? '').trim()).filter(Boolean).join(sep);

/** "Title, Org" with only the parts that are filled (audit a5-4). */
export function recommenderHeadline(r: Pick<Recommender, 'title' | 'org'>): string {
  return joined([r.title, r.org], ', ');
}

/** "relationship · since 2023" with only the parts that are filled. */
export function recommenderMeta(r: Pick<Recommender, 'relationship' | 'known_since'>): string {
  return joined([r.relationship, r.known_since.trim() ? `since ${r.known_since.trim()}` : ''], ' · ');
}

/** The picker option: "Name · Org", or the name alone. */
export function recommenderOption(r: Pick<Recommender, 'name' | 'org'>): string {
  return joined([r.name, r.org], ' · ');
}

/**
 * What the real server answers for this recommender (src/generate/lor.rs `validate`, same order
 * and wording), or null when it accepts it. The tutorial sandbox uses it, so a demo save is refused
 * exactly when a real one is (audit round 12, a5-2).
 */
export function serverRefusal(f: Partial<Record<RecField, unknown>>): string | null {
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  if (!validEmail(s(f.email))) return 'not a valid email address';
  const notes = s(f.notes);
  if ([...notes].length > 3000 || notes.includes('\0')) return 'notes are too long';
  const lines: Array<[RecField, string, number]> = [
    ['name', 'name', 120],
    ['title', 'title', 120],
    ['org', 'organization', 120],
    ['relationship', 'relationship', 200],
    ['known_since', 'known since', 60],
  ];
  for (const [key, what, max] of lines) {
    const v = s(f[key]).trim();
    if (!v) return `${what} is required`;
    if ([...v].length > max || CONTROL.test(v)) return `${what} must be one line of at most ${max} characters`;
  }
  return null;
}
