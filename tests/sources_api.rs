//! Profile sources and resume import API (add-onboarding-sources D7-D9, D12, D17, D24), on temp
//! workspaces seeded from tests/fixtures (never `data/`).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::Paths;
use resume::profile::Profile;
use resume::profile_edit::ProfileDoc;
use resume::server::{router, AccountConfig, AppConfig, AppState, EditorConfig, PrivacyConfig, SourcesConfig};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tower::ServiceExt;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn fixtures() -> PathBuf {
    root().join("tests/fixtures")
}

fn src_fixture(name: &str) -> PathBuf {
    fixtures().join("sources").join(name)
}

struct Ws {
    dir: tempfile::TempDir,
    app: Router,
}

/// Options for a test workspace.
#[derive(Default)]
struct Opts {
    /// Leave the sources API off.
    no_sources: bool,
    /// pdftotext is looked up in this PATH (None: the real one).
    search_path: Option<std::ffi::OsString>,
}

impl Ws {
    fn data(&self) -> &Path {
        self.dir.path()
    }
    fn profile(&self) -> PathBuf {
        self.data().join("profile.toml")
    }
    fn backups(&self) -> PathBuf {
        self.data().join("profile.backups")
    }
    fn backup_count(&self) -> usize {
        std::fs::read_dir(self.backups()).map(|rd| rd.filter(|e| e.as_ref().unwrap().path().extension().is_some_and(|x| x == "toml")).count()).unwrap_or(0)
    }
}

/// A workspace with the editor, the account gate and privacy on; `profile` is copied in as
/// profile.toml.
fn workspace_with(profile: &Path) -> Ws {
    workspace_opts(profile, Opts::default())
}

fn workspace_opts(profile: &Path, opts: Opts) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().to_path_buf();
    std::fs::copy(profile, data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = data.join("output");
    paths.jobs = data.join("jobs");
    let state = AppState::new(AppConfig::with_engine(paths.clone(), resume::store::import::open_data_dir(&data).unwrap().store)).unwrap();
    state.enable_editor(EditorConfig { paths, backups: data.join("profile.backups"), assistant: None, claude_bin: None }).unwrap();
    state.enable_account(AccountConfig { profile: data.join("profile.toml") }).unwrap();
    state.enable_privacy(PrivacyConfig { data_dir: data.clone(), profile: data.join("profile.toml") }).unwrap();
    if !opts.no_sources {
        state
            .enable_sources(SourcesConfig {
                data_dir: data.clone(),
                profile: data.join("profile.toml"),
                backups: data.join("profile.backups"),
                lexicon: data.join("lexicon.txt"),
                search_path: opts.search_path,
            })
            .unwrap();
    }
    Ws { app: router(state), dir }
}

fn req(method: Method, uri: &str, body: Option<Value>) -> Request<Body> {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    b.body(body).unwrap()
}

async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

// ------------------------------------------------------------------ 1.3 location and the checked write

#[test]
fn existing_profiles_load_without_a_location() {
    let p = Profile::load(&fixtures().join("profile.toml")).unwrap();
    assert_eq!(p.basics.location, None);
    let blank = Profile::load(&src_fixture("blank-profile.toml")).unwrap();
    assert_eq!(blank.basics.location, None);
    assert!(blank.experience.is_empty() && blank.skills.is_empty() && blank.education.is_empty());
    let raw = std::fs::read_to_string(src_fixture("blank-profile.toml")).unwrap().replace("phone = \"\"", "phone = \"\"\nlocation = \"Springfield, Illinois\"");
    assert_eq!(Profile::parse(&raw).unwrap().basics.location.as_deref(), Some("Springfield, Illinois"));
}

#[test]
fn write_checked_backs_up_once_and_writes_atomically() {
    let ws = workspace_with(&src_fixture("blank-profile.toml"));
    let before = std::fs::read_to_string(ws.profile()).unwrap();
    let after = before.replace("phone = \"\"", "phone = \"+1 555 010 0199\"");
    let doc = ProfileDoc::new(&ws.profile(), &ws.backups());
    let backup = doc.write_checked(&before, &after).unwrap();
    assert!(backup.starts_with("profile.") && backup.ends_with(".toml"), "{backup}");
    assert_eq!(ws.backup_count(), 1);
    assert_eq!(std::fs::read_to_string(ws.backups().join(&backup)).unwrap(), before);
    assert_eq!(std::fs::read_to_string(ws.profile()).unwrap(), after);
    // No temp file is left next to the profile.
    let stray: Vec<_> = std::fs::read_dir(ws.data()).unwrap().filter_map(|e| e.ok()).filter(|e| e.file_name().to_string_lossy().ends_with(".tmp")).collect();
    assert!(stray.is_empty());
}

#[test]
fn write_checked_refuses_a_changed_file_or_an_invalid_profile() {
    let ws = workspace_with(&src_fixture("blank-profile.toml"));
    let before = std::fs::read_to_string(ws.profile()).unwrap();
    let doc = ProfileDoc::new(&ws.profile(), &ws.backups());
    // The file changed since `before` was read: nothing is written.
    let stale = before.replace("Your Name", "Someone Else");
    assert!(doc.write_checked(&stale, &before.replace("phone = \"\"", "phone = \"1234567\"")).is_err());
    // The result would not parse as a profile: nothing is written.
    assert!(doc.write_checked(&before, "headlines = []\n").is_err());
    assert_eq!(std::fs::read_to_string(ws.profile()).unwrap(), before);
    assert_eq!(ws.backup_count(), 0);
}

