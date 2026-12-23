import type { Application, Listing, SavedSearch } from '../api';
import { announce } from '../lib/announce';
import { goTo, press, typeInto, waitFor } from '../lib/bridge';
import { HUD_EVENTS, emit } from '../lib/events';
import { toasts } from '../lib/toast';
import { openCommand } from '../shell/hud-tour';
import { SETTINGS_TABS } from '../stages/settings/tabs';
import { STAGES } from '../stages/registry';
import { COLUMNS, COLUMN_LABEL } from '../stages/pipeline/pipeline-model';
import type { PaletteItem } from './palette-model';
import { TUTORIALS } from '../tutorials/catalogue';
import { statusLabel } from '../tutorials/status';
import { tutorialRunner } from '../tutorials/runner';

/**
 * What the palette can do (p4 T4b). Every action opens a stage and presses that stage's own
 * control, so the stage's handler, confirm and guards run (design.md D16). "Send email…" and
 * "Approve a letter…" press the button that ARMS the named confirm, never the confirm itself:
 * the palette cannot send mail or approve a letter on its own (`STAGE_ACTIONS` is checked by a
 * unit test for that).
 */
export interface StageAction {
  id: string;
  title: string;
  hint: string;
  stage: string;
  /** The stage control the action presses. */
  selector: string;
  /** What to say when the control is not there (nothing to act on yet). */
  missing: string;
}

export const STAGE_ACTIONS: readonly StageAction[] = [
  {
    id: 'act:send-email',
    title: 'Send email…',
    hint: 'Outreach: asks you to confirm first',
    stage: 'outreach',
    selector: '[data-testid="draft-send"]',
    missing: 'Open a draft in Outreach first: pick an application and a contact, then Draft.',
  },
  {
    id: 'act:approve-letter',
    title: 'Approve a letter…',
    hint: 'Letters: asks you to confirm first',
    stage: 'letters',
    selector: '[data-testid="letter-approve"]',
    missing: 'Open a draft letter in Letters first.',
  },
  {
    id: 'act:check-inbox',
    title: 'Check inbox now',
    hint: 'Inbox',
    stage: 'inbox',
    selector: '[data-testid="inbox-check"]',
    missing: 'The Inbox is still loading. Try again in a moment.',
  },
  {
    id: 'act:save-search',
    title: 'Save this search',
    hint: 'Jobs: get notified about new matches',
    stage: 'jobs',
    selector: '[data-testid="jobs-save-search"]',
    missing: 'Jobs is still loading. Try again in a moment.',
  },
];

async function runStageAction(a: StageAction): Promise<void> {
  goTo(a.stage);
  const outcome = await press(a.selector);
  if (outcome === 'clicked') return;
  let why = a.missing;
  if (outcome === 'disabled') {
    const el = await waitFor(a.selector, 0);
    why = el?.getAttribute('title') || `${a.title.replace(/…$/, '')} is not available right now.`;
  }
  announce(why);
  toasts.show({ message: why, variant: 'info', key: 'palette' });
}

/** Open Jobs and search the way typing in its field and pressing Search does. */
export async function searchJobs(q: string): Promise<void> {
  goTo('jobs');
  const field = await typeInto('[data-testid="jobs-query"]', q);
  if (!field) return;
  const outcome = await press('[data-testid="jobs-search"]');
  if (outcome !== 'clicked') field.focus();
}

const STATUS_LABEL: Readonly<Record<string, string>> = { generated: 'Generated', applied: 'Applied', interview: 'Interview', offer: 'Offer', rejected: 'Rejected' };

