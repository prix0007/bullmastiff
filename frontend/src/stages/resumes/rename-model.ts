/**
 * mission-rename: the inline rename editor of the Resumes detail header, as a pure state machine
 * (design D7), plus the name rules and the download name the server uses (D3, D6).
 *
 * idle ──start──▶ editing ──submit (changed, valid)──▶ saving ──saved──▶ idle
 *                  │  ▲ └──submit (same name) / cancel──▶ idle      │
 *                  │  └──────────────failed (keeps the text)─────────┘
 *                  └──submit (invalid)──▶ editing with the reason
 *
 * Enter, Save and leaving the input are all `submit`; Esc is `cancel`. A blur that follows Esc
 * reaches an idle editor and does nothing. While saving, every other event is ignored.
 */

export const NAME_MAX = 120;
export const NAME_RULE = 'Use 1 to 120 characters on one line, with a letter or digit.';

export type NameCheck = { ok: true; name: string } | { ok: 'same' } | { ok: false; error: string };

/** The server's rule (tracker::check_job_name) plus "another mission already has it". */
export function checkName(raw: string, current: string, others: readonly string[]): NameCheck {
  const name = raw.trim();
  const n = [...name].length;
  // eslint-disable-next-line no-control-regex
  if (n === 0 || n > NAME_MAX || /[\u0000-\u001f\u007f-\u009f]/.test(name) || !/[A-Za-z0-9]/.test(name)) return { ok: false, error: NAME_RULE };
  if (name === current.trim()) return { ok: 'same' };
  const low = name.toLowerCase();
  if (others.some((o) => o.trim().toLowerCase() === low)) return { ok: false, error: 'Another mission already has this name.' };
  return { ok: true, name };
}

export type RenameState =
  | { phase: 'idle' }
  | { phase: 'editing'; text: string; error: string | null; failed: boolean }
  | { phase: 'saving'; text: string };

export type RenameEvent =
  | { type: 'start'; current: string }
  | { type: 'input'; text: string }
  | { type: 'cancel' }
  | { type: 'submit'; current: string; others: readonly string[] }
  | { type: 'saved' }
  | { type: 'failed'; message: string };

const IDLE: RenameState = { phase: 'idle' };

export function renameStep(s: RenameState, e: RenameEvent): RenameState {
  if (s.phase === 'saving') {
    if (e.type === 'saved') return IDLE;
    if (e.type === 'failed') return { phase: 'editing', text: s.text, error: e.message, failed: true };
    return s;
  }
  if (s.phase === 'idle') return e.type === 'start' ? { phase: 'editing', text: e.current, error: null, failed: false } : s;
  switch (e.type) {
    case 'input':
      return { phase: 'editing', text: e.text, error: null, failed: false };
    case 'cancel':
      return IDLE;
    case 'submit': {
      const c = checkName(s.text, e.current, e.others);
      if (c.ok === 'same') return IDLE;
      if (c.ok === false) return { ...s, error: c.error, failed: false };
      return { phase: 'saving', text: c.name };
    }
    default:
      return s;
  }
}

/** The server's `engine::slugify`: ASCII letters and digits, `+` as "plus", runs of anything else as one `-`. */
export function slugify(s: string): string {
  let out = '';
  for (const c of s) {
    if (/[A-Za-z0-9]/.test(c)) out += c;
    else if (c === '+') out += 'plus';
    else if (out && !out.endsWith('-')) out += '-';
  }
  return out.replace(/-+$/, '');
}

/** The PDF's download name (D6): the stored `<first>-<slug>-Resume.pdf` with the current name's slug. */
export function downloadName(a: { job: string; slug?: string; pdf: string }): string {
  const stored = (a.pdf || '').split('/').pop() ?? '';
  // A tutorial's demo mission (or an old record) may have no slug: then the stored name stands.
  const slug = (a.slug ?? '').trim();
  if (!slug) return stored;
  const suffix = `-${slug}-Resume.pdf`;
  const next = slugify(a.job ?? '');
  if (!next || !stored.endsWith(suffix)) return stored;
  const first = stored.slice(0, -suffix.length);
  return first ? `${first}-${next}-Resume.pdf` : stored;
}
