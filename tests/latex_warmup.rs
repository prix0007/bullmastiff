//! LaTeX warm-up and the PDF engine status (desktop-first-run task 5.1, design D7), with a fake
//! tectonic: a shell script that prints tectonic's "downloading" lines, writes files into
//! `$TECTONIC_CACHE_DIR`, sleeps, and then writes the PDF and `.aux` a build reads. Nothing here
//! downloads anything.
#![cfg(unix)]

use resume::latex_warmup::{LatexState, Warmup, WarmupConfig, FIRST_TIME, MISSING, OFFLINE};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// What the fake tectonic does.
struct Fake {
    /// "downloading" lines to print (one file each into the cache).
    files: u32,
    /// Seconds to sleep after each line.
    pause: &'static str,
    /// Seconds to sleep before finishing.
    tail: &'static str,
    /// Extra stderr text and the exit code.
    stderr: &'static str,
    exit: i32,
}

impl Default for Fake {
    fn default() -> Self {
        Fake { files: 4, pause: "0.05", tail: "0", stderr: "", exit: 0 }
    }
}

fn fake_tectonic(dir: &Path, f: Fake) -> PathBuf {
    let path = dir.join("tectonic");
    let script = format!(
        r#"#!/bin/sh
echo run >> "{runs}"
printf '%s' "$TECTONIC_CACHE_DIR" > "{seen}"
for last; do :; done
i=0
while [ $i -lt {files} ]; do
  i=$((i+1))
  echo "note: downloading file$i.sty" >&2
  if [ -n "$TECTONIC_CACHE_DIR" ]; then mkdir -p "$TECTONIC_CACHE_DIR" && echo bundle-data-$i > "$TECTONIC_CACHE_DIR/file$i.sty"; fi
  sleep {pause}
done
sleep {tail}
if [ -n "{stderr}" ]; then echo "{stderr}" >&2; fi
if [ {exit} -ne 0 ]; then exit {exit}; fi
base=$(basename "$last" .tex)
echo '%PDF-1.4 fake' > "$base.pdf"
printf '\\resumepages{{1}}\n' > "$base.aux"
exit 0
"#,
        runs = dir.join("runs.log").display(),
        seen = dir.join("cache-dir.txt").display(),
        files = f.files,
        pause = f.pause,
        tail = f.tail,
        stderr = f.stderr,
        exit = f.exit,
    );
    std::fs::write(&path, script).unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

fn runs(dir: &Path) -> usize {
    std::fs::read_to_string(dir.join("runs.log")).map(|s| s.lines().count()).unwrap_or(0)
}

struct Ws {
    dir: tempfile::TempDir,
    w: Arc<Warmup>,
}

impl Ws {
    fn cache(&self) -> PathBuf {
        self.dir.path().join("cache")
    }
    fn bin(&self) -> PathBuf {
        self.dir.path().join("bin")
    }
}

fn ws(f: Fake) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let tectonic = fake_tectonic(&bin, f);
    let w = Warmup::new(WarmupConfig { cache_root: Some(dir.path().join("cache")), tectonic: Some(tectonic), legacy_cache: None, env_cache: None });
    Ws { dir, w }
}