export function staticItems(): PaletteItem[] {
  const goto: PaletteItem[] = STAGES.map((s) => ({ id: `go:${s.id}`, group: 'Go to', title: s.label, hint: s.summary, run: () => goTo(s.id) }));
  // Each board column: opens Pipeline with focus on that column's heading.
  const columns: PaletteItem[] = COLUMNS.map((c) => ({
    id: `go:pipeline-${c}`,
    group: 'Go to',
    title: `Pipeline: ${COLUMN_LABEL[c]}`,
    hint: 'A column of the board',
    run: async () => {
      goTo('pipeline');
      (await waitFor(`[data-testid="col-${c}"] h2, [data-testid="col-${c}"] summary`))?.focus();
    },
  }));
  const actions: PaletteItem[] = [
    { id: 'act:paste-jd', group: 'Actions', title: 'Paste a job description', hint: 'Resumes: tailor a resume', run: () => openCommand('paste-jd', true) },
    {
      id: 'act:search-jobs',
      group: 'Actions',
      title: 'Search jobs',
      hint: 'Jobs: focus the search field',
      run: async () => {
        goTo('jobs');
        (await waitFor('[data-testid="jobs-query"]'))?.focus();
      },
    },
    ...STAGE_ACTIONS.map((a): PaletteItem => ({ id: a.id, group: 'Actions', title: a.title, hint: a.hint, run: () => runStageAction(a) })),
    { id: 'act:activity', group: 'Actions', title: 'Open Activity', hint: 'Builds and their logs', run: () => void emit(HUD_EVENTS.activityOpen) },
    { id: 'act:tour', group: 'Actions', title: 'Start the guided tour', hint: 'A short walk through the HUD', run: () => void emit(HUD_EVENTS.tourStart) },
  ];
  const settings: PaletteItem[] = SETTINGS_TABS.map((t) => ({ id: `set:${t.id}`, group: 'Settings', title: t.label, hint: 'Settings', run: () => goTo('settings', t.id) }));
  return [...goto, ...columns, ...actions, ...tutorialItems(), ...settings];
}

/**
 * One "Tutorial: <title>" per tutorial (design D13), its status as the hint. Running one only
 * starts (or resumes) that tutorial; focus returns to the palette's trigger when it ends.
 */
export function tutorialItems(): PaletteItem[] {
  return TUTORIALS.map((t) => ({
    id: `tut:${t.id}`,
    group: 'Tutorials',
    title: `Tutorial: ${t.title}`,
    hint: statusLabel(t),
    run: () => tutorialRunner.start(t.id, { trigger: document.querySelector<HTMLElement>('[data-testid="palette-open"]') }),
  }));
}

export function resumeItems(apps: readonly Application[]): PaletteItem[] {
  return apps
    .filter((a) => a.status !== 'archived')
    .map((a) => ({
      id: `res:${a.id}`,
      group: 'Resumes',
      title: a.job,
      hint: `${STATUS_LABEL[a.status] ?? a.status} · ATS ${Math.round(a.report?.match_pct ?? 0)}`,
      run: async () => {
        goTo('resumes');
        await press(`.mcard[data-app-id="${CSS.escape(a.id)}"] [data-testid="open-btn"]`);
      },
    }));
}

export function jobItems(saved: readonly Listing[]): PaletteItem[] {
  return saved
    .filter((l) => l.title)
    .map((l) => ({
      id: `job:${l.id}`,
      group: 'Jobs',
      title: String(l.title),
      hint: l.company ? `${l.company} · saved` : 'Saved',
      run: async () => {
        goTo('jobs');
        const row = await waitFor(`[data-testid="jobs-shortlist"] .job-row[data-job-id="${CSS.escape(l.id)}"]`);
        if (!row) return;
        row.scrollIntoView({ block: 'center' });
        row.querySelector<HTMLElement>('a[href], button')?.focus();
      },
    }));
}

export function savedSearchItems(items: readonly SavedSearch[]): PaletteItem[] {
  return items
    .filter((s) => s.query?.q)
    .map((s) => ({
      id: `saved:${s.id}`,
      group: 'Saved searches',
      title: s.query.location ? `${s.query.q} · ${s.query.location}` : s.query.q,
      hint: 'Search now in Jobs',
      run: () => searchJobs(s.query.q),
    }));
}
