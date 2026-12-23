import { ASSISTANT_SHORTCUT_LABEL } from '../lib/keys';

/**
 * The guided tour (ported from the old UI). Each step shows a stage and spotlights a target.
 * Targets are selectors searched through open shadow roots; the first visible match wins. Stage
 * ports mark their parts with `data-tour="<name>"` (T2b: command, missions, score, preview; the
 * shell's Assistant button is `assistant`);
 * when a target is missing the card is centred with no spotlight, so the tour never breaks.
 */
export type ShowKind = 'paste-jd' | 'open-chat' | 'connections';

export interface TourStep {
  title: string;
  body: string;
  /** The stage shown for this step. */
  stage: string;
  /** Selectors for the spotlight (their union). None: a centred card. */
  target?: readonly string[];
  /** The card is also placed clear of these (e.g. the rest of the panel the target sits in). */
  clear?: readonly string[];
  show?: { label: string; kind: ShowKind };
  /** Said on the card when the first target is not on the page (the rest are fallbacks). */
  missing?: string;
  final?: boolean;
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    title: 'Welcome to Bullmastiff',
    body: 'A one-minute tour of how this works: find roles, build honest tailored resumes, reach out, and track replies. Leave any time with Esc.',
    stage: 'resumes',
  },
  {
    title: 'Find roles',
    target: ['[data-testid="nav-jobs"]'],
    stage: 'jobs',
    body: 'Jobs searches public job boards and the companies on your watchlist, then ranks every listing by how much of what it asks for is already in your profile.',
  },
  {
    title: 'Paste a job, get a resume',
    target: ['[data-testid="url-input"]', '[data-testid="nav-resumes"]'],
    // The card goes below the whole command panel, not over Paste JD / Describe resume (round 5, T10).
    clear: ['[data-tour="command"]'],
    stage: 'resumes',
    body: 'Paste a job link (Greenhouse, Lever, Ashby or almost any careers page), paste the job description, or describe the resume you want. You get a tailored PDF built only from what is true in your profile.',
    show: { label: 'Show me', kind: 'paste-jd' },
  },
  {
    title: 'Watch it build',
    target: ['[data-tour="missions"]', '[data-testid="activity-toggle"]'],
    stage: 'resumes',
    body: 'Each build appears in Missions with live progress, and the Activity button in the title bar shows every build and its log. Several can run at once.',
  },
  {
    title: 'An honest ATS score',
    target: ['[data-tour="score"]'],
    stage: 'resumes',
    body: 'See how well the resume matches the job, checked against the PDF itself. Gaps are skills the job wants that your profile does not have: the tool never invents them.',
  },
  {
    title: 'Read it, edit it',
    target: ['[data-tour="preview"]'],
    stage: 'resumes',
    body: 'The full resume shows here. Use Full screen to read it, Edit text to change any line (for this resume or everywhere), and Download when it is ready.',
  },
  {
    title: 'Your assistant',
    // remove-ask-claude-entry-points: the one way to ask Claude, in the title bar on every page.
    target: ['[data-tour="assistant"]'],
    stage: 'resumes',
    body: `Talk to Claude here, on any page, or press ${ASSISTANT_SHORTCUT_LABEL}. It works on the page and the item you picked. Changes come as cards you accept or undo; anything untrue is blocked.`,
  },
  {
    title: 'Reach out and follow up',
    target: ['[data-testid="nav-outreach"]', '[data-testid="nav-inbox"]', '[data-testid="nav-letters"]'],
    stage: 'resumes',
    body: 'Outreach drafts emails from your real achievements and sends them through your Gmail only when you confirm. Inbox spots replies and their mood. Letters drafts recommendations for your recommenders to approve.',
  },
  {
    title: 'Make it yours',
    target: ['[data-testid="nav-settings"]'],
    stage: 'resumes',
    body: 'Settings holds your account, your profile (the source of every resume), Claude and Gmail connections, job sources, preferences, saved searches and what the ranking learned.',
    show: { label: 'Open connections', kind: 'connections' },
  },
  {
    title: "You're ready",
    body: 'Start with one job you actually want. Paste its link or description and the first tailored resume will be ready in under a minute.',
    stage: 'resumes',
    final: true,
  },
];

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const GAP = 16;
const EDGE = 16;

/** Whether the card takes the screen's width (a phone): it then docks at the bottom (round 14, c1-5). */
export function isNarrow(card: { w: number }, vp: { w: number }): boolean {
  return card.w + 2 * EDGE >= vp.w - GAP;
}

/**
 * Round 14 (c1-5): at phone width the card is docked at the bottom and the ring keeps to the band
 * above it, so they never overlap (the target is scrolled to the top first). Null when the target
 * starts below that band.
 */
export function dockBottom(spot: Rect, card: { w: number; h: number }, vp: { w: number; h: number }): { pos: { x: number; y: number }; spot: Rect } | null {
  const y = Math.max(EDGE, vp.h - card.h - EDGE);
  const bottom = Math.min(spot.bottom, y - GAP / 2);
  if (bottom - spot.top < GAP) return null;
  return { pos: { x: Math.max(EDGE, Math.round((vp.w - card.w) / 2)), y }, spot: { ...spot, bottom } };
}

/** Where the card goes for a spotlit target: right of narrow targets, else below, above, left, inside. */
export function placeCard(r: Rect, card: { w: number; h: number }, vp: { w: number; h: number }): { x: number; y: number } {
  const clampX = (x: number) => Math.max(EDGE, Math.min(x, vp.w - card.w - EDGE));
  const clampY = (y: number) => Math.max(EDGE, Math.min(y, vp.h - card.h - EDGE));
  if (r.right + GAP + card.w < vp.w && r.right - r.left < vp.w * 0.3) return { x: r.right + GAP, y: clampY(r.top) };
  if (r.bottom + GAP + card.h < vp.h) return { x: clampX(r.left), y: r.bottom + GAP };
  if (r.top - GAP - card.h > 0) return { x: clampX(r.left), y: r.top - GAP - card.h };
  if (r.left - GAP - card.w > 0) return { x: r.left - GAP - card.w, y: clampY(r.top + 24) };
  return { x: clampX(r.left + 24), y: clampY(r.top + 24) };
}
