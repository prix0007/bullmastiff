import type { Account, SetupStatus } from '../api';
import { changedLinkCount, type LinksDraft } from '../sources/links-model';

/** First-run (and Settings → Account) checks, per field. The server checks again. */
export interface AccountErrors {
  name?: string;
  email?: string;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

export function validateAccount(name: string, email: string): AccountErrors {
  const out: AccountErrors = {};
  if (!name.trim()) out.name = 'Enter your name.';
  if (!EMAIL.test(email.trim())) out.email = 'Enter a valid email, like you@example.com.';
  return out;
}

// ------------------------------------------------------------------ the setup (desktop-first-run D1)

/**
 * The flow: `welcome` (not counted), then six numbered steps. `review` is part of step 2 (it saves
 * what About you and Your resume gathered); every step but About you and Ready is optional.
 */
export type StepId = 'welcome' | 'about' | 'resume' | 'review' | 'ai' | 'gmail' | 'browser' | 'ready';
/** The steps Skip for now can record (they show in the checklist). */
export type SkipId = 'resume' | 'ai' | 'gmail' | 'browser';

export interface StepInfo {
  id: Exclude<StepId, 'welcome' | 'review'>;
  /** The visible title and accessible name ("(optional)" included). */
  title: string;
  /** The name the announcement uses ("Step 3 of 6: Choose your AI"). */
  short: string;
  optional: boolean;
}

export const STEPS: readonly StepInfo[] = [
  { id: 'about', title: 'About you', short: 'About you', optional: false },
  { id: 'resume', title: 'Your resume (optional)', short: 'Your resume', optional: true },
  { id: 'ai', title: 'Choose your AI (optional)', short: 'Choose your AI', optional: true },
  { id: 'gmail', title: 'Gmail (optional)', short: 'Gmail', optional: true },
  { id: 'browser', title: 'Auto-apply browser (optional)', short: 'Auto-apply browser', optional: true },
  { id: 'ready', title: 'Ready', short: 'Ready', optional: false },
];

export const TOTAL_STEPS = STEPS.length;

const FLOW: readonly StepId[] = ['welcome', 'about', 'resume', 'review', 'ai', 'gmail', 'browser', 'ready'];

/** 0 for Welcome, 1-6 for the rest (the review is step 2). */
export function stepNumber(s: StepId): number {
  if (s === 'welcome') return 0;
  const id = s === 'review' ? 'resume' : s;
  return STEPS.findIndex((x) => x.id === id) + 1;
}

export function stepTitle(s: StepId): string {
  if (s === 'welcome') return 'Welcome';
  if (s === 'review') return 'Review';
  return STEPS.find((x) => x.id === s)?.title ?? '';
}

/** What a step change announces: "Step 3 of 6: Choose your AI" (Welcome is just "Welcome"). */
export function stepAnnouncement(s: StepId): string {
  if (s === 'welcome') return 'Welcome';
  const short = s === 'review' ? 'Review' : (STEPS.find((x) => x.id === s)?.short ?? '');
  return `Step ${stepNumber(s)} of ${TOTAL_STEPS}: ${short}`;
}

export const isOptional = (s: StepId): boolean => STEPS.some((x) => x.id === s && x.optional);
export const nextStep = (s: StepId): StepId => FLOW[Math.min(FLOW.length - 1, FLOW.indexOf(s) + 1)] ?? s;
export const prevStep = (s: StepId): StepId => FLOW[Math.max(0, FLOW.indexOf(s) - 1)] ?? s;

/**
 * `first-run`: the gate. `replay-real`: Run setup again from Settings (real data, starts at Your
 * resume, Esc closes). `replay`: the tutorial's demo replay (sandbox only, unchanged).
 */
export type WizardMode = 'first-run' | 'replay-real' | 'replay';

/** Where the setup opens: Welcome on a new install; step 2 once the account exists (D1). */
export function firstStep(mode: WizardMode, hasAccount: boolean): StepId {
  return mode === 'first-run' && !hasAccount ? 'welcome' : 'resume';
}

export function recordSkip(list: readonly SkipId[], step: SkipId): SkipId[] {
  return list.includes(step) ? [...list] : [...list, step];
}

export function clearSkip(list: readonly SkipId[], step: SkipId): SkipId[] {
  return list.filter((s) => s !== step);
}

/** Skip goes straight to Review when no link was added and no file was uploaded (D4). */
export function canSkipDirect(links: LinksDraft, initial: LinksDraft, importId: string | null): boolean {
  return !importId && changedLinkCount(links, initial) === 0;
}

/** "Discard the 2 links and the resume you added?" */
export function skipQuestion(links: number, resume: boolean): string {
  const parts = [links ? `the ${links} ${links === 1 ? 'link' : 'links'}` : '', resume ? 'the resume' : ''].filter(Boolean);
  return `Discard ${parts.join(' and ')} you added?`;
}

/**
 * What survives a reload in this tab (D3). Never the file, its text, the proposals, an API key or a
 * Gmail app password. v1 (the three-step wizard) is read too: its `sources` step is `resume`.
 */
export interface WizardSession {
  v: 2;
  mode: 'first-run' | 'replay-real';
  step: StepId;
  about: { phone: string; location: string; headline: string };
  links: LinksDraft;
  import_id: string | null;
  ticked: string[];
  /** Roles whose title and company were swapped in the review (fix-b). */
  swapped?: string[];
  skipped: SkipId[];
}

export const SESSION_KEY = 'bm.onboarding.v1';

const str = (v: unknown): v is string => typeof v === 'string';
const SKIPS: readonly string[] = ['resume', 'ai', 'gmail', 'browser'];

function validBody(o: Record<string, unknown>): boolean {
  const about = o.about as Record<string, unknown> | undefined;
  const links = o.links as Record<string, unknown> | undefined;
  return (
    !!about &&
    str(about.phone) &&
    str(about.location) &&
    str(about.headline) &&
    !!links &&
    ['linkedin', 'github', 'x', 'portfolio'].every((k) => str(links[k])) &&
    Array.isArray(links.other) &&
    (links.other as unknown[]).length <= 10 &&
    (links.other as unknown[]).every((r) => !!r && str((r as Record<string, unknown>).label) && str((r as Record<string, unknown>).url)) &&
    (o.import_id === null || (str(o.import_id) && /^imp-[0-9]{13}-[0-9a-f]{6}$/.test(o.import_id))) &&
    Array.isArray(o.ticked) &&
    (o.ticked as unknown[]).every(str) &&
    (o.swapped === undefined || (Array.isArray(o.swapped) && (o.swapped as unknown[]).every(str)))
  );
}

function upgrade(s: unknown): WizardSession | null {
  if (!s || typeof s !== 'object') return null;
  const o = s as Record<string, unknown>;
  if (!validBody(o)) return null;
  const base = { about: o.about, links: o.links, import_id: o.import_id, ticked: o.ticked, ...(o.swapped ? { swapped: o.swapped } : {}) } as Pick<WizardSession, 'about' | 'links' | 'import_id' | 'ticked' | 'swapped'>;
  if (o.v === 1) {
    const step = o.step === 'sources' ? 'resume' : o.step;
    if (step !== 'about' && step !== 'resume' && step !== 'review') return null;
    return { v: 2, mode: 'first-run', step, skipped: [], ...base };
  }
  if (o.v !== 2 || !FLOW.includes(o.step as StepId) || (o.mode !== 'first-run' && o.mode !== 'replay-real')) return null;
  if (!Array.isArray(o.skipped) || !(o.skipped as unknown[]).every((x) => str(x) && SKIPS.includes(x))) return null;
  return { v: 2, mode: o.mode, step: o.step as StepId, skipped: [...(o.skipped as SkipId[])], ...base };
}

/** The unfinished setup of this tab, or null (none, unreadable, or storage blocked). */
export function loadSession(): WizardSession | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    return upgrade(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function saveSession(s: WizardSession): void {
  try {
    const out: WizardSession = { v: 2, mode: s.mode, step: s.step, about: { ...s.about }, links: s.links, import_id: s.import_id, ticked: [...s.ticked], skipped: [...s.skipped] };
    if (s.swapped?.length) out.swapped = [...s.swapped];
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(out));
  } catch {
    // Storage blocked or full: a reload then starts again at step 2 (the account exists).
  }
}

export function clearSession(): void {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    // Nothing to clear.
  }
}

