//! Switches for the shipped app (desktop-security-hardening 8.2).
//!
//! A shipped app ignores the test-only `RESUME_ALLOW_PRIVATE_FETCH` hook, so no environment variable
//! can point the fetchers at loopback or private hosts, and the `RESUME_SESSION_TOKEN` hook
//! (`app::launcher_token`), so the desktop app mints a fresh session token at every launch. The test
//! switches ([`test_switch`]: fake mail, assistant and keychain, the mission seed) are off there too.
//! `cargo build --release` of the CLI (the E2E suite's server) keeps the hooks, since the suite
//! reaches its loopback fixture server through them.
//!
//! The desktop app is shipped twice over: its `run()` calls [`mark_shipped`] before anything else,
//! and its bundle (`cargo tauri build`) compiles the `shipped` feature in. The desktop crate does not
//! turn the feature on through its dependency line: `cargo test --workspace` would unify it into this
//! crate's own tests, which need the hooks.

use std::sync::atomic::{AtomicBool, Ordering};

/// True in a build with `--features shipped` (the desktop bundle).
pub const SHIPPED: bool = cfg!(feature = "shipped");

static MARKED: AtomicBool = AtomicBool::new(false);

/// Mark this process as the shipped app, for good: every test hook is off from here on.
pub fn mark_shipped() {
    MARKED.store(true, Ordering::SeqCst);
}

/// Shipped: built with `--features shipped`, or marked by [`mark_shipped`].
pub fn shipped() -> bool {
    SHIPPED || MARKED.load(Ordering::SeqCst)
}

/// A test-only switch in the environment (`RESUME_FAKE_MAIL=1`): never on in the shipped app.
pub fn test_switch(name: &str) -> bool {
    !shipped() && std::env::var(name).is_ok_and(|v| v == "1")
}

/// The test hook's verdict for a value of `RESUME_ALLOW_PRIVATE_FETCH`: only "1", never when shipped.
pub fn private_fetch_allowed(value: Option<&str>, shipped: bool) -> bool {
    !shipped && value == Some("1")
}

/// `RESUME_ALLOW_PRIVATE_FETCH=1` in this process, unless it is the shipped app.
pub fn private_fetch_from_env() -> bool {
    private_fetch_allowed(std::env::var("RESUME_ALLOW_PRIVATE_FETCH").ok().as_deref(), shipped())
}
