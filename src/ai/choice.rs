//! Which AI provider runs (desktop-ai-provider D1): the three choices and the order a start picks
//! one in. Pure, so the order is tested without a keyring or a CLI.

/// The provider the user chose. Persisted in the store setting `chat_provider`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ProviderKind {
    /// The user's own Anthropic API key (keychain, or ANTHROPIC_API_KEY).
    Api,
    /// The user's own Claude Code install (their Claude plan).
    ClaudeCode,
    /// No AI: nothing is sent anywhere.
    Off,
}

impl ProviderKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ProviderKind::Api => "api",
            ProviderKind::ClaudeCode => "claude-code",
            ProviderKind::Off => "off",
        }
    }

    pub fn parse(s: &str) -> Option<ProviderKind> {
        match s {
            "api" => Some(ProviderKind::Api),
            "claude-code" => Some(ProviderKind::ClaudeCode),
            "off" => Some(ProviderKind::Off),
            _ => None,
        }
    }
}

/// What a start knows when it picks the provider.
#[derive(Clone, Copy, Debug)]
pub struct Inputs<'a> {
    /// The `chat_provider` setting, as stored (an older build wrote only "claude-code").
    pub persisted: Option<&'a str>,
    /// ANTHROPIC_API_KEY is set (a developer override).
    pub env_key: bool,
    /// A key is saved in the keychain.
    pub stored_key: bool,
    /// A stand-in API provider that needs no key (RESUME_FAKE_ASSISTANT, tests).
    pub keyless_api: bool,
    /// The Claude Code CLI is found. Only looked at for a persisted `claude-code`.
    pub cli: bool,
}

/// The start-up choice. The order keeps every existing install on the provider it used before
/// (design D1, "Startup order"):
/// 1. a persisted choice that can run: `off`; `claude-code` with the CLI found; `api` with a key;
/// 2. ANTHROPIC_API_KEY → `api` (source env);
/// 3. a key in the keychain → `api`;
/// 4. the keyless stand-in (tests) → `api`;
/// 5. `off`.
///
/// A signed-in CLI is never chosen without a persisted `claude-code`.
pub fn startup(i: &Inputs) -> ProviderKind {
    let has_key = i.env_key || i.stored_key || i.keyless_api;
    match i.persisted.and_then(ProviderKind::parse) {
        Some(ProviderKind::Off) => return ProviderKind::Off,
        Some(ProviderKind::ClaudeCode) if i.cli => return ProviderKind::ClaudeCode,
        _ => {}
    }
    if has_key {
        ProviderKind::Api
    } else {
        ProviderKind::Off
    }
}
