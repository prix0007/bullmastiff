import { STAGES } from './stages/registry';

export interface Route {
  stage: string;
  rest: string[];
}

/** The stage `/` opens, as in the old UI: Resumes (p4 T2b; the sidebar order is unchanged). */
export const DEFAULT_STAGE = 'resumes';

/**
 * Hash routes, in the old UI's form so links and E2E specs work on both UIs:
 * `#resumes`, `#settings-connections` (stage-sub), and also `#/resumes/novalabs` or `#/jobs/run/42`.
 * Unknown stages fall back to Resumes (or the first stage if there is none). A `?…` after the route
 * is the stage's own state (the Missions filter) and is ignored here.
 */
export function parseRoute(hash: string): Route {
  // A stage's own query (`#resumes?stage=interview`, missions-filter D6) is not part of the route.
  const raw = decodeURIComponent(hash.replace(/^#\/?/, '').split('?')[0] ?? '');
  const parts = raw.includes('/') ? raw.split('/').filter(Boolean) : raw.split('-');
  const [head = '', ...rest] = parts;
  const known = STAGES.some((s) => s.id === head);
  if (known) return { stage: head, rest };
  const fallback = STAGES.some((s) => s.id === DEFAULT_STAGE) ? DEFAULT_STAGE : STAGES[0]?.id ?? '';
  return { stage: fallback, rest: [] };
}

export function stageHref(stage: string, sub?: string): string {
  return sub ? `#${stage}-${sub}` : `#${stage}`;
}