#[tokio::test]
async fn undo_restores_a_checked_write_byte_for_byte() {
    let ws = workspace_with(&src_fixture("blank-profile.toml"));
    let (s, _) = call(&ws.app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan Sample", "email": "jordan.sample@example.com"})))).await;
    assert_eq!(s, StatusCode::OK);
    let before = std::fs::read_to_string(ws.profile()).unwrap();
    let doc = ProfileDoc::new(&ws.profile(), &ws.backups());
    doc.write_checked(&before, &before.replace("phone = \"\"", "phone = \"+1 555 010 0199\"\nlocation = \"Springfield, Illinois\"")).unwrap();
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!((s, v["undone"].clone()), (StatusCode::OK, json!(true)), "{v}");
    assert_eq!(std::fs::read(ws.profile()).unwrap(), before.as_bytes());
    assert_eq!(ws.backup_count(), 0);
}

// ------------------------------------------------------------------ 1.7 helpers

const TUTORIAL: &str = "x-resume-tutorial";
const BOUNDARY: &str = "XSOURCESBOUNDARY";

fn blank_ws() -> Ws {
    workspace_with(&src_fixture("blank-profile.toml"))
}

async fn sign_in(ws: &Ws) {
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan Sample", "email": "jordan.sample@example.com"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
}

async fn signed_blank() -> Ws {
    let ws = blank_ws();
    sign_in(&ws).await;
    ws
}

/// A multipart body from (part name, file name, bytes).
fn multipart(parts: &[(&str, Option<&str>, &[u8])]) -> Vec<u8> {
    let mut body = vec![];
    for (name, file, bytes) in parts {
        body.extend_from_slice(format!("--{BOUNDARY}\r\n").as_bytes());
        match file {
            Some(f) => body.extend_from_slice(format!("Content-Disposition: form-data; name=\"{name}\"; filename=\"{f}\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes()),
            None => body.extend_from_slice(format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes()),
        }
        body.extend_from_slice(bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
    body
}

fn upload_req(body: Vec<u8>) -> Request<Body> {
    Request::builder()
        .method(Method::POST)
        .uri("/api/profile/imports")
        .header(header::HOST, "127.0.0.1:7878")
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::from(body))
        .unwrap()
}

async fn upload_bytes(ws: &Ws, name: &str, bytes: &[u8]) -> (StatusCode, Value) {
    call(&ws.app, upload_req(multipart(&[("file", Some(name), bytes)]))).await
}

async fn upload_fixture(ws: &Ws, file: &str) -> (StatusCode, Value) {
    upload_bytes(ws, file, &std::fs::read(src_fixture(file)).unwrap()).await
}

async fn get_sources(ws: &Ws) -> Value {
    let (s, v) = call(&ws.app, req(Method::GET, "/api/profile/sources", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v
}

fn rev_of(path: &Path) -> String {
    resume::sources::profile_rev(&std::fs::read(path).unwrap())
}

fn sources_dir(ws: &Ws) -> PathBuf {
    ws.data().join("sources")
}

/// The stored import folders.
fn import_dirs(ws: &Ws) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(sources_dir(ws))
        .map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with("imp-")).collect())
        .unwrap_or_default();
    v.sort();
    v
}

/// Files left in `<data dir>/sources/.incoming`.
fn incoming(ws: &Ws) -> Vec<String> {
    std::fs::read_dir(sources_dir(ws).join(".incoming")).map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

fn assert_error(s: StatusCode, v: &Value, status: StatusCode, code: &str) {
    assert_eq!((s, v["code"].as_str()), (status, Some(code)), "{v}");
    assert!(v["error"].as_str().is_some_and(|e| !e.is_empty()), "{v}");
}

fn keys(v: &Value) -> Vec<String> {
    let mut k: Vec<String> = v.as_object().unwrap().keys().cloned().collect();
    k.sort();
    k
}

async fn audit_summaries(ws: &Ws) -> Vec<String> {
    let (s, v) = call(&ws.app, req(Method::GET, "/api/audit-log?limit=100", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["entries"].as_array().unwrap().iter().map(|e| format!("{} {}", e["summary"].as_str().unwrap_or(""), e["target"].as_str().unwrap_or(""))).collect()
}

/// Strings from the demo resume that must never reach a log or an error.
const PRIVATE: &[&str] = &["Jordan", "jordan.sample@example.com", "555 010", "linkedin.com", "github.com", "jordan.example.com", "demo-resume", "Example Analytics"];

// ------------------------------------------------------------------ 1.7 GET /api/profile/sources

#[tokio::test]
async fn sources_doc_has_the_contract_shape() {
    let ws = blank_ws();
    let raw = std::fs::read_to_string(ws.profile()).unwrap().replace(
        "links = []",
        "links = [{ label = \"jordan.example.com\", url = \"https://jordan.example.com\" }, { label = \"blog.example.com\", url = \"http://blog.example.com\" }]",
    );
    std::fs::write(ws.profile(), &raw).unwrap();
    let v = get_sources(&ws).await;
    let contract: Value = serde_json::from_str(&std::fs::read_to_string(root().join("tests/fixtures/sources/contract/sources-doc.json")).unwrap()).unwrap();
    assert_eq!(keys(&v), keys(&contract));
    assert_eq!(v["basics"], contract["basics"]);
    assert_eq!(v["links"], contract["links"]);
    assert_eq!(v["imports"], json!([]));
    assert_eq!(v["profile_rev"], json!(rev_of(&ws.profile())));
}

#[tokio::test]
async fn not_enabled_and_unreadable() {
    let off = workspace_opts(&src_fixture("blank-profile.toml"), Opts { no_sources: true, ..Default::default() });
    let (s, v) = call(&off.app, req(Method::GET, "/api/profile/sources", None)).await;
    assert_error(s, &v, StatusCode::NOT_FOUND, "not_enabled");
    let ws = blank_ws();
    std::fs::write(ws.profile(), "not = [valid").unwrap();
    let (s, v) = call(&ws.app, req(Method::GET, "/api/profile/sources", None)).await;
    assert_error(s, &v, StatusCode::INTERNAL_SERVER_ERROR, "profile_unreadable");
}

#[tokio::test]
async fn the_tutorial_header_refuses_every_route() {
    let ws = signed_blank().await;
    let (s, v) = upload_fixture(&ws, "demo-resume.txt").await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let id = v["import"]["id"].as_str().unwrap().to_string();
    for (m, uri) in [
        (Method::GET, "/api/profile/sources".to_string()),
        (Method::GET, format!("/api/profile/imports/{id}")),
        (Method::PUT, "/api/profile/sources".to_string()),
        (Method::POST, "/api/profile/imports".to_string()),
        (Method::DELETE, format!("/api/profile/imports/{id}")),
        (Method::POST, format!("/api/profile/imports/{id}/apply")),
    ] {
        let r = Request::builder().method(m.clone()).uri(&uri).header(header::HOST, "127.0.0.1:7878").header(TUTORIAL, "1").body(Body::empty()).unwrap();
        let (s, v) = call(&ws.app, r).await;
        assert_eq!((s, v["error"].as_str()), (StatusCode::CONFLICT, Some("tutorial_sandbox")), "{m} {uri}: {v}");
    }
    assert_eq!(import_dirs(&ws), vec![id]);
}

#[tokio::test]
async fn writes_wait_for_the_first_run_gate() {
    let ws = blank_ws();
    let rev = rev_of(&ws.profile());
    let (s, _) = call(&ws.app, req(Method::PUT, "/api/profile/sources", Some(json!({"basics": {"phone": "+1 555 010 0199"}, "profile_rev": rev})))).await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
    let (s, _) = upload_fixture(&ws, "demo-resume.txt").await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
    let (s, _) = call(&ws.app, req(Method::DELETE, "/api/profile/imports/imp-1765065600000-a1b2c3", None)).await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/imports/imp-1765065600000-a1b2c3/apply", Some(json!({"accepted": [], "profile_rev": rev})))).await;
    assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
    assert!(import_dirs(&ws).is_empty());
}

// ------------------------------------------------------------------ 1.7 PUT /api/profile/sources

#[tokio::test]
async fn put_sources_saves_backs_up_audits_and_undoes() {
    let ws = signed_blank().await;
    let before = std::fs::read(ws.profile()).unwrap();
    let mut body: Value = serde_json::from_str(&std::fs::read_to_string(root().join("tests/fixtures/sources/contract/sources-put-request.json")).unwrap()).unwrap();
    body["profile_rev"] = json!(rev_of(&ws.profile()));
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/profile/sources", Some(body))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let contract: Value = serde_json::from_str(&std::fs::read_to_string(root().join("tests/fixtures/sources/contract/sources-put-response.json")).unwrap()).unwrap();
    assert_eq!(keys(&v), keys(&contract));
    assert_eq!(v["sources"]["basics"], contract["sources"]["basics"]);
    assert_eq!(v["sources"]["links"], contract["sources"]["links"]);
    assert_eq!(v["can_undo"], json!(true));
    let backup = v["backup"].as_str().unwrap();
    assert_eq!(std::fs::read(ws.backups().join(backup)).unwrap(), before);
    assert_eq!(ws.backup_count(), 1);
    assert_eq!(v["sources"]["profile_rev"], json!(rev_of(&ws.profile())));
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!(p.headlines.last().map(String::as_str), Some("Data Analyst"));
    let audit = audit_summaries(&ws).await;
    assert!(audit.iter().any(|a| a.starts_with("Profile links and details saved: 3 links")), "{audit:?}");
    for a in &audit {
        for p in PRIVATE {
            assert!(!a.contains(p), "audit holds a value: {a}");
        }
    }
    let (s, v) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!((s, v["undone"].clone()), (StatusCode::OK, json!(true)));
    assert_eq!(std::fs::read(ws.profile()).unwrap(), before);
}

#[tokio::test]
async fn put_sources_refuses_bad_input_and_writes_nothing() {
    let ws = signed_blank().await;
    let before = std::fs::read(ws.profile()).unwrap();
    let rev = rev_of(&ws.profile());
    let bad = json!({
        "basics": {"phone": "call me"},
        "links": {"linkedin": "https://www.linkedin.com/company/example", "github": null, "x": null, "portfolio": null, "other": [{"label": "Blog", "url": "http://blog.example.com"}]},
        "profile_rev": rev,
    });
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/profile/sources", Some(bad))).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "invalid_input");
    let fields: Vec<&str> = v["errors"].as_array().unwrap().iter().map(|e| e["field"].as_str().unwrap()).collect();
    assert_eq!(fields, vec!["basics.phone", "links.linkedin", "links.other.0.url"]);
    assert_eq!(v["errors"][1]["message"], "Use your LinkedIn profile link, like https://www.linkedin.com/in/your-name.");
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/profile/sources", Some(json!({"profile_rev": rev})))).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "nothing_to_apply");
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/profile/sources", Some(json!({"basics": {"phone": "+1 555 010 0199"}, "profile_rev": "0000000000000000"})))).await;
    assert_error(s, &v, StatusCode::CONFLICT, "profile_changed");
    assert_eq!(v["profile_rev"], json!(rev));
    assert_eq!(v["error"], "Your profile changed since this was read. Check the list and save again.");
    assert_eq!(std::fs::read(ws.profile()).unwrap(), before);
    assert_eq!(ws.backup_count(), 0);
}

#[tokio::test]
async fn saving_equal_links_writes_nothing() {
    let ws = signed_blank().await;
    let raw = std::fs::read_to_string(ws.profile()).unwrap().replace("links = []", "links = [{ label = \"My site\", url = \"https://jordan.example.com\" }]");
    std::fs::write(ws.profile(), &raw).unwrap();
    let body = json!({"links": {"linkedin": null, "github": "", "x": null, "portfolio": "https://jordan.example.com", "other": []}, "profile_rev": rev_of(&ws.profile())});
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/profile/sources", Some(body))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["backup"], Value::Null);
    assert_eq!(std::fs::read_to_string(ws.profile()).unwrap(), raw);
    assert_eq!(ws.backup_count(), 0);
}

#[tokio::test]
async fn only_the_upload_route_takes_a_big_body() {
    let ws = signed_blank().await;
    let big = json!({"basics": {"headline": "x".repeat(300 * 1024)}, "profile_rev": rev_of(&ws.profile())});
    let (s, _) = call(&ws.app, req(Method::PUT, "/api/profile/sources", Some(big))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    // A 300 KiB file passes the upload route's body limit (and is then read: here, too much text
    // for a resume, which only the handler can say).
    let mut text = std::fs::read_to_string(src_fixture("demo-resume.txt")).unwrap();
    while text.len() < 300 * 1024 {
        text.push_str("\nfiller line to make the file bigger than the usual body limit");
    }
    let (s, v) = upload_bytes(&ws, "big.txt", text.as_bytes()).await;
    assert_error(s, &v, StatusCode::UNPROCESSABLE_ENTITY, "too_much_text");
    // And a 300 KiB PDF (the demo PDF padded after its end) is imported.
    let mut pdf = std::fs::read(src_fixture("demo-resume.pdf")).unwrap();
    pdf.resize(300 * 1024, b'\n');
    let (s, v) = upload_bytes(&ws, "big.pdf", &pdf).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
}

// ------------------------------------------------------------------ 1.7 POST /api/profile/imports

#[tokio::test]
async fn upload_stores_the_file_privately_and_proposes() {
    let ws = signed_blank().await;
    let (s, v) = upload_fixture(&ws, "demo-resume.txt").await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let contract: Value = serde_json::from_str(&std::fs::read_to_string(root().join("tests/fixtures/sources/contract/import-doc.json")).unwrap()).unwrap();
    assert_eq!(keys(&v), keys(&contract));
    assert_eq!(keys(&v["import"]), keys(&contract["import"]));
    assert_eq!(v["proposals"], contract["proposals"]);
    let id = v["import"]["id"].as_str().unwrap();
    assert!(regex::Regex::new(r"^imp-[0-9]{13}-[0-9a-f]{6}$").unwrap().is_match(id), "{id}");
    assert_eq!((v["import"]["file_name"].as_str(), v["import"]["kind"].as_str(), v["import"]["pages"].clone()), (Some("demo-resume.txt"), Some("txt"), Value::Null));
    assert_eq!(v["import"]["size"], json!(std::fs::metadata(src_fixture("demo-resume.txt")).unwrap().len()));
    assert_eq!(v["profile_rev"], json!(rev_of(&ws.profile())));
    let dir = sources_dir(&ws).join(id);
    let mut files: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    files.sort();
    assert_eq!(files, vec!["import.json", "original.txt", "text.txt"]);
    assert_eq!(std::fs::read(dir.join("original.txt")).unwrap(), std::fs::read(src_fixture("demo-resume.txt")).unwrap());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(&sources_dir(&ws)), 0o700);
        assert_eq!(mode(&dir), 0o700);
        for f in &files {
            assert_eq!(mode(&dir.join(f)), 0o600, "{f}");
        }
    }
    assert!(incoming(&ws).is_empty(), "{:?}", incoming(&ws));
    // The stored list shows it.
    let doc = get_sources(&ws).await;
    assert_eq!(doc["imports"][0]["id"], json!(id));
}

#[tokio::test]
async fn pdf_and_docx_uploads() {
    let ws = signed_blank().await;
    let (s, v) = upload_fixture(&ws, "demo-resume.pdf").await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!((v["import"]["kind"].as_str(), v["import"]["pages"].as_u64()), (Some("pdf"), Some(1)));
    assert_eq!(v["proposals"].as_array().unwrap().len(), 18, "17 and the summary");
    let (s, v) = upload_fixture(&ws, "demo-resume.docx").await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert_eq!(v["proposals"].as_array().unwrap().len(), 18);
    let (s, v) = upload_fixture(&ws, "tracked-changes.docx").await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    assert!(!v.to_string().contains("Invented"));
}

#[tokio::test]
async fn upload_errors_have_their_codes_and_store_nothing() {
    let ws = signed_blank().await;
    let txt = std::fs::read(src_fixture("demo-resume.txt")).unwrap();
    let (s, v) = call(&ws.app, upload_req(multipart(&[]))).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "no_file");
    assert_eq!(v["error"], "Choose a file to upload.");
    let (s, v) = call(&ws.app, upload_req(multipart(&[("file", None, &txt)]))).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "no_file");
    let (s, v) = call(&ws.app, upload_req(multipart(&[("resume", Some("a.txt"), &txt)]))).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "bad_multipart");
    let (s, v) = call(&ws.app, upload_req(multipart(&[("file", Some("a.txt"), &txt), ("file", Some("b.txt"), &txt)]))).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "too_many_files");
    let not_multipart = Request::builder().method(Method::POST).uri("/api/profile/imports").header(header::HOST, "127.0.0.1:7878").header(header::CONTENT_TYPE, "application/json").body(Body::from("{}")).unwrap();
    let (s, v) = call(&ws.app, not_multipart).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "bad_multipart");
    let (s, v) = upload_bytes(&ws, "resume.txt", b"").await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "empty_file");
    assert_eq!(v["error"], "This file is empty.");
    let (s, v) = upload_bytes(&ws, "notes.rtf", &txt).await;
    assert_error(s, &v, StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_type");
    for f in ["not-a-pdf.pdf", "broken.docx", "latin1.txt"] {
        let (s, v) = upload_fixture(&ws, f).await;
        assert_error(s, &v, StatusCode::UNSUPPORTED_MEDIA_TYPE, "unsupported_type");
        assert_eq!(v["error"], "Use a PDF, DOCX, TXT or MD file. This one isn't one of those, or its content doesn't match its name.");
    }
    let (s, v) = upload_fixture(&ws, "scanned.pdf").await;
    assert_error(s, &v, StatusCode::UNPROCESSABLE_ENTITY, "no_text");
    let huge = "word ".repeat(40_001);
    let (s, v) = upload_bytes(&ws, "huge.txt", huge.as_bytes()).await;
    assert_error(s, &v, StatusCode::UNPROCESSABLE_ENTITY, "too_much_text");
    // Just over 10 MiB of file inside a body the route accepts: the server's own count.
    let over = vec![b'a'; 10 * 1024 * 1024 + 1];
    let (s, v) = upload_bytes(&ws, "over.txt", &over).await;
    assert_error(s, &v, StatusCode::PAYLOAD_TOO_LARGE, "file_too_large");
    assert_eq!(v["error"], "This file is larger than 10 MB.");
    // An 11 MiB body is refused by the route's limit.
    let (s, _) = upload_bytes(&ws, "big.pdf", &vec![b'a'; 11 * 1024 * 1024]).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    assert!(import_dirs(&ws).is_empty(), "{:?}", import_dirs(&ws));
    assert!(incoming(&ws).is_empty(), "{:?}", incoming(&ws));
    for e in [&v] {
        for p in PRIVATE {
            assert!(!e.to_string().contains(p));
        }
    }
}

