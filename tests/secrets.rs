//! KeyringSecrets (desktop-core-portable D4, tasks 5.1): one keyring-backed store for the Gmail
//! app password and the aggregator keys, on `keyring::mock` here (never a real keychain item).
//!
//! The service and account names are pinned: items saved by earlier builds must still be found.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use resume::core::secrets::{self, KeyringSecrets, SecretError, AGGREGATORS_SERVICE, DENIED_COPY, GMAIL_SERVICE};
use resume::engine::Paths;
use resume::jobs::aggregators::{Aggregators, Provider};
use resume::mail::{FakeMailer, SecretStore};
use resume::server::{router, AppConfig, AppState, OutreachConfig};
use resume::store::Store;
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tower::ServiceExt;

fn denied() -> keyring::Error {
    keyring::Error::NoStorageAccess(Box::new(std::io::Error::other("user denied access")))
}

// ------------------------------------------------------------------ names (pinned)

#[test]
fn service_names_are_unchanged() {
    // Earlier builds saved items under exactly these services; a rename loses every saved secret.
    assert_eq!(GMAIL_SERVICE, "resume-hud-gmail");
    assert_eq!(AGGREGATORS_SERVICE, "resume-hud-aggregators");
    assert_eq!(resume::mail::KEYCHAIN_SERVICE, "resume-hud-gmail");
    assert_eq!(resume::jobs::aggregators::KEYCHAIN_SERVICE, "resume-hud-aggregators");
}

#[test]
fn the_app_stores_use_the_unchanged_services() {
    // What src/app.rs builds. Constructing a store touches no keychain (entries are made per call).
    let gmail = secrets::gmail_store(false);
    assert_eq!(gmail.service(), "resume-hud-gmail");
    assert!(!gmail.is_mock(), "the app reads the real keyring");
    let agg = secrets::aggregator_store(false);
    assert_eq!(agg.service(), "resume-hud-aggregators");
    assert!(!agg.is_mock());
    // RESUME_FAKE_KEYCHAIN=1 / RESUME_FAKE_MAIL=1: the keyring mock, same names.
    let fake = secrets::aggregator_store(true);
    assert!(fake.is_mock());
    assert_eq!(fake.service(), "resume-hud-aggregators");
    let fake = secrets::gmail_store(true);
    assert!(fake.is_mock());
    assert_eq!(fake.service(), "resume-hud-gmail");
}

#[test]
fn aggregator_accounts_are_unchanged() {
    let store = Arc::new(KeyringSecrets::mock(AGGREGATORS_SERVICE));
    let agg = Aggregators::new(store.clone(), Duration::ZERO);
    let db = Store::open_in_memory().unwrap();
    let mut adzuna = Map::new();
    adzuna.insert("app_id".into(), json!("sampleid"));
    adzuna.insert("app_key".into(), json!("samplekey"));
    agg.save_key(&db, Provider::Adzuna, &adzuna).unwrap();
    let mut jooble = Map::new();
    jooble.insert("api_key".into(), json!("samplejooble"));
    agg.save_key(&db, Provider::Jooble, &jooble).unwrap();
    // `<provider>.<field>`, as every earlier build wrote them.
    assert_eq!(store.get("adzuna.app_id").unwrap().as_deref(), Some("sampleid"));
    assert_eq!(store.get("adzuna.app_key").unwrap().as_deref(), Some("samplekey"));
    assert_eq!(store.get("jooble.api_key").unwrap().as_deref(), Some("samplejooble"));
    assert!(agg.configured(Provider::Adzuna) && agg.configured(Provider::Jooble));
    agg.remove_key(&db, Provider::Jooble, 1).unwrap();
    assert_eq!(store.get("jooble.api_key").unwrap(), None);
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn outreach_app(secrets: Arc<KeyringSecrets>) -> (tempfile::TempDir, axum::Router) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&root.join("data")).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mut paths = Paths::new(&fixtures().join("profile.toml"), &fixtures().join("lexicon.txt"));
    paths.out = root.join("output");
    state.enable_outreach(OutreachConfig { paths, mailer: Arc::new(FakeMailer::default()), secrets, polisher: None, poll_every: None }).unwrap();
    (dir, router(state))
}

async fn put_account(app: &axum::Router) -> (StatusCode, String) {
    let body = json!({"email": "jordan.sample@example.com", "from_name": "Jordan Sample", "app_password": "abcd efgh ijkl mnop"});
    let r = Request::builder()
        .method(Method::PUT)
        .uri("/api/mail/account")
        .header(header::HOST, "127.0.0.1:9300")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    (s, String::from_utf8_lossy(&res.into_body().collect().await.unwrap().to_bytes()).to_string())
}

#[tokio::test]
async fn gmail_account_is_the_email_address() {
    let store = Arc::new(KeyringSecrets::mock(GMAIL_SERVICE));
    let (_dir, app) = outreach_app(store.clone());
    let (s, text) = put_account(&app).await;
    assert_eq!(s, StatusCode::OK, "{text}");
    // Service `resume-hud-gmail`, account = the Gmail address, as earlier builds saved it.
    assert_eq!(store.get("jordan.sample@example.com").unwrap().as_deref(), Some("abcdefghijklmnop"));
}

// ------------------------------------------------------------------ round trips (mock)

