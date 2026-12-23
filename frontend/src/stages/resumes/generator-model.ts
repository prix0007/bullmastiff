import type { AnswerItem, DocKind, GeneratedDoc, GenJob } from '../../api';

/** The progress header: what is being made. The step shows only in the step list (audit round 8, V9). */
export const progressHead = (label: string): string => `Generating the ${label.toLowerCase()}…`;

/** The generators in the Resumes "Generate" menu (P5), in menu order. */
export interface GeneratorDef {
  kind: DocKind;
  label: string;
  /** One line under the menu item and above the form. */
  blurb: string;
  /** A PDF download (the cover letter only). */
  pdf: boolean;
  /** The form asks for the application's questions. */
  needsQuestions: boolean;
}

export const GENERATORS: readonly GeneratorDef[] = [
  { kind: 'cover_letter', label: 'Cover letter', blurb: 'A letter for this job, written only from your profile.', pdf: true, needsQuestions: false },
  { kind: 'answers', label: 'Application answers', blurb: 'Answers to the questions on the application form, from your profile.', pdf: false, needsQuestions: true },
  { kind: 'interview_prep', label: 'Interview prep', blurb: 'Likely questions for this job and the evidence from your profile to answer them.', pdf: false, needsQuestions: false },
];

export function generatorByKind(kind: DocKind): GeneratorDef {
  return GENERATORS.find((g) => g.kind === kind) ?? GENERATORS[0]!;
}

/** The server's limit on questions per document. */
export const MAX_QUESTIONS = 20;

/** Pasted questions: one per line; list markers ("1.", "2)", "-", "*", "•") and blank lines dropped. */
export function parseQuestions(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^(?:\d{1,2}[.)]|[-*•])\s*/, '').trim())
    .filter((l) => l.length > 0)
    .slice(0, MAX_QUESTIONS);
}

/** Why Regenerate must ask first (approved or hand-edited text would be replaced), or null. */
export function replaceWarning(d: Pick<GeneratedDoc, 'status' | 'edited'>): string | null {
  if (d.status === 'approved') return 'This text is approved. Regenerating replaces it with a new draft that you have to review and approve again.';
  if (d.edited) return 'You edited this text by hand. Regenerating replaces your edits with a new draft.';
  return null;
}

/** DRAFT until approved. */
export function statusBadge(d: Pick<GeneratedDoc, 'status'>): { text: string; tone: 'warn' | 'ok' } {
  return d.status === 'approved' ? { text: 'Approved', tone: 'ok' } : { text: 'DRAFT', tone: 'warn' };
}

/**
 * The chip on one application answer (round 12, a5-6). "Answered" only when nothing more is needed:
 * an answer that carries a hint (add your own reason, a true example) needs the user's input.
 */
export function itemChip(it: Pick<AnswerItem, 'answered' | 'note'>): { text: string; tone: 'ok' | 'warn'; icon: string } {
  if (!it.answered) return { text: 'Not answered', tone: 'warn', icon: 'exclamation-circle' };
  if (it.note?.trim()) return { text: 'Needs your input', tone: 'warn', icon: 'pencil-square' };
  return { text: 'Answered', tone: 'ok', icon: 'check2' };
}

/** The named Approve confirm (round 12, a5-3), as Letters has: says what is approved and that it was read. */
export function approveConfirmLabel(label: string): string {
  return `Confirm: I read this ${label.toLowerCase()} and approve it`;
}

/** What the status line says (and a screen reader hears when a draft opens). */
export function statusSpeech(label: string, d: Pick<GeneratedDoc, 'status'>): string {
  return d.status === 'approved' ? `${label}: approved` : `${label}: Draft, not approved`;
}

export type StepState = 'done' | 'current' | 'todo';

/** The job's steps so far, plus the ones still to come (polishing only when asked for). */
export function stepsView(job: Pick<GenJob, 'step' | 'steps' | 'state'>, polish: boolean): Array<{ name: string; state: StepState }> {
  const plan = ['Selecting evidence', ...(polish ? ['Polishing'] : []), 'Checking facts'];
  const seen = job.steps.length ? job.steps : [job.step];
  const out: Array<{ name: string; state: StepState }> = seen.map((name) => ({ name, state: name === job.step && job.state === 'running' ? 'current' : 'done' }));
  for (const name of plan) if (!seen.includes(name)) out.push({ name, state: 'todo' });
  return out;
}

/** How often a running job is polled. */
export const POLL_MS = 400;
