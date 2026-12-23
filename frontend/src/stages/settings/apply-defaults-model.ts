import type { ApplyDefaults, EeoChoice, EeoKey } from '../../api';

/**
 * Settings → Preferences → "Application answers" (add-auto-apply D14, D18.6): pure helpers. The
 * checks mirror the server's (src/apply/defaults.rs) so most mistakes are caught before sending; the
 * server stays the authority (400 `invalid_defaults`, mapped by `fieldErrors`).
 */

export const EEO_KEYS: readonly EeoKey[] = ['gender', 'race', 'hispanic_latino', 'veteran', 'disability'];

export const EEO_LABELS: Readonly<Record<EeoKey, string>> = {
  gender: 'Gender',
  race: 'Race',
  hispanic_latino: 'Hispanic or Latino',
  veteran: 'Veteran status',
  disability: 'Disability status',
};

export const MAX_TEXT = 60;
export const MAX_LABEL = 80;

export function emptyDefaults(): ApplyDefaults {
  return { v: 1, work_authorized: null, needs_sponsorship: null, notice_period: null, salary_expectation: null, eeo: { gender: null, race: null, hispanic_latino: null, veteran: null, disability: null } };
}

export function cloneDefaults(d: ApplyDefaults): ApplyDefaults {
  return JSON.parse(JSON.stringify(d)) as ApplyDefaults;
}

export function defaultsDirty(a: ApplyDefaults | null, b: ApplyDefaults | null): boolean {
  return JSON.stringify(a) !== JSON.stringify(b);
}

/** A one-line answer of 1-60 characters with no link, email or `@` (D14); null when fine. */
export function checkText(s: string): string | null {
  const t = s.trim();
  if (!t) return 'Write an answer, or leave it not set.';
  if (/[\n\r\u0000-\u001f\u007f]/.test(t)) return 'Keep it to one line.';
  if ([...t].length > MAX_TEXT) return 'Keep it to 60 characters or fewer.';
  const lower = t.toLowerCase();
  if (t.includes('@') || lower.includes('://') || lower.includes('www.')) return 'Leave out links and email addresses.';
  return null;
}

/** An EEO option label typed to match the site's: 1-80 characters, one line. */
export function checkLabel(s: string): string | null {
  const t = s.trim();
  if (!t) return 'Type the option exactly as the site shows it.';
  if (/[\u0000-\u001f\u007f]/.test(t) || [...t].length > MAX_LABEL) return 'Keep it to 80 characters or fewer, on one line.';
  return null;
}

/** Per-field messages (keys `notice_period`, `salary_expectation`, `eeo.<key>`); {} when all is well. */
export function checkDefaults(d: ApplyDefaults): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['notice_period', 'salary_expectation'] as const) {
    const v = d[k];
    if (v !== null) {
      const e = checkText(v);
      if (e) out[k] = e;
    }
  }
  for (const k of EEO_KEYS) {
    const c = d.eeo[k];
    if (c && typeof c === 'object') {
      const e = checkLabel(c.label);
      if (e) out[`eeo.${k}`] = e;
    }
  }
  return out;
}

/** The server's 400 `invalid_defaults` body (`errors[{field, code, message}]`) as field messages. */
export function fieldErrors(body: unknown): Record<string, string> {
  const errs = (body as { errors?: unknown } | null)?.errors;
  if (!Array.isArray(errs)) return {};
  const out: Record<string, string> = {};
  for (const e of errs) {
    const r = e as { field?: unknown; message?: unknown };
    if (typeof r.field === 'string' && typeof r.message === 'string' && !(r.field in out)) out[r.field] = r.message;
  }
  return out;
}

/** The EEO select's value: '' Not set, 'decline', or 'label' (Use this answer). */
export type EeoSelect = '' | 'decline' | 'label';

export function eeoToSelect(c: EeoChoice): EeoSelect {
  if (c === null) return '';
  return c === 'decline' ? 'decline' : 'label';
}

export function eeoFromSelect(v: string, label: string): EeoChoice {
  if (v === 'decline') return 'decline';
  if (v === 'label') return { label };
  return null;
}

export type YesNo = 'yes' | 'no' | 'unset';

export function boolToRadio(b: boolean | null): YesNo {
  return b === null ? 'unset' : b ? 'yes' : 'no';
}

export function radioToBool(v: string): boolean | null {
  return v === 'yes' ? true : v === 'no' ? false : null;
}

/** An empty text field is "not set" (null); otherwise the text as typed. */
export function textOrNull(s: string): string | null {
  return s.trim() ? s : null;
}

// ------------------------------------------------------------------ apply-agent A7: "Let Claude fill every field"

/** The confirm's question (short; the lists below go in the confirm itself and the info tip). */
export const FILL_ALL_CONFIRM = 'Let Claude fill every field? You still review and submit.';
/** What turning it on covers. */
export const FILL_ALL_COVERS: readonly string[] = [
  'Qualification questions, only with a quote from your profile',
  'Consent boxes such as privacy notices',
  'Self-identification: your saved choice, else the decline option',
];
/** What it never does. */
export const FILL_ALL_NEVER: readonly string[] = [
  'Background checks and legal attestations stay with you',
  'Nothing is sent until you press Submit',
];

/** The PUT body: turning it on always carries the user's confirm; turning it off needs none. */
export function fillAllRequest(on: boolean): { enabled: boolean; confirm?: boolean } {
  return on ? { enabled: true, confirm: true } : { enabled: false };
}
