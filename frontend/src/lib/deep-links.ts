/**
 * Deep links into the exact item in its source (add-documents-library, design D8). The strings are
 * fixed by contract/deep-links.json; the server builds the same `source_link` and `approve_link`.
 * Every link is a hash route; after a stage handles one it replaces the hash with its plain route
 * (`replaceHash`), so reload and Back behave.
 */

export type LibraryKindName = 'cover_letter' | 'answers' | 'interview_prep' | 'recommendation_letter' | 'outreach_email';
export const LIBRARY_KINDS: readonly LibraryKindName[] = ['cover_letter', 'answers', 'interview_prep', 'recommendation_letter', 'outreach_email'];
export const isLibraryKind = (k: string | undefined): k is LibraryKindName => !!k && (LIBRARY_KINDS as readonly string[]).includes(k);

const enc = encodeURIComponent;
const APPROVE = '/approve';

/** `#/resumes/documents`, or `#/resumes/documents/{kind}/{id}` for one item. */
export function documentsHref(kind?: string, id?: string): string {
  return kind && id ? `#/resumes/documents/${enc(kind)}/${enc(id)}` : '#/resumes/documents';
}

/** The generator drawer on one document: `#/resumes/generate/{id}[/approve]`. */
export function generatorHref(id: string, approve = false): string {
  return `#/resumes/generate/${enc(id)}${approve ? APPROVE : ''}`;
}

/** One letter in the Letters editor: `#/letters/letter/{id}[/approve]`. */
export function letterHref(id: string, approve = false): string {
  return `#/letters/letter/${enc(id)}${approve ? APPROVE : ''}`;
}

/** One email in Outreach: `#/outreach/email/{id}`. */
export function emailHref(id: string): string {
  return `#/outreach/email/${enc(id)}`;
}

interface LinkItem {
  kind: string;
  id: string;
  mission_id: string | null;
  needs_approval: boolean;
}

/** Where the item lives (null for a generated document made outside a mission). */
export function sourceLink(item: LinkItem): string | null {
  switch (item.kind) {
    case 'cover_letter':
    case 'answers':
    case 'interview_prep':
      return item.mission_id ? generatorHref(item.id) : null;
    case 'recommendation_letter':
      return letterHref(item.id);
    case 'outreach_email':
      return emailHref(item.id);
    default:
      return null;
  }
}

/** The source's approval, focused but never armed (null without an approval flow). */
export function approveLink(item: LinkItem): string | null {
  const src = sourceLink(item);
  return item.needs_approval && src && item.kind !== 'outreach_email' ? src + APPROVE : null;
}

/** What the Resumes stage shows for its route (the hash parts after `resumes`). */
export type ResumesRoute = { view: 'missions' } | { view: 'documents'; kind?: LibraryKindName; id?: string } | { view: 'generate'; id: string; intent: 'read' | 'approve' };

export function resumesRoute(rest: readonly string[]): ResumesRoute {
  const [head, a, b] = rest;
  if (head === 'documents') return isLibraryKind(a) && b ? { view: 'documents', kind: a, id: b } : { view: 'documents' };
  if (head === 'generate' && a) return { view: 'generate', id: a, intent: b === 'approve' ? 'approve' : 'read' };
  return { view: 'missions' };
}

/** `letter/{id}[/approve]` in Letters, or null. */
export function lettersRoute(rest: readonly string[]): { id: string; approve: boolean } | null {
  const [head, id, tail] = rest;
  return head === 'letter' && id ? { id, approve: tail === 'approve' } : null;
}

/** `email/{id}` in Outreach, or null. */
export function outreachRoute(rest: readonly string[]): { id: string } | null {
  const [head, id] = rest;
  return head === 'email' && id ? { id } : null;
}

/** Swap the hash without a history entry and without a `hashchange` (design D1, D8). */
export function replaceHash(hash: string): void {
  if (location.hash === hash) return;
  history.replaceState(history.state, '', hash);
}

/**
 * Implemented by `hud-generator` (Track C): open one exact document. With 'approve' it focuses the
 * existing Approve button, never arming or confirming it.
 */
export interface DocumentOpener {
  openDocument?(id: string, intent: 'read' | 'approve'): Promise<void>;
}