fn until(what: &str, secs: u64, mut ok: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(secs);
    while !ok() {
        assert!(Instant::now() < end, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_new_install_is_idle_until_the_warm_up_runs() {
    let ws = ws(Fake::default());
    let s = ws.w.status();
    assert_eq!(s.state, LatexState::Idle, "{s:?}");
    assert_eq!(ws.w.cache_dir(), Some(ws.cache().join("tectonic")), "a new data folder gets its own tectonic cache");
}

#[test]
fn the_warm_up_reports_downloading_with_progress_then_ready() {
    let ws = ws(Fake { files: 5, pause: "0.15", ..Fake::default() });
    let first = ws.w.start();
    assert_eq!(first.state, LatexState::Downloading, "{first:?}");
    until("progress", 10, || {
        let s = ws.w.status();
        s.state == LatexState::Downloading && s.files >= 2
    });
    let mid = ws.w.status();
    assert!(mid.total >= mid.files && mid.total > 0, "a total to measure against: {mid:?}");
    assert!(mid.bytes > 0, "the cache is growing: {mid:?}");
    until("ready", 10, || ws.w.status().state == LatexState::Ready);
    let done = ws.w.status();
    assert_eq!(done.files, 5, "{done:?}");
    assert!(done.message.is_none(), "{done:?}");
    assert_eq!(std::fs::read_to_string(ws.bin().join("cache-dir.txt")).unwrap(), ws.cache().join("tectonic").display().to_string(), "TECTONIC_CACHE_DIR=<cache>/tectonic");
    assert!(ws.cache().join("tectonic/file5.sty").is_file());
    // A restart remembers it: the same data folder opens ready.
    let again = Warmup::new(WarmupConfig { cache_root: Some(ws.cache()), tectonic: Some(ws.bin().join("tectonic")), legacy_cache: None, env_cache: None });
    assert_eq!(again.status().state, LatexState::Ready);
}

#[test]
fn a_second_start_joins_the_running_job() {
    let ws = ws(Fake { files: 3, pause: "0.1", ..Fake::default() });
    ws.w.start();
    let second = ws.w.start();
    assert_eq!(second.state, LatexState::Downloading);
    until("ready", 10, || ws.w.status().state == LatexState::Ready);
    assert_eq!(runs(&ws.bin()), 1, "one tectonic run for both starts");
    // Starting when ready does nothing.
    assert_eq!(ws.w.start().state, LatexState::Ready);
    assert_eq!(runs(&ws.bin()), 1);
}

#[test]
fn cancel_stops_the_job_and_keeps_the_partial_cache() {
    let ws = ws(Fake { files: 2, pause: "0.05", tail: "30", ..Fake::default() });
    ws.w.start();
    until("the first files", 10, || ws.w.status().files >= 2);
    assert!(ws.w.cancel(), "a running job is cancelled");
    until("stopped", 5, || ws.w.status().state != LatexState::Downloading);
    let s = ws.w.status();
    assert_eq!(s.state, LatexState::Idle, "cancelled is not an error and not ready: {s:?}");
    assert!(ws.cache().join("tectonic/file1.sty").is_file(), "the partial cache is kept");
    assert!(!ws.w.cancel(), "nothing left to cancel");
}

#[test]
fn a_build_during_the_warm_up_waits_and_says_why() {
    let ws = ws(Fake { files: 3, pause: "0.2", ..Fake::default() });
    ws.w.start();
    let build = ws.dir.path().join("build");
    std::fs::create_dir_all(&build).unwrap();
    let tex = build.join("Jordan-Sample-Resume.tex");
    std::fs::write(&tex, "\\documentclass{article}\\begin{document}Jordan Sample\\end{document}").unwrap();
    let mut log = vec![];
    let t = Instant::now();
    let pages = resume::engine::compile_tectonic_with(&ws.w, &tex, &build, &mut |l| log.push(l)).unwrap();
    assert_eq!(pages, 1);
    assert!(log.iter().any(|l| l == FIRST_TIME), "{log:?}");
    assert_eq!(ws.w.status().state, LatexState::Ready, "the build finished after the warm-up");
    assert!(t.elapsed() >= Duration::from_millis(300), "it waited");
    assert_eq!(runs(&ws.bin()), 2, "the warm-up, then the build");
    // With the engine ready, a build says nothing about it.
    let mut log = vec![];
    resume::engine::compile_tectonic_with(&ws.w, &tex, &build, &mut |l| log.push(l)).unwrap();
    assert!(!log.iter().any(|l| l == FIRST_TIME), "{log:?}");
}

const OFFLINE_STDERR: &str = "error: failed to fetch https://relay.fullyjustified.net/default_bundle_v33.tar: error sending request: dns error: failed to lookup address information: nodename nor servname provided, or not known";

#[test]
fn offline_gives_the_offline_copy_and_keeps_the_tex() {
    let ws = ws(Fake { files: 1, stderr: OFFLINE_STDERR, exit: 1, ..Fake::default() });
    ws.w.start();
    until("the error", 10, || ws.w.status().state == LatexState::Error);
    let s = ws.w.status();
    assert_eq!(s.code.as_deref(), Some("offline"), "{s:?}");
    assert_eq!(s.message.as_deref(), Some(OFFLINE));
    // A build offline: the same copy, and the LaTeX source stays for Retry.
    let build = ws.dir.path().join("build");
    std::fs::create_dir_all(&build).unwrap();
    let tex = build.join("Jordan-Sample-Resume.tex");
    std::fs::write(&tex, "x").unwrap();
    let err = resume::engine::compile_tectonic_with(&ws.w, &tex, &build, &mut |_| {}).unwrap_err();
    assert!(format!("{err:#}").contains(OFFLINE), "{err:#}");
    assert!(tex.is_file(), "the .tex is kept");
    // Retry starts again.
    assert_eq!(ws.w.start().state, LatexState::Downloading);
}

#[test]
fn a_missing_engine_says_reinstall() {
    let dir = tempfile::tempdir().unwrap();
    let w = Warmup::new(WarmupConfig { cache_root: Some(dir.path().join("cache")), tectonic: Some(dir.path().join("nope/tectonic")), legacy_cache: None, env_cache: None });
    let s = w.status();
    assert_eq!(s.state, LatexState::Missing, "{s:?}");
    assert_eq!(s.message.as_deref(), Some(MISSING));
    assert_eq!(MISSING, "PDF engine missing. Reinstall Bullmastiff.");
    assert_eq!(w.start().state, LatexState::Missing, "nothing to start");
    let tex = dir.path().join("a.tex");
    std::fs::write(&tex, "x").unwrap();
    let err = resume::engine::compile_tectonic_with(&w, &tex, dir.path(), &mut |_| {}).unwrap_err();
    assert_eq!(format!("{err}"), MISSING);
}

/// Owner compatibility: a data folder that predates the change has built resumes with tectonic's
/// own cache. It keeps using it (no second download, no "first time" message) and reads as ready.
#[test]
fn an_existing_tectonic_cache_is_kept_and_reads_as_ready() {
    let dir = tempfile::tempdir().unwrap();
    let legacy = dir.path().join("Library/Caches/Tectonic");
    std::fs::create_dir_all(legacy.join("files")).unwrap();
    std::fs::write(legacy.join("files/article.cls"), "cached").unwrap();
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let tectonic = fake_tectonic(&bin, Fake::default());
    let w = Warmup::new(WarmupConfig { cache_root: Some(dir.path().join("cache")), tectonic: Some(tectonic.clone()), legacy_cache: Some(legacy.clone()), env_cache: None });
    assert_eq!(w.cache_dir(), None, "TECTONIC_CACHE_DIR is left alone");
    assert_eq!(w.status().state, LatexState::Ready);
    assert_eq!(w.start().state, LatexState::Ready, "nothing to warm up");
    assert_eq!(runs(&bin), 0);
    // An empty or missing default cache is a new install.
    let fresh = Warmup::new(WarmupConfig { cache_root: Some(dir.path().join("cache")), tectonic: Some(tectonic.clone()), legacy_cache: Some(dir.path().join("none")), env_cache: None });
    assert_eq!(fresh.cache_dir(), Some(dir.path().join("cache/tectonic")));
    assert_eq!(fresh.status().state, LatexState::Idle);
    // TECTONIC_CACHE_DIR set by the user wins.
    let mine = dir.path().join("mine");
    let env = Warmup::new(WarmupConfig { cache_root: Some(dir.path().join("cache")), tectonic: Some(tectonic), legacy_cache: Some(legacy), env_cache: Some(mine.clone()) });
    assert_eq!(env.cache_dir(), None, "the user's own setting is passed through untouched");
    assert_eq!(env.status().state, LatexState::Idle, "an empty folder of theirs is not ready yet");
}

#[test]
fn the_status_serializes_as_the_tools_status_reports_it() {
    let ws = ws(Fake::default());
    let v = serde_json::to_value(ws.w.status()).unwrap();
    assert_eq!(v["state"], "idle", "{v}");
    for k in ["files", "total", "bytes"] {
        assert!(v[k].is_u64(), "{k}: {v}");
    }
}

/// The routes: `POST /api/tools/latex/warmup` starts (or joins) the job, `DELETE` cancels it, and
/// `GET /api/tools/status` reports `latex` (the HUD polls it every second while downloading).
#[tokio::test]
async fn the_routes_start_join_cancel_and_report_the_warm_up() {
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    let ws = ws(Fake { files: 2, pause: "0.05", tail: "30", ..Fake::default() });
    resume::latex_warmup::install(ws.w.clone());
    let root = ws.dir.path().to_path_buf();
    let cfg = resume::server::AppConfig {
        store: resume::store::import::open_data_dir(&root.join("data")).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let app = resume::server::router(resume::server::AppState::new(cfg).unwrap());
    let call = |m: Method, uri: &'static str| {
        let app = app.clone();
        async move {
            let r = Request::builder().method(m).uri(uri).header(header::HOST, "127.0.0.1:7878").body(Body::empty()).unwrap();
            let res = app.oneshot(r).await.unwrap();
            let s = res.status();
            let b = res.into_body().collect().await.unwrap().to_bytes();
            (s, serde_json::from_slice::<serde_json::Value>(&b).unwrap_or_default())
        }
    };
    let (s, v) = call(Method::GET, "/api/tools/status").await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["latex"]["state"], "idle", "{v}");
    let (s, v) = call(Method::POST, "/api/tools/latex/warmup").await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    assert_eq!(v["state"], "downloading");
    let (_, v) = call(Method::POST, "/api/tools/latex/warmup").await;
    assert_eq!(v["state"], "downloading", "joined");
    until("progress", 10, || ws.w.status().files >= 2);
    let (_, v) = call(Method::GET, "/api/tools/status").await;
    assert_eq!(v["latex"]["state"], "downloading");
    assert!(v["latex"]["files"].as_u64().unwrap() >= 2, "{v}");
    let (s, v) = call(Method::DELETE, "/api/tools/latex/warmup").await;
    assert_eq!(s, StatusCode::OK, "{v}");
    until("stopped", 5, || ws.w.status().state == LatexState::Idle);
    assert_eq!(runs(&ws.bin()), 1);
}
