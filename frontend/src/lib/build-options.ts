import type { BuildOptions, PagesOption, SectionsOption } from '../api';

/**
 * Resume build options (add-resume-build-options): labels and rules shared by Settings → Resume
 * defaults, the Resumes Build options dialog and the new-resume form. The server checks the same
 * rules (src/core/build_options.rs); these keep the controls honest before a save.
 */

export type { BuildOptions };
export type SectionKey = keyof SectionsOption;

/** The sections the template prints, in resume order. */
export const SECTION_KEYS: readonly SectionKey[] = ['summary', 'skills', 'experience', 'projects', 'education', 'certifications'];
export const SECTION_LABELS: Readonly<Record<SectionKey, string>> = {
  summary: 'Summary',
  skills: 'Skills',
  experience: 'Experience',
  projects: 'Projects',
  education: 'Education',
  certifications: 'Certifications',
};
/** The sections that make a resume (at least one stays on). */
const CONTENT: readonly SectionKey[] = ['experience', 'projects', 'skills', 'education'];

export function pagesLabel(p: PagesOption | undefined | null): string {
  if (p === undefined || p === null) return '';
  if (p === 'fit') return 'fit content';
  return p === 1 ? '1 page' : `${p} pages`;
}

const sectionsOff = (s: SectionsOption | undefined) => SECTION_KEYS.filter((k) => s?.[k] === false).length;

/** "Uses your defaults", or "Custom: 1 page, fixed headline, 1 section off" (as the server says it). */
export function optionsLabel(o: BuildOptions | null | undefined): string {
  const parts: string[] = [];
  if (o?.pages !== undefined && o.pages !== null) parts.push(pagesLabel(o.pages));
  if (o?.headline) parts.push('fixed headline');
  if (o?.summary) parts.push('fixed summary');
  const off = sectionsOff(o?.sections);
  if (off) parts.push(off === 1 ? '1 section off' : `${off} sections off`);
  const links = o?.hidden_links?.length ?? 0;
  if (links) parts.push(links === 1 ? '1 link off' : `${links} links off`);
  return parts.length ? `Custom: ${parts.join(', ')}` : 'Uses your defaults';
}

/** The content sections that are on (and, given `has`, that the profile has content for). */
export function contentOn(s: SectionsOption | undefined, has?: SectionsOption): SectionKey[] {
  return CONTENT.filter((k) => s?.[k] !== false && has?.[k] !== false).sort((a, b) => SECTION_KEYS.indexOf(a) - SECTION_KEYS.indexOf(b));
}

/** Whether a section's switch may turn off: never the last content section that is on. */
export function canTurnOff(s: SectionsOption | undefined, key: SectionKey, has?: SectionsOption): boolean {
  if (!CONTENT.includes(key)) return true;
  const on = contentOn(s, has);
  return !(on.length === 1 && on[0] === key);
}

/** The sections with `key` turned on or off; a section that is on is left out (on by default). */
export function withSection(s: SectionsOption | undefined, key: SectionKey, value: boolean): SectionsOption {
  const next: SectionsOption = { ...(s ?? {}) };
  if (value) delete next[key];
  else next[key] = false;
  return next;
}

/** Options with empty fields removed (what a save sends). */
export function cleanOptions(o: BuildOptions): BuildOptions {
  const out: BuildOptions = {};
  if (o.pages !== undefined && o.pages !== null) out.pages = o.pages;
  if (o.headline?.trim()) out.headline = o.headline;
  if (o.summary?.trim()) out.summary = o.summary;
  // Only the sections that are off (the server sends every section; on is the default).
  if (o.sections && sectionsOff(o.sections)) out.sections = Object.fromEntries(SECTION_KEYS.filter((k) => o.sections?.[k] === false).map((k) => [k, false])) as SectionsOption;
  if (o.hidden_links?.length) out.hidden_links = [...o.hidden_links];
  return out;
}

export const sameOptions = (a: BuildOptions | null | undefined, b: BuildOptions | null | undefined): boolean =>
  JSON.stringify(cleanOptions(a ?? {})) === JSON.stringify(cleanOptions(b ?? {}));

interface FitReport {
  /** Pages the PDF has. */
  pages?: number;
  page_limit?: number | null;
  fit_content?: boolean;
  trimmed?: string[];
}

/**
 * What page fitting left out, said plainly (honest fitting: whole lower-relevance bullets and
 * projects, never shortened text): "Fit to 1 page: 4 lower-relevance bullets left out". Null when
 * nothing was left out or no limit applied.
 */
export function fitSummary(r: FitReport | null | undefined): { text: string; items: string[]; over?: boolean } | null {
  const items = (r?.trimmed ?? []).filter((t) => t.trim());
  if (!r || r.fit_content) return null;
  // The limit could not be met: say so (nothing more may be left out honestly) and what to do.
  const over = !!r.page_limit && !!r.pages && r.pages > r.page_limit;
  if (over) {
    const left = items.length ? `, after leaving out ${items.length} item${items.length === 1 ? '' : 's'}` : '';
    return { text: `Couldn't fit ${pagesLabel(r.page_limit as PagesOption)}: this resume has ${r.pages} pages${left}. Turn off a section or allow more pages in Build options.`, items, over: true };
  }
  if (!items.length) return null;
  const bullets = items.filter((t) => t.startsWith('bullet')).length;
  const projects = items.filter((t) => t.startsWith('project')).length;
  const parts: string[] = [];
  if (bullets) parts.push(`${bullets} lower-relevance bullet${bullets === 1 ? '' : 's'}`);
  if (projects) parts.push(`${projects} project${projects === 1 ? '' : 's'}`);
  const limit = r.page_limit ? `Fit to ${pagesLabel(r.page_limit as PagesOption)}` : 'Fit to the page limit';
  const text = parts.length ? `${limit}: ${parts.join(' and ')} left out` : `${limit}: fewer extra skills shown`;
  return { text, items };
}