#[tokio::test]
async fn pdftotext_missing_is_a_clear_503() {
    let empty = tempfile::tempdir().unwrap();
    let ws = workspace_opts(&src_fixture("blank-profile.toml"), Opts { search_path: Some(empty.path().as_os_str().to_owned()), ..Default::default() });
    sign_in(&ws).await;
    let (s, v) = upload_fixture(&ws, "demo-resume.pdf").await;
    assert_error(s, &v, StatusCode::SERVICE_UNAVAILABLE, "extractor_missing");
    assert_eq!(v["error"], "PDF reading isn't available. Upload a DOCX or TXT instead.");
    assert!(import_dirs(&ws).is_empty());
    // A TXT still works.
    let (s, _) = upload_fixture(&ws, "demo-resume.txt").await;
    assert_eq!(s, StatusCode::CREATED);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_third_extraction_at_once_is_busy() {
    use std::os::unix::fs::PermissionsExt;
    let bin = tempfile::tempdir().unwrap();
    let script = bin.path().join("pdftotext");
    std::fs::write(&script, "#!/bin/sh\nsleep 2\nprintf 'Jordan Sample has a resume with plenty of readable text in it.'\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let path = std::ffi::OsString::from(format!("{}:/bin:/usr/bin", bin.path().display()));
    let ws = workspace_opts(&src_fixture("blank-profile.toml"), Opts { search_path: Some(path), ..Default::default() });
    sign_in(&ws).await;
    let pdf = std::fs::read(src_fixture("demo-resume.pdf")).unwrap();
    let slow = |app: Router, pdf: Vec<u8>| tokio::spawn(async move { call(&app, upload_req(multipart(&[("file", Some("a.pdf"), &pdf)]))).await });
    let a = slow(ws.app.clone(), pdf.clone());
    let b = slow(ws.app.clone(), pdf.clone());
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    let (s, v) = upload_fixture(&ws, "demo-resume.txt").await;
    assert_error(s, &v, StatusCode::TOO_MANY_REQUESTS, "busy");
    assert_eq!(v["error"], "Another file is being read. Try again in a moment.");
    assert_eq!(a.await.unwrap().0, StatusCode::CREATED);
    assert_eq!(b.await.unwrap().0, StatusCode::CREATED);
}

#[tokio::test]
async fn only_the_five_newest_imports_are_kept() {
    let ws = signed_blank().await;
    let mut ids = vec![];
    for _ in 0..6 {
        let (s, v) = upload_fixture(&ws, "demo-resume.txt").await;
        assert_eq!(s, StatusCode::CREATED, "{v}");
        ids.push(v["import"]["id"].as_str().unwrap().to_string());
    }
    let mut sorted = ids.clone();
    sorted.sort();
    assert_eq!(sorted, ids, "ids sort by upload order");
    assert_eq!(import_dirs(&ws), ids[1..].to_vec());
    let doc = get_sources(&ws).await;
    let listed: Vec<&str> = doc["imports"].as_array().unwrap().iter().map(|i| i["id"].as_str().unwrap()).collect();
    assert_eq!(listed, ids[1..].iter().rev().map(String::as_str).collect::<Vec<_>>(), "newest first");
}

#[tokio::test]
async fn a_dropped_upload_leaves_no_partial_file() {
    let ws = signed_blank().await;
    let (mut tx, body) = http_body_util::channel::Channel::<axum::body::Bytes, std::io::Error>::new(4);
    let head = format!("--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\n\r\n");
    tx.send_data(head.into_bytes().into()).await.unwrap();
    tx.send_data(vec![b'a'; 64 * 1024].into()).await.unwrap();
    let r = Request::builder()
        .method(Method::POST)
        .uri("/api/profile/imports")
        .header(header::HOST, "127.0.0.1:7878")
        .header(header::CONTENT_TYPE, format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::new(body))
        .unwrap();
    let mut fut = Box::pin(ws.app.clone().oneshot(r));
    tokio::select! {
        res = &mut fut => panic!("the request ended early: {:?}", res.map(|r| r.status())),
        _ = tokio::time::sleep(std::time::Duration::from_millis(300)) => {}
    }
    assert!(incoming(&ws).iter().any(|f| f.ends_with(".part")), "the upload is being streamed to .incoming");
    // The client goes away mid-upload: the handler's future is dropped.
    drop(fut);
    drop(tx);
    assert!(incoming(&ws).iter().all(|f| !f.ends_with(".part")), "{:?}", incoming(&ws));
    assert!(import_dirs(&ws).is_empty());
}

#[tokio::test]
async fn stale_incoming_files_are_swept_at_start() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path();
    std::fs::copy(src_fixture("blank-profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let inc = data.join("sources/.incoming");
    std::fs::create_dir_all(&inc).unwrap();
    std::fs::write(inc.join("old.part"), b"x").unwrap();
    std::fs::write(inc.join("new.part"), b"x").unwrap();
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 3600);
    std::fs::File::options().write(true).open(inc.join("old.part")).unwrap().set_modified(old).unwrap();
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = data.join("output");
    let state = AppState::new(AppConfig::with_engine(paths, resume::store::import::open_data_dir(data).unwrap().store)).unwrap();
    state
        .enable_sources(SourcesConfig { data_dir: data.to_path_buf(), profile: data.join("profile.toml"), backups: data.join("profile.backups"), lexicon: data.join("lexicon.txt"), search_path: None })
        .unwrap();
    assert!(!inc.join("old.part").exists());
    assert!(inc.join("new.part").exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(data.join("sources")).unwrap().permissions().mode() & 0o777, 0o700);
    }
}

// ------------------------------------------------------------------ 1.7 GET and DELETE /api/profile/imports/{id}

async fn imported(ws: &Ws, file: &str) -> String {
    let (s, v) = upload_fixture(ws, file).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    v["import"]["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn get_import_recomputes_statuses_and_checks_ids() {
    let ws = signed_blank().await;
    let id = imported(&ws, "demo-resume.txt").await;
    let (s, v) = call(&ws.app, req(Method::GET, &format!("/api/profile/imports/{id}"), None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["proposals"][2]["status"], "new");
    // The profile now has the phone: the phone proposal reads as already there.
    let raw = std::fs::read_to_string(ws.profile()).unwrap().replace("phone = \"\"", "phone = \"+1 555 010 0199\"");
    std::fs::write(ws.profile(), raw).unwrap();
    let (_, v) = call(&ws.app, req(Method::GET, &format!("/api/profile/imports/{id}"), None)).await;
    assert_eq!((v["proposals"][2]["status"].as_str(), v["proposals"][2]["default_checked"].as_bool()), (Some("same"), Some(false)));
    assert_eq!(v["profile_rev"], json!(rev_of(&ws.profile())));
    for bad in ["imp-1", "..%2Fetc", "imp-1765065600000-A1B2C3", "imp-1765065600000-a1b2c3x"] {
        let (s, v) = call(&ws.app, req(Method::GET, &format!("/api/profile/imports/{bad}"), None)).await;
        assert_error(s, &v, StatusCode::BAD_REQUEST, "bad_id");
    }
    let (s, v) = call(&ws.app, req(Method::GET, "/api/profile/imports/imp-1765065600000-a1b2c3", None)).await;
    assert_error(s, &v, StatusCode::NOT_FOUND, "not_found");
    assert_eq!(v["error"], "That uploaded resume is no longer stored.");
    std::fs::write(sources_dir(&ws).join(&id).join("import.json"), "{ broken").unwrap();
    let (s, v) = call(&ws.app, req(Method::GET, &format!("/api/profile/imports/{id}"), None)).await;
    assert_error(s, &v, StatusCode::UNPROCESSABLE_ENTITY, "import_damaged");
}

#[tokio::test]
async fn delete_import_removes_its_folder() {
    let ws = signed_blank().await;
    let id = imported(&ws, "demo-resume.txt").await;
    let (s, v) = call(&ws.app, req(Method::DELETE, &format!("/api/profile/imports/{id}"), None)).await;
    assert_eq!((s, v.clone()), (StatusCode::OK, json!({"ok": true})));
    assert!(!sources_dir(&ws).join(&id).exists());
    let (s, v) = call(&ws.app, req(Method::DELETE, &format!("/api/profile/imports/{id}"), None)).await;
    assert_error(s, &v, StatusCode::NOT_FOUND, "not_found");
    let (s, v) = call(&ws.app, req(Method::DELETE, "/api/profile/imports/nope", None)).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "bad_id");
}

// ------------------------------------------------------------------ 1.7 POST /api/profile/imports/{id}/apply

async fn apply(ws: &Ws, id: &str, body: Value) -> (StatusCode, Value) {
    call(&ws.app, req(Method::POST, &format!("/api/profile/imports/{id}/apply"), Some(body))).await
}

#[tokio::test]
async fn apply_writes_once_backs_up_and_undoes() {
    let ws = signed_blank().await;
    let id = imported(&ws, "demo-resume.pdf").await;
    let before = std::fs::read(ws.profile()).unwrap();
    let mut body: Value = serde_json::from_str(&std::fs::read_to_string(root().join("tests/fixtures/sources/contract/apply-request.json")).unwrap()).unwrap();
    body["profile_rev"] = json!(rev_of(&ws.profile()));
    let (s, v) = apply(&ws, &id, body).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let contract: Value = serde_json::from_str(&std::fs::read_to_string(root().join("tests/fixtures/sources/contract/apply-response.json")).unwrap()).unwrap();
    assert_eq!(keys(&v), keys(&contract));
    assert_eq!(v["applied"], contract["applied"]);
    assert_eq!(v["skipped"], json!([]));
    assert_eq!(v["profile_rev"], json!(rev_of(&ws.profile())));
    assert_eq!(ws.backup_count(), 1, "one backup per apply");
    assert_eq!(std::fs::read(ws.backups().join(v["backup"].as_str().unwrap())).unwrap(), before);
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!(p.basics.phone, "+1 555 010 0199");
    assert_eq!(p.experience[0].bullets.len(), 2);
    assert_eq!(p.headlines.last().map(String::as_str), Some("Data Analyst"));
    let audit = audit_summaries(&ws).await;
    assert!(audit.iter().any(|a| a.starts_with("Resume import: 14 entries applied")), "{audit:?}");
    for a in &audit {
        for p in PRIVATE {
            assert!(!a.contains(p), "audit holds a value: {a}");
        }
    }
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(std::fs::read(ws.profile()).unwrap(), before, "undo restores the whole import byte for byte");
}

/// wizard-w2 (d10-2): the wizard's single Save carries the name and email typed in step 1; they
/// are written with the ticked entries in one write and one backup, and Undo restores all of it.
#[tokio::test]
async fn wizard_w2_apply_writes_the_step_one_name_and_email_once_and_undo_restores() {
    let ws = signed_blank().await;
    let id = imported(&ws, "demo-resume.txt").await;
    let before = std::fs::read(ws.profile()).unwrap();
    let rev = rev_of(&ws.profile());
    // The resume's own name next to a typed one is refused, and nothing is written.
    let (s, v) = apply(&ws, &id, json!({"accepted": ["p1", "p15"], "profile_rev": rev, "sources": {"basics": {"name": "Jordan Sample"}}})).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "duplicate_field");
    assert_eq!(v["field"], json!("basics.name"));
    assert_eq!(ws.backup_count(), 0);
    let body = json!({"accepted": ["p15", "p16"], "profile_rev": rev, "sources": {"basics": {"name": "Jordan Sample", "email": "jordan.sample@example.com", "location": "Springfield, Illinois"}}});
    let (s, v) = apply(&ws, &id, body).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["applied"]["basics"], json!(3));
    assert_eq!(ws.backup_count(), 1, "one write, one backup");
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!((p.basics.name.as_str(), p.basics.first_name.as_str(), p.basics.email.as_str()), ("Jordan Sample", "Jordan", "jordan.sample@example.com"));
    assert_eq!(p.education.len(), 1);
    let (s, _) = call(&ws.app, req(Method::POST, "/api/profile/undo", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(std::fs::read(ws.profile()).unwrap(), before, "undo restores the name, the email and the entries");
}

/// wizard-w2 (d10-2): without an import, PUT /api/profile/sources writes them the same way.
#[tokio::test]
async fn wizard_w2_put_sources_writes_the_step_one_name_and_email() {
    let ws = signed_blank().await;
    let rev = rev_of(&ws.profile());
    let (s, v) = call(&ws.app, req(Method::PUT, "/api/profile/sources", Some(json!({"basics": {"name": "Jordan Sample", "email": "jordan.sample@example.com"}, "profile_rev": rev})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["sources"]["basics"]["name"], json!("Jordan Sample"));
    assert_eq!(v["sources"]["basics"]["email"], json!("jordan.sample@example.com"));
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!(p.basics.first_name, "Jordan");
    assert_eq!(ws.backup_count(), 1);
}

#[tokio::test]
async fn apply_refuses_with_codes_and_writes_nothing() {
    let ws = signed_blank().await;
    let id = imported(&ws, "demo-resume.txt").await;
    let before = std::fs::read(ws.profile()).unwrap();
    let rev = rev_of(&ws.profile());
    let cases: Vec<(Value, StatusCode, &str, Option<&str>)> = vec![
        (json!({"accepted": ["p3"], "profile_rev": "0000000000000000"}), StatusCode::CONFLICT, "profile_changed", None),
        (json!({"accepted": ["p3", "p99"], "profile_rev": rev}), StatusCode::BAD_REQUEST, "unknown_proposal", Some("p99")),
        (json!({"accepted": ["p9"], "profile_rev": rev}), StatusCode::BAD_REQUEST, "role_without_bullets", Some("p9")),
        (json!({"accepted": ["p10"], "profile_rev": rev}), StatusCode::BAD_REQUEST, "bullet_without_role", Some("p10")),
        (json!({"accepted": [], "profile_rev": rev}), StatusCode::BAD_REQUEST, "nothing_to_apply", None),
        (json!({"accepted": ["p3"], "profile_rev": rev, "sources": {"basics": {"phone": "+44 20 7946 0000"}}}), StatusCode::BAD_REQUEST, "duplicate_field", Some("basics.phone")),
        (
            json!({"accepted": ["p5"], "profile_rev": rev, "sources": {"links": {"linkedin": "https://www.linkedin.com/in/someone-else", "github": null, "x": null, "portfolio": null, "other": []}}}),
            StatusCode::BAD_REQUEST,
            "duplicate_field",
            Some("links.linkedin"),
        ),
        (json!({"accepted": ["p3"], "profile_rev": rev, "sources": {"links": {"linkedin": "http://x", "github": null, "x": null, "portfolio": null, "other": []}}}), StatusCode::BAD_REQUEST, "invalid_input", None),
    ];
    for (body, status, code, field) in cases {
        let (s, v) = apply(&ws, &id, body.clone()).await;
        assert_error(s, &v, status, code);
        assert_eq!(v["field"].as_str(), field, "{body}: {v}");
        if code == "profile_changed" {
            assert_eq!(v["profile_rev"], json!(rev));
        }
        if code == "role_without_bullets" {
            assert_eq!(v["error"], "Tick at least one bullet, or untick this role.");
        }
    }
    let (s, v) = apply(&ws, "imp-1765065600000-a1b2c3", json!({"accepted": ["p3"], "profile_rev": rev})).await;
    assert_error(s, &v, StatusCode::NOT_FOUND, "not_found");
    let (s, v) = apply(&ws, "bad-id", json!({"accepted": ["p3"], "profile_rev": rev})).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "bad_id");
    assert_eq!(std::fs::read(ws.profile()).unwrap(), before);
    assert_eq!(ws.backup_count(), 0);
}

#[tokio::test]
async fn a_tampered_import_is_blocked_by_the_guard() {
    let ws = signed_blank().await;
    let id = imported(&ws, "demo-resume.txt").await;
    let path = sources_dir(&ws).join(&id).join("import.json");
    let raw = std::fs::read_to_string(&path).unwrap();
    assert!(raw.contains("\"title\": \"Data Analyst\"") || raw.contains("\"title\":\"Data Analyst\""), "{raw}");
    std::fs::write(&path, raw.replacen("\"Data Analyst\"", "\"Chief Data Officer\"", 1)).unwrap();
    let (s, v) = apply(&ws, &id, json!({"accepted": ["p9", "p10", "p16"], "profile_rev": rev_of(&ws.profile())})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let skipped: Vec<(&str, &str)> = v["skipped"].as_array().unwrap().iter().map(|k| (k["id"].as_str().unwrap(), k["code"].as_str().unwrap())).collect();
    assert_eq!(skipped, vec![("p9", "guard_blocked"), ("p10", "guard_blocked")]);
    assert_eq!(v["applied"]["skills"], 1);
    let after = std::fs::read_to_string(ws.profile()).unwrap();
    assert!(!after.contains("Chief Data Officer") && !after.contains("Data Analyst"));
}

#[tokio::test]
async fn the_client_cannot_send_values() {
    let ws = signed_blank().await;
    let id = imported(&ws, "demo-resume.txt").await;
    let body = json!({
        "accepted": ["p16"],
        "profile_rev": rev_of(&ws.profile()),
        "value": "Kubernetes",
        "proposals": [{"id": "p16", "value": "Skills: Kubernetes", "fields": {"category": "Skills", "items": ["Kubernetes"]}}],
        "title": "Chief Data Officer",
    });
    let (s, v) = apply(&ws, &id, body).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!(p.skills.iter().map(|g| (g.category.as_str(), g.items.join(","))).collect::<Vec<_>>(), vec![("Languages", "Python,SQL,R".to_string())]);
    assert!(!std::fs::read_to_string(ws.profile()).unwrap().contains("Kubernetes"));
}

#[tokio::test]
async fn entries_already_present_are_skipped_as_same() {
    let ws = signed_blank().await;
    let id = imported(&ws, "demo-resume.txt").await;
    let raw = std::fs::read_to_string(ws.profile()).unwrap().replace("you@example.com", "jordan.sample@example.com");
    std::fs::write(ws.profile(), raw).unwrap();
    let before = std::fs::read(ws.profile()).unwrap();
    let (s, v) = apply(&ws, &id, json!({"accepted": ["p2"], "profile_rev": rev_of(&ws.profile())})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["skipped"], json!([{"id": "p2", "code": "same", "message": v["skipped"][0]["message"]}]));
    assert_eq!(v["backup"], Value::Null);
    assert_eq!(std::fs::read(ws.profile()).unwrap(), before);
    assert_eq!(ws.backup_count(), 0);
}

// ------------------------------------------------------------------ the user's decision: Delete everything removes uploads

#[tokio::test]
async fn delete_everything_removes_the_stored_resumes() {
    let ws = signed_blank().await;
    imported(&ws, "demo-resume.txt").await;
    assert!(sources_dir(&ws).exists());
    let (s, v) = call(&ws.app, req(Method::POST, "/api/delete-all", Some(json!({"confirm": "delete everything"})))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(!sources_dir(&ws).exists(), "<data dir>/sources/ is removed");
    // The backup Delete everything keeps holds no uploaded resume either.
    let backup = PathBuf::from(v["backup"].as_str().unwrap());
    let mut stack = vec![backup];
    while let Some(d) = stack.pop() {
        for e in std::fs::read_dir(&d).unwrap() {
            let p = e.unwrap().path();
            assert!(!p.to_string_lossy().contains("sources"), "{}", p.display());
            if p.is_dir() {
                stack.push(p);
            }
        }
    }
    // Uploading again works (the folder is made again, owner-only).
    sign_in(&ws).await;
    imported(&ws, "demo-resume.txt").await;
}

// ------------------------------------------------------------------ 1.8 privacy and the contract shapes

/// The four files of this feature (D17).
const FEATURE_FILES: &[&str] = &["src/core/sources.rs", "src/core/resume_import.rs", "src/core/pdf_text.rs", "src/core/profile_sources.rs", "src/api/sources_api.rs"];

#[test]
fn privacy_static() {
    for f in FEATURE_FILES {
        let src = std::fs::read_to_string(root().join(f)).unwrap();
        for banned in ["ureq", "reqwest", "hyper::client", "fetch::", "crate::fetch", "TcpStream", "UdpSocket", "std::net", "tokio::net", "println!", "eprintln!", "print!(", "eprint!(", "dbg!", "log::", "tracing::"] {
            assert!(!src.contains(banned), "{f} uses {banned}");
        }
        let spawns: Vec<&str> = src.match_indices("Command::new(").map(|(i, _)| &src[i..(i + 40).min(src.len())]).collect();
        // The one spawn is pdftotext at its vetted absolute path (desktop-security-hardening D6).
        for s in &spawns {
            assert!(s.starts_with("Command::new(bin)"), "{f}: {s}");
        }
        assert!(!src.contains("process::Command;") || src.contains("Tool::Pdftotext"), "{f}");
    }
    // The import reads PDFs through the backend interface (desktop-core-portable D6): its one
    // subprocess, pdftotext, lives in pdf_text.rs.
    let import = std::fs::read_to_string(root().join("src/core/resume_import.rs")).unwrap();
    assert_eq!(import.matches("Command::new(").count(), 0, "no subprocess of its own");
    let pdf = std::fs::read_to_string(root().join("src/core/pdf_text.rs")).unwrap();
    assert_eq!(pdf.matches("Command::new(").count(), 1, "one subprocess: pdftotext");
    // Its stderr is discarded, never read.
    assert!(pdf.contains(".stderr(Stdio::null())"));
}

/// Every key of every object in `a` and `b`, recursively, as paths.
fn key_paths(v: &Value, at: &str, out: &mut Vec<String>) {
    match v {
        Value::Object(m) => {
            for (k, x) in m {
                let p = format!("{at}.{k}");
                out.push(p.clone());
                key_paths(x, &p, out);
            }
        }
        Value::Array(a) => {
            for x in a {
                key_paths(x, &format!("{at}[]"), out);
            }
        }
        _ => {}
    }
}

fn round_trip<T: serde::de::DeserializeOwned + serde::Serialize>(file: &str) {
    let raw = std::fs::read_to_string(root().join("tests/fixtures/sources/contract").join(file)).unwrap();
    let original: Value = serde_json::from_str(&raw).unwrap();
    let typed: T = serde_json::from_str(&raw).unwrap_or_else(|e| panic!("{file}: {e}"));
    let back = serde_json::to_value(&typed).unwrap();
    let (mut a, mut b) = (vec![], vec![]);
    key_paths(&original, "", &mut a);
    key_paths(&back, "", &mut b);
    a.sort();
    a.dedup();
    b.sort();
    b.dedup();
    assert_eq!(a, b, "{file}: the same keys");
    assert_eq!(back, original, "{file}: the same values");
}

#[test]
fn contract_examples_round_trip_through_the_rust_types() {
    use resume::sources_api::{ApplyRequest, ApplyResponse, ErrorBody, ImportDoc, PutRequest, PutResponse, SourcesDoc};
    round_trip::<SourcesDoc>("sources-doc.json");
    round_trip::<PutRequest>("sources-put-request.json");
    round_trip::<PutResponse>("sources-put-response.json");
    round_trip::<ImportDoc>("import-doc.json");
    round_trip::<ApplyRequest>("apply-request.json");
    round_trip::<ApplyResponse>("apply-response.json");
    for e in ["error-invalid-input.json", "error-profile-changed.json", "error-no-text.json", "error-role-without-bullets.json", "error-file-too-large.json"] {
        round_trip::<ErrorBody>(e);
    }
    // Every contract file is covered (link-cases.json and link-rules.json run in src/core/sources.rs).
    let mut files: Vec<String> = std::fs::read_dir(root().join("tests/fixtures/sources/contract")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    files.sort();
    assert_eq!(files.len(), 13, "{files:?}");
}

#[test]
fn contract_error_messages_match_the_server() {
    use resume::resume_import::ImportError;
    let read = |f: &str| -> Value { serde_json::from_str(&std::fs::read_to_string(root().join("tests/fixtures/sources/contract").join(f)).unwrap()).unwrap() };
    assert_eq!(read("error-no-text.json")["error"], ImportError::NoText.message());
}

// ------------------------------------------------------------------ 1.8 the real server: no outbound connection, nothing logged

/// Port for this test's own server: a free one the OS hands out (bound, then released for `serve`).
fn privacy_port() -> u16 {
    static PORT: std::sync::OnceLock<u16> = std::sync::OnceLock::new();
    *PORT.get_or_init(|| std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port())
}

/// One HTTP/1.1 request to the local server; returns (status, body).
/// The per-launch session token this test hands its `resume serve` (desktop-security-hardening D1).
const SERVE_TOKEN: &str = "5e55105e5e55105e5e55105e5e55105e5e55105e5e55105e5e55105e5e55105e";

fn http(method: &str, path: &str, content_type: Option<&str>, body: &[u8]) -> (u16, Vec<u8>) {
    use std::io::{Read, Write};
    let mut s = std::net::TcpStream::connect(("127.0.0.1", privacy_port())).unwrap();
    s.set_read_timeout(Some(std::time::Duration::from_secs(60))).unwrap();
    let mut head = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: bm_session={SERVE_TOKEN}\r\nConnection: close\r\nContent-Length: {}\r\n", privacy_port(), body.len());
    if let Some(ct) = content_type {
        head.push_str(&format!("Content-Type: {ct}\r\n"));
    }
    head.push_str("\r\n");
    s.write_all(head.as_bytes()).unwrap();
    s.write_all(body).unwrap();
    let mut out = vec![];
    s.read_to_end(&mut out).unwrap();
    let text = String::from_utf8_lossy(&out);
    let status = text.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
    let split = out.windows(4).position(|w| w == b"\r\n\r\n").map_or(out.len(), |i| i + 4);
    (status, out[split..].to_vec())
}

fn json_body(b: &[u8]) -> Value {
    // The body may be chunked; take the JSON object inside.
    let t = String::from_utf8_lossy(b);
    let (start, end) = (t.find('{').unwrap_or(0), t.rfind('}').map_or(t.len(), |i| i + 1));
    serde_json::from_str(&t[start..end]).unwrap_or(Value::Null)
}

/// Remote addresses of the server's open internet connections (lsof), other than loopback.
fn outbound(pid: u32) -> Vec<String> {
    let out = std::process::Command::new("lsof").args(["-nP", "-i", "-a", "-p", &pid.to_string()]).output().expect("lsof");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .skip(1)
        .filter_map(|l| l.split_whitespace().find(|w| w.contains("->")).map(String::from))
        .filter(|c| {
            let remote = c.split("->").nth(1).unwrap_or("");
            !(remote.starts_with("127.0.0.1:") || remote.starts_with("[::1]:") || remote.starts_with("localhost:"))
        })
        .collect()
}

#[test]
fn the_real_server_makes_no_outbound_connection_and_logs_no_value() {
    let ws = tempfile::tempdir().unwrap();
    std::fs::copy(src_fixture("blank-profile.toml"), ws.path().join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), ws.path().join("lexicon.txt")).unwrap();
    let stderr_path = ws.path().join("server.stderr");
    let mut child = std::process::Command::new(env!("CARGO_BIN_EXE_resume"))
        .args(["serve", "--port", &privacy_port().to_string(), "--workspace"])
        .arg(ws.path())
        .env("RESUME_SESSION_TOKEN", SERVE_TOKEN)
        .env("RESUME_SCHEDULER", "off")
        .env("RESUME_FAKE_MAIL", "1")
        .env("RESUME_NO_BROWSER_FETCH", "1")
        .env("RESUME_CLAUDE_BIN", "/nonexistent")
        .env_remove("ANTHROPIC_API_KEY")
        .stdout(std::process::Stdio::null())
        .stderr(std::fs::File::create(&stderr_path).unwrap())
        .spawn()
        .unwrap();
    struct Kill(std::process::Child);
    impl Drop for Kill {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let pid = child.id();
    let mut up = false;
    for _ in 0..200 {
        if std::net::TcpStream::connect(("127.0.0.1", privacy_port())).is_ok() {
            up = true;
            break;
        }
        if let Ok(Some(status)) = child.try_wait() {
            panic!("the server exited: {status}; {}", std::fs::read_to_string(&stderr_path).unwrap_or_default());
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    let child = Kill(child);
    assert!(up, "the server did not start");
    // lsof sees this process (so an outbound connection would show).
    let seen = std::process::Command::new("lsof").args(["-nP", "-i", "-a", "-p", &pid.to_string()]).output().expect("lsof");
    assert!(String::from_utf8_lossy(&seen.stdout).contains("(LISTEN)"), "lsof cannot see the server");

    let (s, _) = http("PUT", "/api/account", Some("application/json"), br#"{"name": "Jordan Sample", "email": "jordan.sample@example.com"}"#);
    assert_eq!(s, 200);
    let doc = json_body(&http("GET", "/api/profile/sources", None, b"").1);
    let rev = doc["profile_rev"].as_str().unwrap().to_string();
    let links = json!({"basics": {"phone": "+1 555 010 0199"}, "links": {"linkedin": "https://www.linkedin.com/in/demo-jordan-sample", "github": "https://github.com/demo-jordan-sample", "x": "https://x.com/demo_jsample", "portfolio": "https://jordan.example.com", "other": [{"label": "Blog", "url": "https://blog.example.com"}]}, "profile_rev": rev});
    let (s, b) = http("PUT", "/api/profile/sources", Some("application/json"), links.to_string().as_bytes());
    assert_eq!(s, 200, "{}", String::from_utf8_lossy(&b));
    assert!(outbound(pid).is_empty(), "{:?}", outbound(pid));

    let pdf = std::fs::read(src_fixture("demo-resume.pdf")).unwrap();
    let (s, b) = http("POST", "/api/profile/imports", Some(&format!("multipart/form-data; boundary={BOUNDARY}")), &multipart(&[("file", Some("demo-resume.pdf"), &pdf)]));
    assert_eq!(s, 201, "{}", String::from_utf8_lossy(&b));
    let import = json_body(&b);
    let id = import["import"]["id"].as_str().unwrap().to_string();
    assert!(outbound(pid).is_empty(), "{:?}", outbound(pid));
    let rev = import["profile_rev"].as_str().unwrap();
    let body = json!({"accepted": ["p4", "p9", "p10", "p11", "p15", "p16", "p17"], "profile_rev": rev});
    let (s, b) = http("POST", &format!("/api/profile/imports/{id}/apply"), Some("application/json"), body.to_string().as_bytes());
    assert_eq!(s, 200, "{}", String::from_utf8_lossy(&b));
    // Errors too: a bad upload and an unknown id.
    let (s, _) = http("POST", "/api/profile/imports", Some(&format!("multipart/form-data; boundary={BOUNDARY}")), &multipart(&[("file", Some("jordan-sample-secret.rtf"), b"Jordan Sample")]));
    assert_eq!(s, 415);
    let (s, _) = http("DELETE", &format!("/api/profile/imports/{id}"), None, b"");
    assert_eq!(s, 200);
    assert!(outbound(pid).is_empty(), "{:?}", outbound(pid));
    drop(child);

    let stderr = std::fs::read_to_string(&stderr_path).unwrap();
    for p in PRIVATE.iter().chain(["jordan-sample-secret", "Springfield", "blog.example.com", "x.com/demo"].iter()) {
        assert!(!stderr.contains(p), "the server's output holds {p:?}:\n{stderr}");
    }
}

// ------------------------------------------------------------------ review fixes (gate 1.9)

#[tokio::test]
async fn a_long_file_name_keeps_its_kind() {
    let ws = signed_blank().await;
    let name = format!("{}.pdf", "a".repeat(130));
    let (s, v) = upload_bytes(&ws, &name, &std::fs::read(src_fixture("demo-resume.pdf")).unwrap()).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let shown = v["import"]["file_name"].as_str().unwrap();
    assert!(shown.chars().count() <= 120 && shown.ends_with(".pdf"), "{shown}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_dropped_upload_keeps_its_extraction_slot_until_pdftotext_ends() {
    use std::os::unix::fs::PermissionsExt;
    let bin = tempfile::tempdir().unwrap();
    let script = bin.path().join("pdftotext");
    std::fs::write(&script, "#!/bin/sh\nsleep 3\nprintf 'Jordan Sample has a resume with plenty of readable text in it.'\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let path = std::ffi::OsString::from(format!("{}:/bin:/usr/bin", bin.path().display()));
    let ws = workspace_opts(&src_fixture("blank-profile.toml"), Opts { search_path: Some(path), ..Default::default() });
    sign_in(&ws).await;
    let pdf = std::fs::read(src_fixture("demo-resume.pdf")).unwrap();
    // Two uploads start extracting; their clients go away.
    for _ in 0..2 {
        let mut fut = Box::pin(call(&ws.app, upload_req(multipart(&[("file", Some("a.pdf"), &pdf)]))));
        tokio::select! {
            _ = &mut fut => panic!("ended early"),
            _ = tokio::time::sleep(std::time::Duration::from_millis(400)) => {}
        }
        drop(fut);
    }
    // Both pdftotext runs are still going: a third upload is busy.
    let (s, v) = upload_fixture(&ws, "demo-resume.txt").await;
    assert_error(s, &v, StatusCode::TOO_MANY_REQUESTS, "busy");
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    let (s, _) = upload_fixture(&ws, "demo-resume.txt").await;
    assert_eq!(s, StatusCode::CREATED);
}

#[tokio::test]
async fn a_bullet_listed_before_its_blocked_role_is_reported() {
    let ws = signed_blank().await;
    let id = imported(&ws, "demo-resume.txt").await;
    let path = sources_dir(&ws).join(&id).join("import.json");
    let raw = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, raw.replacen("\"Data Analyst\"", "\"Chief Data Officer\"", 1)).unwrap();
    let (s, v) = apply(&ws, &id, json!({"accepted": ["p10", "p9"], "profile_rev": rev_of(&ws.profile())})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let mut skipped: Vec<(&str, &str)> = v["skipped"].as_array().unwrap().iter().map(|k| (k["id"].as_str().unwrap(), k["code"].as_str().unwrap())).collect();
    skipped.sort();
    assert_eq!(skipped, vec![("p10", "guard_blocked"), ("p9", "guard_blocked")]);
}

/// The privacy test's server asks the OS for a free port rather than a fixed one, so parallel
/// worktrees and CI runs never collide on it (polish merge).
#[test]
fn the_privacy_server_port_is_not_hard_coded() {
    let src = std::fs::read_to_string(root().join("tests/sources_api.rs")).unwrap();
    let fixed = ["const PRIVACY_PORT", ": u16"].concat();
    assert!(!src.contains(&fixed), "the privacy server's port must be picked free at runtime");
}

// ------------------------------------------------------------------ fix-b: a real PDF's layout, applied

/// The id of the first proposal matching `pred` in an import doc.
fn id_where(doc: &Value, pred: impl Fn(&Value) -> bool) -> String {
    doc["proposals"].as_array().unwrap().iter().find(|p| pred(p)).unwrap_or_else(|| panic!("no such proposal in {doc:#}"))["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn the_headline_and_summary_replace_the_blank_profiles_stand_ins() {
    let ws = signed_blank().await;
    let (s, doc) = upload_fixture(&ws, "pdf-layout-resume.txt").await;
    assert_eq!(s, StatusCode::CREATED, "{doc}");
    let id = doc["import"]["id"].as_str().unwrap().to_string();
    let headline = id_where(&doc, |p| p["section"] == "headline");
    let summary = id_where(&doc, |p| p["section"] == "summary");
    let (s, v) = apply(&ws, &id, json!({"accepted": [headline, summary], "profile_rev": rev_of(&ws.profile())})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["applied"]["headlines"].as_u64(), v["applied"]["summaries"].as_u64()), (Some(1), Some(1)), "{v}");
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!(p.headlines, vec!["Frontend Engineer (React, TypeScript)".to_string()]);
    assert_eq!(p.summaries.len(), 1);
    assert!(p.summaries[0].text.starts_with("Frontend Engineer with 6 years of experience") && p.summaries[0].text.ends_with("end to end."), "{}", p.summaries[0].text);
    // Applied again: already there, nothing written.
    let (_, doc) = call(&ws.app, req(Method::GET, &format!("/api/profile/imports/{id}"), None)).await;
    let h = doc["proposals"].as_array().unwrap().iter().find(|p| p["section"] == "headline").unwrap();
    assert_eq!(h["status"], "same");
}

#[tokio::test]
async fn a_flagged_role_can_be_swapped_and_is_written_swapped() {
    let ws = signed_blank().await;
    let (s, doc) = upload_fixture(&ws, "pdf-layout-resume.txt").await;
    assert_eq!(s, StatusCode::CREATED, "{doc}");
    assert_eq!(doc["dropped"], 0);
    let id = doc["import"]["id"].as_str().unwrap().to_string();
    let role = id_where(&doc, |p| p["check"] == "title_or_company");
    let bullet = id_where(&doc, |p| p["parent"] == json!(role));
    let rev = rev_of(&ws.profile());
    // Only role proposals can be swapped, and only ones in this import.
    let (s, v) = apply(&ws, &id, json!({"accepted": [role, bullet], "swapped": ["p99"], "profile_rev": rev})).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "unknown_proposal");
    let (s, v) = apply(&ws, &id, json!({"accepted": [role, bullet], "swapped": [bullet], "profile_rev": rev})).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "bad_swap");
    assert_eq!(ws.backup_count(), 0);
    // A role with one name only (an empty company) cannot be swapped into an empty title.
    let (_, one) = upload_bytes(&ws, "one.txt", b"Riley Fernsby\nriley.fernsby@example.com\n\nExperience\nKestrel Commons\n2019 - 2020\n\xe2\x80\xa2 Triaged issues for a sample library\n").await;
    let lone = id_where(&one, |p| p["field"] == "role");
    let (s, v) = apply(&ws, one["import"]["id"].as_str().unwrap(), json!({"accepted": [lone], "swapped": [lone], "profile_rev": rev})).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "bad_swap");
    let (s, v) = apply(&ws, &id, json!({"accepted": [role, bullet], "swapped": [role], "profile_rev": rev})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!((p.experience[0].title.as_str(), p.experience[0].company.as_str(), p.experience[0].location.as_str()), ("Kestrel Commons", "Open Source Program", "Remote"));
}

#[tokio::test]
async fn a_typed_headline_and_a_headline_proposal_conflict() {
    let ws = signed_blank().await;
    let (_, doc) = upload_fixture(&ws, "pdf-layout-resume.txt").await;
    let id = doc["import"]["id"].as_str().unwrap().to_string();
    let headline = id_where(&doc, |p| p["section"] == "headline");
    let (s, v) = apply(&ws, &id, json!({"accepted": [headline], "profile_rev": rev_of(&ws.profile()), "sources": {"basics": {"headline": "Data Analyst"}}})).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "duplicate_field");
    assert_eq!(v["field"], "basics.headline");
}

// ------------------------------------------------------------------ left-1 part 2: projects and certifications, applied

#[tokio::test]
async fn projects_with_their_bullets_and_certifications_are_written_to_the_profile() {
    let ws = signed_blank().await;
    let (s, doc) = upload_fixture(&ws, "edge-cases-resume.txt").await;
    assert_eq!(s, StatusCode::CREATED, "{doc}");
    let id = doc["import"]["id"].as_str().unwrap().to_string();
    let tide = id_where(&doc, |p| p["field"] == "project" && p["fields"]["name"] == "Tide Tracker");
    let tide_bullets: Vec<String> = doc["proposals"].as_array().unwrap().iter().filter(|p| p["parent"] == json!(tide)).map(|p| p["id"].as_str().unwrap().to_string()).collect();
    assert_eq!(tide_bullets.len(), 2, "{doc:#}");
    let ledger = id_where(&doc, |p| p["field"] == "project" && p["fields"]["name"] == "Ledger Lite");
    let certs: Vec<String> = doc["proposals"].as_array().unwrap().iter().filter(|p| p["field"] == "certification").map(|p| p["id"].as_str().unwrap().to_string()).collect();
    assert_eq!(certs.len(), 2);
    // A project bullet needs its project.
    let (s, v) = apply(&ws, &id, json!({"accepted": [tide_bullets[0]], "profile_rev": rev_of(&ws.profile())})).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "bullet_without_role");
    // A new project needs a bullet, as a role does.
    let (s, v) = apply(&ws, &id, json!({"accepted": [ledger], "profile_rev": rev_of(&ws.profile())})).await;
    assert_error(s, &v, StatusCode::BAD_REQUEST, "role_without_bullets");
    assert_eq!(v["field"], json!(ledger));
    let mut accepted = vec![tide.clone()];
    accepted.extend(tide_bullets.iter().cloned());
    accepted.extend(certs.iter().cloned());
    let (s, v) = apply(&ws, &id, json!({"accepted": accepted, "profile_rev": rev_of(&ws.profile())})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["applied"]["projects"].as_u64(), v["applied"]["bullets"].as_u64(), v["applied"]["certifications"].as_u64()), (Some(1), Some(2), Some(2)), "{v}");
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!(p.projects.len(), 1);
    let t = &p.projects[0];
    assert_eq!((t.name.as_str(), t.stack.as_str(), t.dates.as_str(), t.link.as_deref()), ("Tide Tracker", "", "2023", Some("https://github.com/morgan-quill-demo/tide-tracker")));
    assert_eq!(t.bullets, vec!["A sample tide chart app built with Svelte and SQLite".to_string(), "Works offline on a phone".to_string()]);
    assert_eq!(p.certifications.as_deref(), Some("Certified Kubernetes Administrator (2023) | AWS Certified Developer – Associate (2022)"));
    // Read again: all of it is already there, and a new bullet can join the existing project.
    let (_, doc) = call(&ws.app, req(Method::GET, &format!("/api/profile/imports/{id}"), None)).await;
    let status = |pid: &str| doc["proposals"].as_array().unwrap().iter().find(|p| p["id"] == pid).unwrap()["status"].clone();
    assert_eq!(status(&tide), "same");
    assert!(certs.iter().all(|c| status(c) == "same"));
    let profile = Profile::load(&ws.profile()).unwrap();
    let mut raw = std::fs::read_to_string(ws.profile()).unwrap();
    raw = raw.replacen("  \"Works offline on a phone\",\n", "", 1).replacen(", \"Works offline on a phone\"", "", 1);
    std::fs::write(ws.profile(), &raw).unwrap();
    assert_eq!(Profile::load(&ws.profile()).unwrap().projects[0].bullets.len(), profile.projects[0].bullets.len() - 1, "{raw}");
    let (_, doc) = call(&ws.app, req(Method::GET, &format!("/api/profile/imports/{id}"), None)).await;
    let offline = id_where(&doc, |p| p["value"] == "Works offline on a phone");
    let (s, v) = apply(&ws, &id, json!({"accepted": [offline], "profile_rev": rev_of(&ws.profile())})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!(p.projects[0].bullets.last().map(String::as_str), Some("Works offline on a phone"));
}

#[tokio::test]
async fn a_blocked_new_project_blocks_its_bullets() {
    let ws = signed_blank().await;
    let (s, doc) = upload_fixture(&ws, "edge-cases-resume.txt").await;
    assert_eq!(s, StatusCode::CREATED, "{doc}");
    let id = doc["import"]["id"].as_str().unwrap().to_string();
    let ledger = id_where(&doc, |p| p["field"] == "project" && p["fields"]["name"] == "Ledger Lite");
    let bullet = id_where(&doc, |p| p["parent"] == json!(ledger));
    let tide = id_where(&doc, |p| p["field"] == "project" && p["fields"]["name"] == "Tide Tracker");
    let tide_bullet = id_where(&doc, |p| p["parent"] == json!(tide));
    let path = sources_dir(&ws).join(&id).join("import.json");
    let raw = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, raw.replacen("\"Rust, SQLite\"", "\"Kotlin, Postgres\"", 1)).unwrap();
    let (s, v) = apply(&ws, &id, json!({"accepted": [ledger, bullet, tide, tide_bullet], "profile_rev": rev_of(&ws.profile())})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let skipped: Vec<(&str, &str)> = v["skipped"].as_array().unwrap().iter().map(|k| (k["id"].as_str().unwrap(), k["code"].as_str().unwrap())).collect();
    assert_eq!(skipped, vec![(ledger.as_str(), "guard_blocked"), (bullet.as_str(), "guard_blocked")]);
    let p = Profile::load(&ws.profile()).unwrap();
    assert_eq!(p.projects.iter().map(|q| q.name.as_str()).collect::<Vec<_>>(), vec!["Tide Tracker"]);
    assert!(!std::fs::read_to_string(ws.profile()).unwrap().contains("double-entry"));
}
