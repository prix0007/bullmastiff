/**
 * Settings → Connections → AI, the words (desktop-ai-provider 8, 9.1): the provider choices, the
 * key row, the key check's results, the cost line and the monthly limit. Pure, so the card and
 * its tests read the same copy.
 */
import type { AiKey, AiProvider, AiStatus, AiUsage } from '../../lib/ai-api';

/** The Check key button offers Cancel once a check has run this long. */
export const CHECK_CANCEL_AFTER_MS = 3_000;

export interface ProviderOption {
  value: AiProvider;
  label: string;
  /** Its state in words (never colour alone), or ''. */
  note: string;
  disabled: boolean;
}

function cliNote(s: AiStatus): string {
  const c = s.cli;
  if (!c.found) return 'Not found on this computer';
  if (c.outdated) return 'Update Claude Code';
  if (!c.signed_in) return 'Signed out';
  return c.version ? `Signed in · ${c.version}` : 'Signed in';
}

export function providerOptions(s: AiStatus): ProviderOption[] {
  return [
    { value: 'api', label: 'API key', note: s.key.source === 'env' ? 'Developer override' : '', disabled: false },
    { value: 'claude-code', label: 'Claude Code (your own install)', note: cliNote(s), disabled: !s.cli.found },
    { value: 'off', label: 'Off', note: '', disabled: false },
  ];
}

/** "On · API key", "On · Claude Code", "Off" (and why a key needs fixing). */
export function statusText(s: AiStatus): string {
  if (s.provider === 'api') return s.state === 'invalid' ? 'On · API key · key stopped working' : 'On · API key';
  if (s.provider === 'claude-code') return 'On · Claude Code';
  return 'Off';
}

/** "Key ending …a1F2 · saved in keychain", or null when no key is set. */
export function keyRowText(k: AiKey): string | null {
  if (!k.stored || !k.last4) return null;
  const where = k.source === 'env' ? 'developer override' : 'saved in keychain';
  return `Key ending …${k.last4} · ${where}${k.unchecked ? ' · not checked yet' : ''}`;
}

export type KeyAction = 'replace' | 'check' | 'remove';

/** A key from the environment can be checked but not replaced or removed here. */
export function keyActions(s: AiStatus): KeyAction[] {
  if (!s.key.stored) return [];
  return s.key.source === 'env' ? ['check'] : ['replace', 'check', 'remove'];
}

export interface CheckView {
  text: string;
  tone: 'ok' | 'warn' | 'bad';
  /** The key is wrong: mark the field invalid and focus it. */
  invalid: boolean;
  /** Anthropic could not be reached: the key may be saved, unchecked. */
  saveUnchecked: boolean;
}

const CHECKS: Record<string, CheckView> = {
  ok: { text: 'Key works.', tone: 'ok', invalid: false, saveUnchecked: false },
  invalid_key: { text: 'Anthropic rejected this key. Check you copied all of it.', tone: 'bad', invalid: true, saveUnchecked: false },
  no_credit: { text: 'This key has no credit. Add credit in the Anthropic console.', tone: 'bad', invalid: false, saveUnchecked: false },
  rate_limited: { text: 'Anthropic is busy. Try again in a minute.', tone: 'warn', invalid: false, saveUnchecked: false },
  offline: { text: "Can't reach Anthropic. Check your connection.", tone: 'warn', invalid: false, saveUnchecked: true },
  timeout: { text: 'Anthropic took too long to answer.', tone: 'warn', invalid: false, saveUnchecked: true },
};

export function checkResult(code: string): CheckView {
  return CHECKS[code] ?? { text: "Couldn't check the key.", tone: 'bad', invalid: false, saveUnchecked: false };
}

/**
 * Before ai-core, Off can't win over a developer key set where the server starts (the chat endpoints
 * fall back to it); the card says so instead of pretending AI is off.
 */
export const OFF_BLOCKED = "AI stays on while a developer key is set.";

const REFUSALS: Record<string, string> = {
  no_key: 'Add a key first.',
  cli_missing: "Claude Code wasn't found on this computer.",
  cli_signed_out: 'Claude Code is signed out. Open it, sign in, then try again.',
  cli_outdated: 'Update Claude Code, then try again.',
};

export function providerRefusal(code: string, fallback = "Couldn't switch the AI provider."): string {
  return REFUSALS[code] ?? fallback;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** "≈ $0.42 today · $6.10 this month", or null before the usage is known. */
export function costLine(today: AiUsage | null, month: AiUsage | null): string | null {
  if (!today || !month) return null;
  if (!month.calls && !today.calls) return 'No AI use this month.';
  return `≈ ${usd(today.api_usd_estimate)} today · ${usd(month.api_usd_estimate)} this month`;
}

/** The cost line's detail, for its info tip. */
export function costDetail(month: AiUsage | null): string {
  const asOf = month?.as_of ? ` as of ${month.as_of}` : '';
  const cli = month?.cli_equivalent_usd ? ` Claude Code use this month would cost about ${usd(month.cli_equivalent_usd)} on the API; it counts toward your Claude plan.` : '';
  return `An estimate from Anthropic's published prices${asOf}, from the tokens each call used. Your Anthropic bill is the real cost.${cli}`;
}

export const CAP_MIN = 1;
export const CAP_MAX = 10_000;
const CAP_ERROR = 'Enter an amount from 1 to 10,000 dollars, or leave it empty.';

/** The monthly limit as typed: a number of dollars, or null for none. */
export function parseCap(raw: string): { value: number | null; error: string } {
  const t = raw.trim();
  if (!t) return { value: null, error: '' };
  const v = Number(t);
  if (!/^\d+(\.\d{1,2})?$/.test(t) || !Number.isFinite(v) || v < CAP_MIN || v > CAP_MAX) return { value: null, error: CAP_ERROR };
  return { value: v, error: '' };
}

/** A pasted key without surrounding spaces, line breaks or quotes. */
export function trimKey(raw: string): string {
  return raw.replace(/\s+/g, '').replace(/^["'`]+|["'`]+$/g, '');
}

// ------------------------------------------------------------------ model picker (ai-model-picker)

export interface ModelOption {
  value: string;
  label: string;
}

const MODEL_NAMES: Record<string, string> = {
  'claude-opus-5-5': 'Claude Opus 5.5',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5',
  'claude-haiku-5-5': 'Claude Haiku 5.5',
};

/** The models Settings offers (the server's `OFFERED`), the default first. */
export const MODEL_OPTIONS: readonly ModelOption[] = [
  { value: 'claude-opus-5-5', label: 'Claude Opus 5.5 · default' },
  { value: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { value: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
];

/** '' = background tasks use the same model. */
export const BACKGROUND_OPTIONS: readonly ModelOption[] = [{ value: '', label: 'Same as model' }, ...Object.entries(MODEL_NAMES).map(([value, label]) => ({ value, label }))];

export const MODEL_HINT = 'Cheaper models cost less per call.';

export const MODEL_TIP =
  'Model is used for everything you ask for: polish, letters, the assistant. Background tasks run on their own: reading Gmail emails, naming mission companies and ranking job search results. Sonnet and Haiku cost less per call than Opus; Opus is the default and gives the best results. Applies to your API key and to Claude Code.';

export function modelSaved(field: 'model' | 'background_model', value: string): string {
  if (field === 'model') return `Model saved: ${MODEL_NAMES[value] ?? value}.`;
  return value ? `Background tasks now use ${MODEL_NAMES[value] ?? value}.` : 'Background tasks now use the same model.';
}

export function modelSaveError(message: string): string {
  return `Not saved (${message}). Your previous choice is kept; pick again to retry.`;
}