#[test]
fn set_get_delete_round_trip_for_both_services() {
    for service in [GMAIL_SERVICE, AGGREGATORS_SERVICE] {
        let s = KeyringSecrets::mock(service);
        assert_eq!(s.get("jordan.sample@example.com").unwrap(), None, "{service}: nothing saved yet");
        s.set("jordan.sample@example.com", "first").unwrap();
        assert_eq!(s.get("jordan.sample@example.com").unwrap().as_deref(), Some("first"));
        s.set("jordan.sample@example.com", "second").unwrap();
        assert_eq!(s.get("jordan.sample@example.com").unwrap().as_deref(), Some("second"), "{service}: a save replaces");
        s.delete("jordan.sample@example.com").unwrap();
        assert_eq!(s.get("jordan.sample@example.com").unwrap(), None);
        s.delete("jordan.sample@example.com").expect("deleting a missing item is not an error");
    }
}

#[test]
fn accounts_are_independent() {
    let s = KeyringSecrets::mock(AGGREGATORS_SERVICE);
    s.set("adzuna.app_id", "a").unwrap();
    s.set("adzuna.app_key", "b").unwrap();
    assert_eq!(s.get("adzuna.app_id").unwrap().as_deref(), Some("a"));
    assert_eq!(s.get("adzuna.app_key").unwrap().as_deref(), Some("b"));
}

// ------------------------------------------------------------------ errors

#[test]
fn keyring_errors_map_to_plain_kinds() {
    assert_eq!(secrets::map_error(denied()), SecretError::Denied);
    assert_eq!(secrets::map_error(keyring::Error::NoEntry), SecretError::NotFound);
    assert!(matches!(secrets::map_error(keyring::Error::PlatformFailure(Box::new(std::io::Error::other("x")))), SecretError::Unavailable(_)));
    assert_eq!(DENIED_COPY, "Bullmastiff couldn't use the system keychain. Allow access and try again.");
    assert_eq!(SecretError::Denied.to_string(), DENIED_COPY);
    assert!(SecretError::Unavailable("x".into()).to_string().contains("system keychain"));
}

#[test]
fn a_denied_keyring_gives_the_plain_copy() {
    let s = KeyringSecrets::mock(GMAIL_SERVICE);
    s.mock_fail("jordan.sample@example.com", denied());
    let err = s.set("jordan.sample@example.com", "x").unwrap_err();
    assert_eq!(err.to_string(), DENIED_COPY);
    assert_eq!(err.downcast_ref::<SecretError>(), Some(&SecretError::Denied));
}

#[test]
fn a_denied_aggregator_save_shows_only_the_plain_copy() {
    let store = Arc::new(KeyringSecrets::mock(AGGREGATORS_SERVICE));
    store.mock_fail("jooble.api_key", denied());
    let agg = Aggregators::new(store, Duration::ZERO);
    let db = Store::open_in_memory().unwrap();
    let mut jooble = Map::new();
    jooble.insert("api_key".into(), json!("samplejooble"));
    let (field, msg) = agg.save_key(&db, Provider::Jooble, &jooble).unwrap_err();
    assert_eq!(field, "key");
    assert_eq!(msg, DENIED_COPY);
}

#[tokio::test]
async fn a_denied_gmail_save_shows_the_plain_copy() {
    let store = Arc::new(KeyringSecrets::mock(GMAIL_SERVICE));
    store.mock_fail("jordan.sample@example.com", denied());
    let (_dir, app) = outreach_app(store);
    let (s, text) = put_account(&app).await;
    assert!(!s.is_success(), "{text}");
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    assert!(text.contains(DENIED_COPY), "{v} / {text}");
    assert!(!text.contains("abcd"), "never echo the password");
}

// ------------------------------------------------------------------ the old macOS-only code is gone

#[test]
fn security_framework_is_removed() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let manifest = std::fs::read_to_string(root.join("Cargo.toml")).unwrap();
    assert!(!manifest.contains("security-framework"), "Cargo.toml still depends on security-framework");
    let mut hits = vec![];
    let mut stack = vec![root.join("src")];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().is_some_and(|x| x == "rs") && std::fs::read_to_string(&p).unwrap().contains("security_framework") {
                hits.push(p);
            }
        }
    }
    assert!(hits.is_empty(), "security_framework used in {hits:?}");
}

#[test]
fn ui_copy_says_your_system_keychain() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut hits = vec![];
    let mut stack = vec![root.join("frontend/src")];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().is_some_and(|x| x == "ts") {
                let text = std::fs::read_to_string(&p).unwrap();
                for (i, line) in text.lines().enumerate() {
                    if line.contains("Keychain") {
                        hits.push(format!("{}:{}", p.display(), i + 1));
                    }
                }
            }
        }
    }
    assert!(hits.is_empty(), "macOS-only \"Keychain\" wording left: {hits:?}");
    let agg = std::fs::read_to_string(root.join("src/jobs/aggregators.rs")).unwrap();
    assert!(!agg.contains("macOS Keychain") && !agg.contains("in the Keychain"), "aggregators.rs copy still names the macOS Keychain");
    let conn = std::fs::read_to_string(root.join("frontend/src/stages/settings/tab-connections.ts")).unwrap();
    assert!(conn.contains("your system keychain"));
}
