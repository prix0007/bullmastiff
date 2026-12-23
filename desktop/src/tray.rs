//! The menu-bar items (design D4) and what each one does, behind [`ShellActions`] so the mapping
//! is testable without a running app.

/// What the tray can ask the shell to do.
pub trait ShellActions {
    /// Show and focus the window (and the Dock icon).
    fn open_window(&self);
    /// One inbox check now, in-process (`outreach::check_inbox`), when Gmail is connected.
    fn check_inbox(&self);
    /// The graceful quit (asks first during an application).
    fn quit(&self);
    /// Pause the background checks, or resume them.
    fn toggle_pause(&self);
    /// The HUD in the system browser (the tokenised session URL).
    fn open_in_browser(&self);
    /// Show the data folder in Finder.
    fn reveal_data(&self);
    /// Check for an update now, and say so when there is none.
    fn check_updates(&self);
}

/// (menu id, label), in menu order.
pub const ITEMS: [(&str, &str); 7] = [
    ("open", "Open Bullmastiff"),
    ("check-inbox", "Check Gmail now"),
    ("pause", "Pause background checks"),
    ("open-browser", "Open in browser"),
    ("reveal-data", "Reveal data folder"),
    ("check-updates", "Check for updates…"),
    ("quit", "Quit Bullmastiff"),
];

/// The tray's tooltip.
pub const TOOLTIP: &str = "Bullmastiff";

/// The pause item's label while the checks are paused or running.
pub fn pause_label(paused: bool) -> &'static str {
    if paused {
        "Resume background checks"
    } else {
        "Pause background checks"
    }
}

/// Run the action for a menu id. False for an unknown id.
pub fn dispatch(id: &str, actions: &dyn ShellActions) -> bool {
    match id {
        "open" => actions.open_window(),
        "check-inbox" => actions.check_inbox(),
        "pause" => actions.toggle_pause(),
        "open-browser" => actions.open_in_browser(),
        "reveal-data" => actions.reveal_data(),
        "check-updates" => actions.check_updates(),
        "quit" => actions.quit(),
        _ => return false,
    }
    true
}
