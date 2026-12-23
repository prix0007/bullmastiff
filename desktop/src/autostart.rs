//! Open at login (desktop-shell-macos D4): off by default, a LaunchAgent through
//! `tauri-plugin-autostart`. A login launch passes [`HIDDEN_ARG`] and starts in the menu bar.

/// The argument the LaunchAgent passes.
pub const HIDDEN_ARG: &str = "--hidden";
/// The Settings switch's label (the HUD shows the same words).
pub const SWITCH_LABEL: &str = "Open at login (in the menu bar)";

/// The app was started by the login item: stay hidden in the menu bar.
pub fn launched_hidden<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter().any(|a| a.as_ref() == HIDDEN_ARG)
}
