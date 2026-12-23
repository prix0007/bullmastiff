//! One inbox check after the Mac wakes from sleep (desktop-shell-macos D4, 6.3).
//!
//! [`observe`] listens for `NSWorkspaceDidWakeNotification` on the shared workspace's notification
//! center; [`WakeGate`] turns a burst of wake notices into one check.

use std::time::{Duration, Instant};

/// At most one check per `min_gap`.
#[derive(Debug)]
pub struct WakeGate {
    min_gap: Duration,
    last: Option<Instant>,
}

impl WakeGate {
    pub fn new(min_gap: Duration) -> WakeGate {
        WakeGate { min_gap, last: None }
    }

    /// A wake at `now`: true when it should run a check.
    pub fn on_wake(&mut self, now: Instant) -> bool {
        if self.last.is_some_and(|l| now.saturating_duration_since(l) < self.min_gap) {
            return false;
        }
        self.last = Some(now);
        true
    }
}

/// A registered wake observer; dropping it stops the callbacks.
pub struct Observer {
    #[cfg(target_os = "macos")]
    token: objc2::rc::Retained<objc2::runtime::ProtocolObject<dyn objc2_foundation::NSObjectProtocol>>,
}

// The token is only used to unregister, which NSNotificationCenter allows from any thread.
unsafe impl Send for Observer {}
unsafe impl Sync for Observer {}

#[cfg(target_os = "macos")]
fn center() -> objc2::rc::Retained<objc2_foundation::NSNotificationCenter> {
    objc2_app_kit::NSWorkspace::sharedWorkspace().notificationCenter()
}

#[cfg(target_os = "macos")]
fn listen(name: &objc2_foundation::NSNotificationName, then: impl Fn() + Send + Sync + 'static) -> Observer {
    let block = block2::RcBlock::new(move |_n: std::ptr::NonNull<objc2_foundation::NSNotification>| then());
    let token = unsafe { center().addObserverForName_object_queue_usingBlock(Some(name), None, None, &block) };
    Observer { token }
}

/// Run `on_wake` every time the Mac wakes (on the thread that posts the notice: AppKit's main thread).
#[cfg(target_os = "macos")]
pub fn observe(on_wake: impl Fn() + Send + Sync + 'static) -> Observer {
    listen(unsafe { objc2_app_kit::NSWorkspaceDidWakeNotification }, on_wake)
}

/// Run `on_off` when the user logs out, restarts or shuts down, before the app is told to quit.
#[cfg(target_os = "macos")]
pub fn observe_power_off(on_off: impl Fn() + Send + Sync + 'static) -> Observer {
    listen(unsafe { objc2_app_kit::NSWorkspaceWillPowerOffNotification }, on_off)
}

/// Post a power-off notice by hand (tests).
#[cfg(target_os = "macos")]
pub fn post_power_off_for_test() {
    unsafe { center().postNotificationName_object(objc2_app_kit::NSWorkspaceWillPowerOffNotification, None) };
}

#[cfg(target_os = "macos")]
impl Drop for Observer {
    fn drop(&mut self) {
        unsafe { center().removeObserver(objc2::runtime::ProtocolObject::as_ref(&*self.token)) };
    }
}

/// Post a wake notice by hand (tests: no real sleep needed).
#[cfg(target_os = "macos")]
pub fn post_wake_for_test() {
    unsafe { center().postNotificationName_object(objc2_app_kit::NSWorkspaceDidWakeNotification, None) };
}

#[cfg(not(target_os = "macos"))]
pub fn observe(_on_wake: impl Fn() + Send + Sync + 'static) -> Observer {
    Observer {}
}

#[cfg(not(target_os = "macos"))]
pub fn observe_power_off(_on_off: impl Fn() + Send + Sync + 'static) -> Observer {
    Observer {}
}
