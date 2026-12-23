/**
 * gmail-match-company: the mission's company in the Resumes detail header. Gmail tracking uses it to
 * tie application emails to the mission; the server derives it (listing, name, JD, Claude) and the
 * user may set it (`PATCH /api/applications/{id} {company}`, empty clears).
 *
 * jd-title-headline: the mission's role beside it, edited by the same inline editor
 * (`PATCH /api/applications/{id} {role}`, empty clears); it becomes the headline on the next build.
 */
import type { Report } from '../../api';

export const COMPANY_MAX = 80;
export const COMPANY_RULE = `Use at most ${COMPANY_MAX} characters on one line.`;
export const ROLE_MAX = 80;

export type CompanyCheck = { ok: true; company: string | null } | { ok: 'same' } | { ok: false; error: string };
export type RoleCheck = { ok: true; role: string | null } | { ok: 'same' } | { ok: false; error: string };

/** One line, spaces squeezed, at most `max` characters; the cleaned value or the refusal. */
function checkLine(raw: string, current: string | null | undefined, max: number): { ok: true; value: string | null } | { ok: 'same' } | { ok: false; error: string } {
  const rule = `Use at most ${max} characters on one line.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f]/.test(raw.replace(/ /g, ''))) return { ok: false, error: rule };
  const value = raw.split(/\s+/).filter(Boolean).join(' ');
  if ([...value].length > max) return { ok: false, error: rule };
  if (value === (current ?? '').trim()) return { ok: 'same' };
  return { ok: true, value: value || null };
}

/** The server's rule (mail::company::check_user): one line, spaces squeezed, at most 80 characters. */
export function checkCompany(raw: string, current: string | null | undefined): CompanyCheck {
  const c = checkLine(raw, current, COMPANY_MAX);
  return c.ok === true ? { ok: true, company: c.value } : c;
}

/** The server's rule for `PATCH {role}`: one line, trimmed, at most 80 characters; empty clears. */
export function checkRole(raw: string, current: string | null | undefined): RoleCheck {
  const c = checkLine(raw, current, ROLE_MAX);
  return c.ok === true ? { ok: true, role: c.value } : c;
}

/** What the header button says: the company, a guess mark, or "Add company". */
export function companyLabel(a: { company?: string | null; company_by?: string | null }): { text: string; guess: boolean; empty: boolean } {
  const c = a.company?.trim();
  if (!c) return { text: 'Add company', guess: false, empty: true };
  return { text: c, guess: a.company_by === 'guess', empty: false };
}

/** The role button: the role, an AI mark when Claude named it (never on the user's own), or "Add role". */
export function roleLabel(a: { role?: string | null; role_by?: string | null; role_ai?: boolean }): { text: string; ai: boolean; empty: boolean } {
  const r = a.role?.trim();
  if (!r) return { text: 'Add role', ai: false, empty: true };
  return { text: r, ai: !!a.role_ai && a.role_by !== 'user', empty: false };
}

const ORIGIN: Record<string, string> = { jd_title: 'From the job title', profile: 'From your profile', fixed: 'Fixed in build options' };

/** The build report's headline line ("From the job title · Staff left out: not in your profile"); null for older builds. */
export function headlineOriginLine(r: Pick<Report, 'headline_origin' | 'headline_removed'> | null | undefined): string | null {
  const o = r?.headline_origin ? ORIGIN[r.headline_origin] : undefined;
  if (!o) return null;
  const removed = (r?.headline_removed ?? []).filter((w) => w.trim());
  return removed.length ? `${o} · ${removed.join(', ')} left out: not in your profile` : o;
}

const MATCHED = 'Summary: matched to the job title';

/**
 * summary-follows-title: the build report's summary line beside the headline line; null for older
 * builds. `ai` asks for the AI mark (Claude's polish was used); `refused` is the guard's reason when
 * the polish was refused, shown behind an info tip.
 */
export function summaryOriginLine(
  r: Pick<Report, 'summary_origin' | 'summary_note' | 'summary_fit_refused'> | null | undefined,
): { text: string; ai: boolean; refused: string | null } | null {
  const refused = r?.summary_fit_refused?.trim() || null;
  switch (r?.summary_origin) {
    case 'role_swap':
      return { text: MATCHED, ai: false, refused };
    case 'claude':
      return { text: `${MATCHED} · polished by Claude`, ai: true, refused: null };
    case 'profile': {
      const note = r.summary_note?.trim();
      return { text: note ? `Summary: as written · ${note}` : 'Summary: as written', ai: false, refused };
    }
    default:
      return null;
  }
}
