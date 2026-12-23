import type { AiProvider } from '../lib/ai-api';

/**
 * The wizard's per-step drafts (desktop-first-run D1): kept by `hud-onboarding` across Back and
 * Next, so they live outside the step components. The components load as their own chunk when the
 * wizard opens (onboarding-steps.ts); these small types and factories stay in the main bundle.
 */

/** Choose your AI. The key is never stored in the session. */
export interface AiDraft {
  choice: AiProvider | null;
  key: string;
  show: boolean;
}

export const emptyAiDraft = (): AiDraft => ({ choice: null, key: '', show: false });

/** Gmail (never in the session: the app password is a secret). */
export interface GmailDraft {
  email: string;
  from_name: string;
  password: string;
  /** The address was filled from About you (so a later About you change can refill it). */
  prefilled: boolean;
}

export const emptyGmailDraft = (): GmailDraft => ({ email: '', from_name: '', password: '', prefilled: false });

/** Auto-apply browser: the chosen browser's program path. */
export interface BrowserDraft {
  selected: string | null;
}

export const emptyBrowserDraft = (): BrowserDraft => ({ selected: null });

/** Where the Ready step sends the user. */
export type ReadyNext = 'jobs' | 'profile' | 'tour';