/**
 * The gate (D8a): the setup shows for no account, an account whose setup is not done, or an
 * unfinished setup in this tab. An account with `setup_done` true, or with no flag at all (an older
 * server), never sees it.
 */
export function needsWizard(account: Account | null): boolean {
  if (!account) return true;
  if (account.setup_done === false) return true;
  const s = loadSession();
  return s !== null && s.mode === 'first-run';
}

/** "New here?" nudges and the per-stage tutorial chips wait for setup (D8). */
export function nudgesAllowed(account: Account | null | undefined, readyDismissed: boolean): boolean {
  return !!account && (account.setup_done !== false || readyDismissed);
}

// ------------------------------------------------------------------ Ready and the checklist (D7)

export function readyPrimary(st: SetupStatus): { id: 'profile' | 'jobs'; label: string } {
  return st.profile.empty ? { id: 'profile', label: 'Complete your profile' } : { id: 'jobs', label: 'Find jobs' };
}

export type ChecklistId = 'profile' | 'ai' | 'gmail' | 'browser' | 'latex';

export interface ChecklistRow {
  id: ChecklistId;
  label: string;
  done: boolean;
  /** The status in words (never colour alone). */
  text: string;
  /** The one action ('' when there is nothing to do). */
  action: string;
  /** Where the action goes: a setup step, or a HUD route. */
  target: StepId | 'profile' | '';
  progress?: { value: number; max: number };
}

