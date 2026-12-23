//! desktop-security-hardening 7.1 (design D6): external programs run from vetted absolute paths.
//! The override wins, a known install folder comes before `PATH`, and a binary in a group- or
//! world-writable folder, owned by another user, or named by a relative path is refused with
//! `ToolError::Unsafe`. No code outside `tools.rs` spawns a program by bare name, and
//! `GET /api/tools/status` lists every tool with its path and where it came from.
//!
//! The lookup tests use temp trees only; nothing here runs a real tool.
#![cfg(unix)]

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use http_body_util::BodyExt;
use resume::core::tools::{self, Lookup, Source, Tool, ToolError};
use serde_json::Value;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use tower::ServiceExt;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn executable(path: &Path) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, "#!/bin/sh\necho 'fake 1.0'\n").unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn chmod(p: &Path, m: u32) {
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
}

/// The current user: the owner of a file this test just made.
fn me() -> u32 {
    let f = tempfile::NamedTempFile::new().unwrap();
    std::os::unix::fs::MetadataExt::uid(&f.as_file().metadata().unwrap())
}

/// A temp tree with an override folder, a known folder and a PATH folder.
struct Tree {
    dir: tempfile::TempDir,
}

impl Tree {
    fn new() -> Tree {
        let dir = tempfile::tempdir().unwrap();
        for d in ["override", "known", "path", "loose"] {
            std::fs::create_dir_all(dir.path().join(d)).unwrap();
            chmod(&dir.path().join(d), 0o755);
        }
        Tree { dir }
    }
    fn at(&self, rel: &str) -> PathBuf {
        self.dir.path().join(rel)
    }
    fn lookup(&self, override_path: Option<PathBuf>) -> Lookup {
        Lookup {
            override_path,
            exe_dir: None,
            known: vec![self.at("known")],
            path: Some(std::env::join_paths([self.at("loose"), self.at("path")]).unwrap()),
            uid: me(),
            shell: None,
        }
    }
}

#[test]
fn an_override_wins() {
    let t = Tree::new();
    for d in ["override", "known", "path"] {
        executable(&t.at(&format!("{d}/tectonic")));
    }
    let r = tools::resolve_with(Tool::Tectonic, &t.lookup(Some(t.at("override/tectonic")))).unwrap();
    assert_eq!(r.path, t.at("override/tectonic"));
    assert_eq!(r.source, Source::Override);
}

#[test]
fn a_known_folder_is_used_before_path() {
    let t = Tree::new();
    executable(&t.at("known/pdftotext"));
    executable(&t.at("path/pdftotext"));
    let r = tools::resolve_with(Tool::Pdftotext, &t.lookup(None)).unwrap();
    assert_eq!(r.path, t.at("known/pdftotext"));
    assert_eq!(r.source, Source::Known);
    std::fs::remove_file(t.at("known/pdftotext")).unwrap();
    let r = tools::resolve_with(Tool::Pdftotext, &t.lookup(None)).unwrap();
    assert_eq!((r.path, r.source), (t.at("path/pdftotext"), Source::Path));
}

#[test]
fn a_planted_binary_in_a_world_writable_folder_is_never_run() {
    let t = Tree::new();
    // Early on PATH, world-writable: the planted one.
    executable(&t.at("loose/tectonic"));
    chmod(&t.at("loose"), 0o777);
    match tools::resolve_with(Tool::Tectonic, &t.lookup(None)) {
        Err(ToolError::Unsafe { path, .. }) => assert_eq!(path, t.at("loose/tectonic")),
        other => panic!("expected Unsafe, got {other:?}"),
    }
    // A vetted one later on PATH is used instead.
    executable(&t.at("path/tectonic"));
    let r = tools::resolve_with(Tool::Tectonic, &t.lookup(None)).unwrap();
    assert_eq!(r.path, t.at("path/tectonic"));
}

