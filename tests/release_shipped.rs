//! desktop-security-hardening 8.2, at run time: the desktop app marks its process shipped before it
//! reads any environment hook, so the test-only switches are off there whatever the cargo features.
//! (`cargo test --workspace` unifies the desktop crate's features into this crate's tests, so the
//! desktop no longer turns on `shipped` through its dependency line; see desktop/tests/shell.rs.)
//! One test: marking the process is global and cannot be undone. Fictional data only.

use resume::apply::detect::{detect, DetectEnv};
use resume::core::release;

#[test]
fn a_process_marked_shipped_ignores_every_test_hook() {
    let url = "http://127.0.0.1:7981/ats/lever/demo-robotics/0001";
    let both = |k: &str| match k {
        "RESUME_APPLY_FIXTURE_ORIGIN" => Some("http://127.0.0.1:7981".to_string()),
        "RESUME_ALLOW_PRIVATE_FETCH" => Some("1".to_string()),
        _ => None,
    };
    std::env::set_var("RESUME_ALLOW_PRIVATE_FETCH", "1");
    let switches = ["RESUME_FAKE_MAIL", "RESUME_FAKE_ASSISTANT", "RESUME_FAKE_KEYCHAIN", "RESUME_TEST_SEED"];
    for k in switches {
        std::env::set_var(k, "1");
    }
    if !release::SHIPPED {
        assert!(switches.iter().all(|k| release::test_switch(k)), "development and E2E builds honour the switches");
        assert!(!release::shipped(), "a development build starts unmarked");
        assert!(release::private_fetch_from_env(), "development and E2E builds honour the hook");
        assert!(detect(url, &DetectEnv::from_vars(both)).is_some());
    }

    release::mark_shipped();

    assert!(release::shipped());
    assert!(!switches.iter().any(|k| release::test_switch(k)), "no fake mail, assistant, keychain or seed route");
    let f = resume::app::Fakes::from_env();
    assert!(!f.mail && !f.assistant && !f.keychain);
    assert!(!release::private_fetch_from_env(), "a shipped process ignores RESUME_ALLOW_PRIVATE_FETCH");
    assert!(detect(url, &DetectEnv::from_vars(both)).is_none(), "and the fixture ATS origin");
    std::env::set_var(resume::app::SESSION_TOKEN_ENV, "5e55".repeat(16));
    assert_eq!(resume::app::launcher_token_from_env(release::shipped()).unwrap(), None, "it mints its own session token");
    assert!(std::env::var_os(resume::app::SESSION_TOKEN_ENV).is_none());
}
