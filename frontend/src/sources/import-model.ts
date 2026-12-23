import type { ApplyRequest, ImportDoc, Proposal, Section, SourcesInput } from '../api';

/**
 * The review of an imported resume (design D11, D14): grouping, the tick rules (bullet ↔ role),
 * the role-needs-a-bullet check, typed values that win over proposals, and the apply request.
 * The client only ever sends proposal ids; the server takes every value from its own copy (D12).
 */
export const SECTIONS: readonly Section[] = ['basics', 'headline', 'summary', 'links', 'roles', 'projects', 'education', 'skills', 'certifications'];

export const SECTION_LABELS: Record<Section, string> = {
  basics: 'Your details',
  headline: 'Headline',
  summary: 'Summary',
  links: 'Links',
  roles: 'Roles',
  projects: 'Projects',
  education: 'Education',
  skills: 'Skills',
  certifications: 'Certifications',
};

export interface ReviewItem {
  proposal: Proposal;
  /** For a role or a project: its bullets (any status), in order. */
  bullets: Proposal[];
}

export interface ReviewGroup {
  section: Section;
  /** Proposals with a checkbox (status other than `same`); bullets are nested under their role. */
  items: ReviewItem[];
  /** Already in the profile: collapsed, no checkbox. */
  same: Proposal[];
}

/** One group per section that has proposals, in section order. */
export function groupBySection(proposals: readonly Proposal[]): ReviewGroup[] {
  const out: ReviewGroup[] = [];
  for (const section of SECTIONS) {
    const mine = proposals.filter((p) => p.section === section && p.field !== 'bullet');
    if (!mine.length) continue;
    const items: ReviewItem[] = [];
    const same: Proposal[] = [];
    for (const p of mine) {
      const bullets = proposals.filter((b) => b.field === 'bullet' && b.parent === p.id);
      // A `same` role still lists its new bullets (they can be added to it); only a role whose bullets are all there collapses.
      if (p.status === 'same' && !bullets.some((b) => b.status !== 'same')) same.push(p, ...bullets);
      else items.push({ proposal: p, bullets });
    }
    out.push({ section, items, same });
  }
  return out;
}

/** The ids ticked at first (D11 `default_checked`). */
export function defaultTicks(proposals: readonly Proposal[]): Set<string> {
  return new Set(proposals.filter((p) => p.default_checked && p.status !== 'same').map((p) => p.id));
}

/** A role's title and company as they will be saved: swapped when its id is in `swapped`. */
export function roleNames(p: Proposal, swapped: ReadonlySet<string> = new Set()): { title: string; company: string } | null {
  const f = p.fields;
  if (p.field !== 'role' || !f || !('title' in f)) return null;
  return swapped.has(p.id) ? { title: f.company, company: f.title } : { title: f.title, company: f.company };
}

/** A project's name, stack, dates and link, or null for anything else. */
export function projectFields(p: Proposal): { name: string; stack: string; dates: string; link: string } | null {
  const f = p.fields;
  return p.field === 'project' && f && 'name' in f ? f : null;
}

/** "Title · Company · Dates" for a role (as it will be saved), "Name · Stack · Dates" for a project, else its value. */
export function proposalLabel(p: Proposal, swapped: ReadonlySet<string> = new Set()): string {
  const names = roleNames(p, swapped);
  const f = p.fields;
  if (names && f && 'dates' in f) return [names.title, names.company, f.dates].filter(Boolean).join(' · ');
  const project = projectFields(p);
  if (project) return [project.name, project.stack, project.dates].filter(Boolean).join(' · ');
  return p.value;
}

/** A role's title or a project's name: what its bullets are listed under. */
export function roleTitle(p: Proposal, swapped: ReadonlySet<string> = new Set()): string {
  return roleNames(p, swapped)?.title || projectFields(p)?.name || p.value;
}

