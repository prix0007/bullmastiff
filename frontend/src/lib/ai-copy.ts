/**
 * The AI copy the HUD shows (desktop-ai-provider D7). Short, plain and actionable: no message tells
 * the user to set an environment variable, run a terminal command or install with a package
 * manager (`tests/ai_copy.rs` greps `frontend/src` for those). The one exception is the
 * "For developers" tip below, the only allowlisted place.
 */

/** AI is needed and off (the server's `ai::copy::AI_OFF`). */
export const AI_OFF = 'AI is off. Turn it on in Settings → Connections.';
/** The needs-AI description of a gated action (hud spec "AI-gated actions share one pattern"). */
export const NEEDS_AI = 'Needs AI';
export const TURN_ON_IN_SETTINGS = 'Turn on in Settings';
/** Settings → Connections, where AI is turned on. */
export const AI_SETTINGS_HREF = '#settings-connections';

/** The one tip that may name developer details (allowlisted in tests/ai_copy.rs). */
export const FOR_DEVELOPERS_TIP =
  'For developers: an ANTHROPIC_API_KEY in the environment that starts the server (resume serve) overrides the key saved here while it is set. A saved Claude Code or Off choice still wins.';
