/**
 * Step 1's optional details (design D5): phone, location and headline. The client mirrors
 * `src/core/sources.rs`; the server decides. Name and email stay in `shell/onboarding-model.ts`
 * (`validateAccount`), as the account API checks them.
 */
export interface BasicsError {
  code: string;
  message: string;
}

export const BASICS_MESSAGES = {
  bad_phone: 'Enter a phone number with 7 to 15 digits, like +1 555 010 0199.',
  location_too_long: 'Keep the location under 100 characters.',
  headline_too_long: 'Keep the headline under 120 characters.',
} as const;

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const len = (s: string) => [...s].length;
const e = (code: keyof typeof BASICS_MESSAGES): BasicsError => ({ code, message: BASICS_MESSAGES[code] });

/** At most 30 characters of digits, spaces and + ( ) - ., with 7 to 15 digits. Empty is fine (optional). */
export function validatePhone(value: string): BasicsError | null {
  const v = value.trim();
  if (!v) return null;
  const digits = v.replace(/\D/g, '').length;
  if (len(v) > 30 || !/^[0-9 +().-]+$/.test(v) || digits < 7 || digits > 15) return e('bad_phone');
  return null;
}

export function validateLocation(value: string): BasicsError | null {
  const v = value.trim();
  if (!v) return null;
  return len(v) > 100 || CONTROL.test(v) ? e('location_too_long') : null;
}

export function validateHeadline(value: string): BasicsError | null {
  const v = value.trim();
  if (!v) return null;
  return len(v) > 120 || CONTROL.test(v) ? e('headline_too_long') : null;
}

/** The blank profile's stand-ins (tests/fixtures/sources/blank-profile.toml): shown as placeholders, never as values (w2-3). */
const TEMPLATE_VALUES = new Set(['your name', 'you@example.com', 'your headline']);

export function isTemplateValue(value: string | null | undefined): boolean {
  return !!value && TEMPLATE_VALUES.has(value.trim().replace(/\s+/g, ' ').toLowerCase());
}

/**
 * Text with a line-break chance after each `@`, `/` and `.` (w2-2): an email or a URL wraps between
 * its parts, not mid-word. Returns the text pieces with `null` where a `<wbr>` goes.
 */
export function breakable(text: string): Array<string | null> {
  if (!/[@/.]/.test(text) || /\s/.test(text.trim())) return [text];
  const out: Array<string | null> = [];
  for (const part of text.split(/(?<=[@/.])(?=[^@/.])/)) {
    if (out.length) out.push(null);
    out.push(part);
  }
  return out;
}