#[test]
fn a_group_or_world_writable_binary_is_refused() {
    let t = Tree::new();
    executable(&t.at("known/tectonic"));
    chmod(&t.at("known/tectonic"), 0o775);
    assert!(matches!(tools::resolve_with(Tool::Tectonic, &t.lookup(None)), Err(ToolError::Unsafe { .. })));
    chmod(&t.at("known/tectonic"), 0o757);
    assert!(matches!(tools::resolve_with(Tool::Tectonic, &t.lookup(None)), Err(ToolError::Unsafe { .. })));
}

#[test]
fn an_unsafe_override_is_refused_not_skipped() {
    let t = Tree::new();
    executable(&t.at("loose/tectonic"));
    executable(&t.at("known/tectonic"));
    chmod(&t.at("loose"), 0o777);
    let r = tools::resolve_with(Tool::Tectonic, &t.lookup(Some(t.at("loose/tectonic"))));
    assert!(matches!(r, Err(ToolError::Unsafe { .. })), "{r:?}");
}

#[test]
fn a_binary_owned_by_another_user_is_refused() {
    let t = Tree::new();
    executable(&t.at("known/tectonic"));
    let mut l = t.lookup(None);
    // Files in the tree belong to the current user; pretend to be someone else (not root).
    l.uid = me() + 4242;
    match tools::resolve_with(Tool::Tectonic, &l) {
        Err(ToolError::Unsafe { reason, .. }) => assert!(reason.contains("owned"), "{reason}"),
        other => panic!("expected Unsafe, got {other:?}"),
    }
}

#[test]
fn a_relative_override_is_refused_and_relative_path_entries_are_skipped() {
    let t = Tree::new();
    let r = tools::resolve_with(Tool::Tectonic, &t.lookup(Some(PathBuf::from("bin/tectonic"))));
    assert!(matches!(r, Err(ToolError::Unsafe { .. })), "{r:?}");
    let mut l = t.lookup(None);
    l.path = Some(std::env::join_paths([PathBuf::from("."), PathBuf::from("rel/bin")]).unwrap());
    assert!(matches!(tools::resolve_with(Tool::Tectonic, &l), Err(ToolError::Missing(Tool::Tectonic))));
}

#[test]
fn a_missing_override_is_missing_not_a_path_lookup() {
    let t = Tree::new();
    executable(&t.at("path/claude"));
    let r = tools::resolve_with(Tool::Claude, &t.lookup(Some(t.at("override/nope"))));
    assert!(matches!(r, Err(ToolError::Missing(Tool::Claude))), "{r:?}");
}

#[test]
fn system_tools_come_only_from_usr_bin() {
    for tool in [Tool::Osascript, Tool::Open] {
        let l = Lookup::from_env(tool);
        assert_eq!(l.known, vec![PathBuf::from("/usr/bin")], "{tool:?}");
        assert!(l.path.is_none(), "{tool:?} never looks at PATH");
        assert!(l.override_path.is_none(), "{tool:?} has no override");
    }
}

#[test]
fn every_tool_has_a_name_and_the_documented_override() {
    assert_eq!(Tool::ALL.len(), 5);
    let names: Vec<&str> = Tool::ALL.iter().map(|t| t.name()).collect();
    assert_eq!(names, ["tectonic", "pdftotext", "claude", "osascript", "open"]);
    assert_eq!(Tool::Tectonic.env_override(), Some("RESUME_TECTONIC"));
    assert_eq!(Tool::Pdftotext.env_override(), Some("RESUME_PDFTOTEXT"));
    assert_eq!(Tool::Claude.env_override(), Some("RESUME_CLAUDE_BIN"));
    assert_eq!(Tool::Osascript.env_override(), None);
}

/// Every `.rs` file under `dir`.
fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            rust_files(&p, out);
        } else if p.extension().is_some_and(|x| x == "rs") {
            out.push(p);
        }
    }
}

