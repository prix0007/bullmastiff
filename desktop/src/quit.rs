//! The quit confirm (design D5 step 1, 9.1): asked only while an application is being filled,
//! because quitting closes the auto-apply browser.

pub const CONFIRM_TITLE: &str = "Quit Bullmastiff?";
pub const CONFIRM_MESSAGE: &str = "An application is being filled. Quit anyway?";
pub const CONFIRM_OK: &str = "Quit anyway";
pub const CONFIRM_CANCEL: &str = "Keep filling";

pub fn needs_confirm(apply_active: bool) -> bool {
    apply_active
}