const PROVIDER_TEXT: Record<string, string> = { api: 'API key', 'claude-code': 'Claude Code' };

/** The rows of the Ready step and of Settings → Account → Setup. */
export function checklistRows(st: SetupStatus, skipped: readonly SkipId[] = []): ChecklistRow[] {
  const skippedText = (id: SkipId, text: string) => (skipped.includes(id) ? `Skipped: ${text}` : text.charAt(0).toUpperCase() + text.slice(1));
  const p = st.profile;
  const profile: ChecklistRow = p.empty
    ? { id: 'profile', label: 'Your profile', done: false, text: 'No experience yet', action: 'Complete', target: 'profile' }
    : { id: 'profile', label: 'Your profile', done: true, text: `${p.roles} ${p.roles === 1 ? 'role' : 'roles'}, ${p.skills} ${p.skills === 1 ? 'skill' : 'skills'}`, action: 'Edit', target: 'profile' };
  const ai: ChecklistRow =
    st.ai.state === 'ok'
      ? { id: 'ai', label: 'AI', done: true, text: PROVIDER_TEXT[st.ai.provider] ?? 'On', action: 'Change', target: 'ai' }
      : st.ai.state === 'unchecked'
        ? { id: 'ai', label: 'AI', done: false, text: 'Key saved, not checked yet', action: 'Check', target: 'ai' }
        : st.ai.state === 'invalid'
          ? { id: 'ai', label: 'AI', done: false, text: 'Not working', action: 'Fix', target: 'ai' }
          : { id: 'ai', label: 'AI', done: false, text: skippedText('ai', 'AI is off'), action: 'Set up', target: 'ai' };
  const gmail: ChecklistRow =
    st.gmail.state === 'connected'
      ? { id: 'gmail', label: 'Gmail', done: true, text: 'Connected', action: 'Change', target: 'gmail' }
      : st.gmail.state === 'failing'
        ? { id: 'gmail', label: 'Gmail', done: false, text: "Can't sign in", action: 'Fix', target: 'gmail' }
        : { id: 'gmail', label: 'Gmail', done: false, text: skippedText('gmail', 'not connected'), action: 'Set up', target: 'gmail' };
  const browser: ChecklistRow =
    st.browser.state === 'selected' && st.browser.name
      ? { id: 'browser', label: 'Auto-apply browser', done: true, text: st.browser.name, action: 'Change', target: 'browser' }
      : st.browser.state === 'none_found'
        ? { id: 'browser', label: 'Auto-apply browser', done: false, text: 'No supported browser found', action: 'Check again', target: 'browser' }
        : { id: 'browser', label: 'Auto-apply browser', done: false, text: skippedText('browser', 'not set'), action: 'Set up', target: 'browser' };
  const l = st.tools.latex;
  // Progress counts files against the expected total (fr-mail's warm-up); older answers sent bytes only.
  const done = typeof l.files === 'number' ? l.files : l.bytes;
  const latex: ChecklistRow =
    l.state === 'ready'
      ? { id: 'latex', label: 'PDF engine', done: true, text: 'Ready', action: '', target: '' }
      : l.state === 'downloading'
        ? { id: 'latex', label: 'PDF engine', done: false, text: 'Downloading (first time only)…', action: '', target: '', ...(l.total > 0 ? { progress: { value: Math.min(done, l.total), max: l.total } } : {}) }
        : l.state === 'missing'
          ? { id: 'latex', label: 'PDF engine', done: false, text: 'PDF engine missing. Reinstall Bullmastiff.', action: '', target: '' }
          : l.state === 'idle'
            ? { id: 'latex', label: 'PDF engine', done: false, text: 'Downloads once, the first time', action: 'Download now', target: '' }
            : { id: 'latex', label: 'PDF engine', done: false, text: l.code === 'offline' || !l.code ? 'Needs the internet once to download fonts' : 'The download stopped', action: 'Retry', target: '' };
  return [profile, ai, gmail, browser, latex];
}
