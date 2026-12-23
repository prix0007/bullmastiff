//! The app's own notifications (desktop-shell-macos D2, D4): the first hide to the menu bar and a
//! finished download. Reply notifications come from the server (`resume::scheduler::notify`).

use std::path::Path;

pub const FIRST_HIDE_TITLE: &str = "Still running";
pub const FIRST_HIDE_BODY: &str = "Bullmastiff is still checking Gmail in the menu bar.";
/// Marks, in the data folder, that the first-hide notification was shown.
const FIRST_HIDE_MARK: &str = ".first-hide-shown";

/// True the first time the window is hidden for this data folder (and records it).
pub fn take_first_hide(data_dir: &Path) -> bool {
    let mark = data_dir.join(FIRST_HIDE_MARK);
    if mark.exists() {
        return false;
    }
    let _ = std::fs::create_dir_all(data_dir);
    let _ = std::fs::write(&mark, b"");
    true
}

/// "Saved <file>" for a finished download.
pub fn saved_body(path: &Path) -> String {
    format!("Saved {}", path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
}
