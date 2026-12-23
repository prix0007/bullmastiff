//! Auto-apply (add-auto-apply): open a supported ATS listing in a visible, dedicated Brave,
//! fill the form from true sources only, and submit only on the user's one named click.
//!
//! - [`detect`] and [`adapters`]: which ATS a listing is on (URL patterns, then page markers).
//! - [`cdp`], [`browser`] and [`driver`]: the in-house CDP client, the Brave launcher and the
//!   driver seam; [`fake`] is the scripted driver for tests.
//! - [`fields`] and [`defaults`]: classification, value sources, the honesty rules, the fact guard
//!   and the application defaults.
//! - [`navigate`]: finding the way from a listing to its form (which links and buttons may be
//!   pressed; Claude picks among them when it isn't obvious).
//! - [`state`] and [`session`]: the state machine and the one-at-a-time session runner.

pub mod adapters;
pub mod agent;
pub mod browser;
pub mod cdp;
pub mod defaults;
pub mod detect;
pub mod driver;
pub mod fake;
pub mod fields;
pub mod lease;
pub mod navigate;
pub mod session;
pub mod snapshot;
pub mod state;

use std::time::Duration;

/// The page scripts (D9), embedded at compile time. Each is one function expression taking one
/// JSON argument; they never make network requests.
pub mod js {
    pub const SCAN: &str = include_str!("js/scan.js");
    pub const FILL: &str = include_str!("js/fill.js");
    pub const PROBE: &str = include_str!("js/probe.js");
    /// The Next click between the pages of a multi-step form (apply-agent A6): never the final
    /// submit, which only [`SUBMIT`] clicks.
    pub const STEP: &str = include_str!("js/step.js");
    /// The navigator ([`super::navigate`]): what can be pressed, one allowed press, and a closed
    /// dropdown's options.
    pub const OBSERVE: &str = include_str!("js/observe.js");
    pub const ACT: &str = include_str!("js/act.js");
    pub const OPTIONS: &str = include_str!("js/options.js");
    /// The submit click (D19 step 5): `requestSubmit()` on the button's form, else `click()`.
    /// Only the session's Submit command handler runs it (a test checks).
    pub const SUBMIT: &str = r#"function (arg) {
  if (arg.expected_host && location.host !== arg.expected_host) return { ok: false };
  // apply-agent A1: the generic adapter's final submit is found by its text, inside the largest form.
  const shown = (el) => !!el && el.isConnected && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
  // Only inside the largest visible form root, the one scan.js and step.js read (review round 1).
  const count = (r) => r.querySelectorAll('input:not([type=hidden]), select, textarea').length;
  const root = arg.submit_text ? Array.from(document.querySelectorAll(arg.form_selector)).filter(shown).sort((a, b) => count(b) - count(a))[0] : null;
  const byText = root
    ? Array.from(root.querySelectorAll(arg.submit_selector)).find((b) => shown(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && new RegExp(arg.submit_text, 'i').test(((b.innerText || b.value || '') + '').replace(/\s+/g, ' ').trim()))
    : null;
  if (arg.submit_text && !byText) return { ok: false };
  const btn = byText || document.querySelector(arg.submit_selector);
  const form = (btn && btn.closest('form')) || root || document.querySelector(arg.form_selector);
  if (btn && form && typeof form.requestSubmit === 'function' && btn.form === form && btn.type === 'submit') {
    form.requestSubmit(btn);
    return { ok: true };
  }
  if (btn) {
    btn.click();
    return { ok: true };
  }
  return { ok: false };
}"#;
}

/// Step limits (D5). Tests shorten them through [`ApplyConfig`].
#[derive(Clone, Debug)]
pub struct Timeouts {
    pub launch: Duration,
    pub navigation: Duration,
    pub markers: Duration,
    pub field_fill: Duration,
    pub whole_fill: Duration,
    pub drafts: Duration,
    pub command: Duration,
    pub confirmation: Duration,
    pub idle: Duration,
    pub session: Duration,
    pub submit_gap: Duration,
    pub rescan_gap: Duration,
    /// How often the watcher probes the page.
    pub watch_every: Duration,
    /// How long the confirmation page stays open before Brave is closed.
    pub close_after_confirm: Duration,
    /// How long a finished session stays readable (#5, #6).
    pub keep_finished: Duration,
    /// How long a failed session's window stays open.
    pub failed_window: Duration,
}

impl Default for Timeouts {
    fn default() -> Self {
        Timeouts {
            launch: Duration::from_secs(20),
            navigation: Duration::from_secs(45),
            markers: Duration::from_secs(10),
            field_fill: Duration::from_secs(5),
            whole_fill: Duration::from_secs(90),
            drafts: Duration::from_secs(60),
            command: Duration::from_secs(15),
            confirmation: Duration::from_secs(60),
            idle: Duration::from_secs(30 * 60),
            session: Duration::from_secs(60 * 60),
            submit_gap: Duration::from_secs(10),
            rescan_gap: Duration::from_secs(3),
            watch_every: Duration::from_secs(1),
            close_after_confirm: Duration::from_secs(3),
            keep_finished: Duration::from_secs(10 * 60),
            failed_window: Duration::from_secs(30 * 60),
        }
    }
}

/// `n` lowercase hex digits that differ per call (ids, not secrets: no crate for randomness).
pub fn random_hex(n: usize) -> String {
    use std::hash::{BuildHasher, Hasher};
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let mut out = String::new();
    while out.len() < n {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u64(SEQ.fetch_add(1, Ordering::Relaxed));
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        out.push_str(&format!("{:016x}", h.finish()));
    }
    out.truncate(n);
    out
}

/// A new session and attempt id, `ap-<13 digit ms>-<6 hex>` (D26).
pub fn new_attempt_id() -> String {
    format!("ap-{:013}-{}", crate::tracker::now_ms(), random_hex(6))
}