#[test]
fn no_bare_name_spawn_outside_tools_rs() {
    let mut files = vec![];
    rust_files(&root().join("src"), &mut files);
    let tools_rs = root().join("src/core/tools.rs");
    let mut hits = vec![];
    for f in files.iter().filter(|f| **f != tools_rs) {
        let src = std::fs::read_to_string(f).unwrap();
        for (i, line) in src.lines().enumerate() {
            let mut rest = line;
            while let Some(at) = rest.find("Command::new(\"") {
                let arg = &rest[at + "Command::new(\"".len()..];
                if !arg.starts_with('/') {
                    hits.push(format!("{}:{}: {}", f.strip_prefix(root()).unwrap().display(), i + 1, line.trim()));
                }
                rest = arg;
            }
        }
    }
    assert!(hits.is_empty(), "bare-name spawns outside tools.rs:\n{}", hits.join("\n"));
}

// ------------------------------------------------------------------ the status route

fn app() -> (tempfile::TempDir, axum::Router) {
    let dir = tempfile::tempdir().unwrap();
    let f = root().join("tests/fixtures");
    let data = dir.path().join("data");
    std::fs::create_dir_all(&data).unwrap();
    let paths = resume::engine::Paths {
        root: dir.path().to_path_buf(),
        profile: f.join("profile.toml"),
        lexicon: f.join("lexicon.txt"),
        preamble: root().join("templates/preamble.tex"),
        out: dir.path().join("output"),
        jobs: dir.path().join("jobs"),
        overrides: None,
    };
    let store = resume::store::import::open_data_dir(&data).unwrap().store;
    let state = resume::server::AppState::new(resume::server::AppConfig::with_engine(paths, store)).unwrap();
    (dir, resume::server::router(state))
}

async fn call(app: &axum::Router, method: Method, uri: &str) -> (StatusCode, Value) {
    let req = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:9180").body(Body::empty()).unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn check_status_shape(v: &Value) {
    let list = v["tools"].as_array().unwrap_or_else(|| panic!("{v}"));
    let names: Vec<&str> = list.iter().map(|t| t["tool"].as_str().unwrap()).collect();
    assert_eq!(names, ["tectonic", "pdftotext", "claude", "osascript", "open"], "{v}");
    for t in list {
        let status = t["status"].as_str().unwrap();
        assert!(["found", "missing", "unsafe"].contains(&status), "{t}");
        assert!(t["label"].as_str().is_some_and(|l| !l.is_empty()), "{t}");
        if status == "found" {
            assert!(Path::new(t["path"].as_str().unwrap()).is_absolute(), "{t}");
            assert!(["override", "bundled", "known", "path"].contains(&t["source"].as_str().unwrap()), "{t}");
        } else {
            assert!(t["source"].is_null(), "{t}");
            assert!(t["detail"].as_str().is_some_and(|d| !d.is_empty()), "{t}");
        }
    }
}

#[tokio::test]
async fn status_lists_each_tool_with_its_path_and_source() {
    let (_dir, app) = app();
    let (s, v) = call(&app, Method::GET, "/api/tools/status").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    check_status_shape(&v);
}

#[tokio::test]
async fn rescan_answers_the_fresh_status() {
    let (_dir, app) = app();
    let (s, v) = call(&app, Method::POST, "/api/tools/rescan").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    check_status_shape(&v);
}

#[test]
fn status_reports_a_version_only_when_the_output_looks_like_one() {
    let t = Tree::new();
    let bin = t.at("known/tectonic");
    std::fs::write(&bin, "#!/bin/sh\necho '{\"is_error\":false,\"reply\":\"hi 1.2\"}'\n").unwrap();
    chmod(&bin, 0o755);
    assert_eq!(tools::version_of(Tool::Tectonic, &bin), None, "JSON from a fake is not a version");
    std::fs::write(&bin, "#!/bin/sh\necho 'Tectonic 0.17.0'\n").unwrap();
    assert_eq!(tools::version_of(Tool::Tectonic, &bin).as_deref(), Some("Tectonic 0.17.0"));
}

