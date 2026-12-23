//! The AI messages users read (desktop-ai-provider D7). One place, so no message tells a user to set
//! an environment variable, run a terminal command or install with a package manager
//! (`tests/ai_copy.rs` greps for those). Each points at Settings → Connections instead.

use serde_json::{json, Value};

/// AI is needed and off.
pub const AI_OFF: &str = "AI is off. Turn it on in Settings → Connections.";
/// Where [`AI_OFF`] sends the user (the HUD's `#settings-connections`).
pub const AI_OFF_FIX: &str = "settings/connections";
/// The code that goes with [`AI_OFF`].
pub const AI_OFF_CODE: &str = "ai_off";
/// A key that worked before was refused (401 or no credit) during use.
pub const AI_KEY_INVALID: &str = "AI key stopped working. Fix it in Settings → Connections.";
/// The Claude Code provider was chosen but its CLI is signed out.
pub const AI_CLI_SIGNED_OUT: &str = "Claude Code is signed out. Open Claude Code, sign in, then press Check again.";
/// The Claude Code provider was chosen but no CLI was found.
pub const AI_CLI_MISSING: &str = "Claude Code wasn't found on this computer. Use an API key instead in Settings → Connections.";
/// The doctor's AI line when no provider is set up.
pub const DOCTOR_AI_OFF: &str = "Turn AI on in Settings → Connections to use the assistant and polish.";

/// Developer surface only (the `resume` CLI and `resume mcp`, which read the key from their own
/// environment): the note when polish is asked for without a key. Never shown in the HUD.
pub const CLI_POLISH_NO_KEY: &str = "Polish is unavailable: no Claude API key is set. Set ANTHROPIC_API_KEY in the environment that runs this command (for `resume mcp`, in its MCP server registration), then try again. The deterministic draft is kept.";

/// The JSON body for a refusal because AI is off: `{error, code, fix}`.
pub fn ai_off_body() -> Value {
    json!({ "error": AI_OFF, "code": AI_OFF_CODE, "fix": AI_OFF_FIX })
}