/** Swap a role's title and company, or swap them back. */
export function toggleSwap(swapped: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(swapped);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

const byId = (proposals: readonly Proposal[], id: string) => proposals.find((p) => p.id === id);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Tick or untick one proposal (D14). Ticking a bullet ticks its role or project (unless it is
 * already in the profile); unticking a role or project unticks its bullets. `message` is the polite
 * announcement, or ''.
 */
export function toggleTick(proposals: readonly Proposal[], ticked: ReadonlySet<string>, id: string, on: boolean): { ticked: Set<string>; message: string } {
  const next = new Set(ticked);
  const p = byId(proposals, id);
  if (!p) return { ticked: next, message: '' };
  let message = '';
  if (on) {
    next.add(id);
    if (p.field === 'bullet' && p.parent) {
      const role = byId(proposals, p.parent);
      if (role && role.status !== 'same' && !next.has(role.id)) {
        next.add(role.id);
        message = `Also ticked the ${role.field === 'project' ? 'project' : 'role'} ${roleTitle(role)}.`;
      }
    }
  } else {
    next.delete(id);
    if (p.field === 'role' || p.field === 'project') {
      const gone = proposals.filter((b) => b.parent === id && next.has(b.id));
      for (const b of gone) next.delete(b.id);
      if (gone.length) message = `Unticked ${plural(gone.length, 'bullet', 'bullets')}.`;
    }
  }
  return { ticked: next, message };
}

/** Ticked new roles and projects with no ticked bullet: the server would refuse them (400 role_without_bullets). */
export function rolesWithoutBullets(proposals: readonly Proposal[], ticked: ReadonlySet<string>): string[] {
  return proposals
    .filter((p) => (p.field === 'role' || p.field === 'project') && p.status === 'new' && ticked.has(p.id))
    .filter((role) => !proposals.some((b) => b.parent === role.id && ticked.has(b.id)))
    .map((p) => p.id);
}

/**
 * Proposals that typed values replace (D14 "Typed values win"): id → the step the value was typed
 * in (1 for details, 2 for links). They are shown unticked and disabled, and never sent.
 */
export function conflictsFor(proposals: readonly Proposal[], sources: SourcesInput | undefined): Map<string, 1 | 2> {
  const out = new Map<string, 1 | 2>();
  if (!sources) return out;
  for (const p of proposals) {
    if ((p.section === 'basics' || p.section === 'headline') && sources.basics) {
      const v = (sources.basics as Record<string, string | null | undefined>)[p.field];
      if (typeof v === 'string' && v.trim()) out.set(p.id, 1);
    }
    if (p.section === 'links' && sources.links && p.field !== 'other') {
      const v = sources.links[p.field as 'linkedin' | 'github' | 'x' | 'portfolio'];
      if (typeof v === 'string' && v.trim()) out.set(p.id, 2);
    }
  }
  return out;
}

/**
 * What the review treats as typed (wizard-w2, d10-2): the sources to save, plus the name and email
 * from step 1 even when they equal the profile and so are not sent. Step 1 always has them, so the
 * resume's own name and email are always shown as "You typed this in step 1" and never sent.
 */
export function stepOneTyped(sources: SourcesInput | undefined, account: { name: string; email: string }): SourcesInput | undefined {
  const name = account.name.trim();
  const email = account.email.trim();
  if (!name && !email) return sources;
  return { ...sources, basics: { ...(name ? { name } : {}), ...(email ? { email } : {}), ...sources?.basics } };
}

/**
 * The ids to send: ticked, in proposal order, without conflicts or entries already in the profile.
 * `typed` (default: `sources`) is what counts as typed for the conflicts (see `stepOneTyped`).
 */
export function acceptedIds(doc: ImportDoc, ticked: ReadonlySet<string>, sources?: SourcesInput, typed: SourcesInput | undefined = sources): string[] {
  const conflicts = conflictsFor(doc.proposals, typed);
  return doc.proposals.filter((p) => ticked.has(p.id) && !conflicts.has(p.id) && p.status !== 'same').map((p) => p.id);
}

/**
 * The apply body (D12, D24): ids only, the revision read, the typed sources when there are any, and
 * the accepted roles the user swapped (title ↔ company), when there are any.
 */
export function buildApplyRequest(
  doc: ImportDoc,
  ticked: ReadonlySet<string>,
  sources?: SourcesInput,
  typed: SourcesInput | undefined = sources,
  swapped: ReadonlySet<string> = new Set(),
): ApplyRequest {
  const accepted = acceptedIds(doc, ticked, sources, typed);
  const req: ApplyRequest = { accepted, profile_rev: doc.profile_rev };
  if (sources && (sources.basics || sources.links)) req.sources = sources;
  const swaps = accepted.filter((id) => swapped.has(id));
  if (swaps.length) req.swapped = swaps;
  return req;
}

/** The number of entries an apply wrote (the toast: "Saved to your profile: 9 entries"). */
export function entryCount(applied: Record<string, number>): number {
  return Object.values(applied).reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
}

export const entriesText = (n: number) => plural(n, 'entry', 'entries');

/** Whether the file has anything that is not already in the profile (p5-20). */
export function hasNew(proposals: readonly Proposal[]): boolean {
  return proposals.some((p) => p.status !== 'same');
}