/// macOS's admin-group exception covers folders only (Homebrew's `drwxrwxr-x user:admin`). A
/// group-writable program file is refused even when its group is admin. Skipped when this user
/// cannot give a file the admin group.
#[cfg(target_os = "macos")]
#[test]
fn the_admin_group_exception_is_for_folders_not_programs() {
    const ADMIN: u32 = 80;
    let t = Tree::new();
    let bin = t.at("known/tectonic");
    executable(&bin);
    if std::os::unix::fs::chown(&bin, None, Some(ADMIN)).is_err() || std::os::unix::fs::chown(t.at("known"), None, Some(ADMIN)).is_err() {
        eprintln!("skipped: this user is not in the admin group");
        return;
    }
    // An admin-group-writable folder (Homebrew's layout) is accepted.
    chmod(&t.at("known"), 0o775);
    let r = tools::resolve_with(Tool::Tectonic, &t.lookup(None)).unwrap();
    assert_eq!(r.path, bin);
    // An admin-group-writable program is not.
    chmod(&bin, 0o775);
    match tools::resolve_with(Tool::Tectonic, &t.lookup(None)) {
        Err(ToolError::Unsafe { path, reason, .. }) => {
            assert_eq!(path, bin);
            assert!(reason.contains("program"), "{reason}");
        }
        other => panic!("expected Unsafe, got {other:?}"),
    }
}

// ------------------------------------------------------------------ the PDF text reader (desktop-core-portable 7)

async fn call_json(app: &axum::Router, method: Method, uri: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::HOST, "127.0.0.1:9180")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn check_pdf_text_shape(v: &Value) {
    assert!(["auto", "pdfium", "pdftotext"].contains(&v["setting"].as_str().unwrap_or_default()), "{v}");
    let names: Vec<&str> = v["backends"].as_array().unwrap_or_else(|| panic!("{v}")).iter().map(|b| b["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["pdftotext", "pdfium"], "{v}");
    for b in v["backends"].as_array().unwrap() {
        assert!(["found", "missing", "unsafe"].contains(&b["status"].as_str().unwrap()), "{b}");
        assert!(b["label"].as_str().is_some_and(|l| !l.is_empty()), "{b}");
    }
    match v["active"].as_str() {
        Some(a) => {
            assert!(["pdfium", "pdftotext"].contains(&a), "{v}");
            assert!(v["message"].is_null(), "{v}");
        }
        None => assert_eq!(v["message"], resume::core::pdf_text::MISSING_MESSAGE, "{v}"),
    }
}

/// One test, so the process-wide choice it changes is put back before anything else reads it.
#[tokio::test]
async fn the_pdf_text_reader_setting_is_shown_saved_and_checked() {
    let (_dir, app) = app();
    let (s, v) = call(&app, Method::GET, "/api/tools/pdf-text").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    check_pdf_text_shape(&v);
    assert_eq!(v["setting"], "auto", "{v}");

    let (s, v) = call_json(&app, Method::PUT, "/api/tools/pdf-text", serde_json::json!({ "backend": "poppler" })).await;
    assert!(s == StatusCode::BAD_REQUEST || s == StatusCode::UNPROCESSABLE_ENTITY, "{s} {v}");

    let (s, v) = call_json(&app, Method::PUT, "/api/tools/pdf-text", serde_json::json!({ "backend": "pdftotext" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    check_pdf_text_shape(&v);
    assert_eq!(v["setting"], "pdftotext");
    assert_eq!(resume::core::pdf_text::preference(), resume::core::pdf_text::Backend::Pdftotext);
    let (_, v) = call(&app, Method::GET, "/api/tools/pdf-text").await;
    assert_eq!(v["setting"], "pdftotext", "saved: {v}");

    let (s, v) = call_json(&app, Method::PUT, "/api/tools/pdf-text", serde_json::json!({ "backend": "auto" })).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["setting"], "auto");
}
