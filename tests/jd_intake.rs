//! jd-cleaning at the intakes: a fetched link and a pasted JD are cleaned before they are saved, the
//! original and the sidecar are kept beside them, a job hosted on an ATS is named after the real
//! company, a rebuild keeps the stored JD, `GET /api/applications/{id}/jd`, the `clean-jd` CLI and
//! the section-aware keyword analysis. Fictional fixtures only.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::engine::{Output, Report, TailorOpts};
use resume::server::{router, AppConfig, AppState};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

const RAW: &str = "Trending\nUI Developer\nAbout Northwind Labs\nAt Northwind Labs, we pioneer developer tools.\nWe are looking for a UI Developer to build our React apps.\nKey Responsibilities\n· Build React components\n· Ship accessible UIs\nRequired Skills\n• TypeScript\nNorthwind Labs is an equal opportunity employer and does not discriminate on the basis of veteran status.\nEnterprise Services\nPune, India\nHybrid (Pune, Maharashtra, IN)\nShare on:";

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    root: PathBuf,
    seen: Arc<Mutex<Vec<String>>>,
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let out_dir = root.join("output");
    let out2 = out_dir.clone();
    let seen = Arc::new(Mutex::new(vec![]));
    let seen2 = seen.clone();
    let builder: resume::server::Builder = Arc::new(move |jd: &str, opts: &TailorOpts, _log: &mut dyn FnMut(String)| {
        seen2.lock().unwrap().push(jd.to_string());
        let stem = format!("Jordan-{}-Resume", resume::engine::slugify(&opts.job));
        std::fs::create_dir_all(&out2)?;
        let pdf = out2.join(format!("{stem}.pdf"));
        std::fs::write(&pdf, b"%PDF-1.4 fake")?;
        let tex = out2.join(format!("{stem}.tex"));
        std::fs::write(&tex, "x")?;
        let report_txt = out2.join(format!("{stem}.ats.txt"));
        std::fs::write(&report_txt, "report")?;
        Ok(Output { stem, pdf, tex, report_txt, report: Report { match_pct: 80.0, pages: 1, ..Default::default() } })
    });
    let analyzer: resume::server::Analyzer = Arc::new(|_jd: &str| Ok(Report::default()));
    let fetcher: resume::server::Fetcher = Arc::new(|url: &str, _log: &mut dyn FnMut(String)| {
        let posting = resume::fetch::JobPosting {
            title: Some("UI Developer".into()),
            company: Some("Rippling".into()),
            text: RAW.into(),
            url: url.to_string(),
            strategy: resume::fetch::Strategy::Readable,
        };
        Ok((posting, resume::evals::Quality { score: 0.9, pass: true, checks: vec![] }))
    });
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&root.join("data")).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir,
        builder,
        analyzer,
        fetcher,
    };
    let state = AppState::new(cfg).unwrap();
    // The editor's rebuild route (a rebuild of a stored JD).
    let data = root.join("data");
    std::fs::copy(fixtures().join("apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let mut paths = resume::engine::Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.jobs = root.join("jobs");
    paths.out = root.join("output");
    state
        .enable_editor(resume::server::EditorConfig { paths, backups: data.join("profile.backups"), assistant: None, claude_bin: None })
        .unwrap();
    let app = router(state);
    Ws { _dir: dir, app, root, seen }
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

async fn json_of(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let b = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

async fn run(app: &Router, body: Value) -> Value {
    let (s, v) = json_of(app, req(Method::POST, "/api/runs", Some(body))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let id = v["run_id"].as_str().unwrap().to_string();
    for _ in 0..300 {
        let (_, v) = json_of(app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if v["status"] != "running" && v["status"] != "queued" {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("run never finished");
}

#[tokio::test]
async fn a_fetched_link_is_cleaned_named_after_the_real_company_and_its_original_kept() {
    let ws = workspace();
    let v = run(&ws.app, json!({"url": "https://ats.rippling.com/northwind/jobs/1"})).await;
    assert_eq!(v["status"], "done", "{v}");
    assert_eq!(v["app_id"], "ui-developer-northwind-labs");
    let saved = std::fs::read_to_string(ws.root.join("jobs/UI-Developer-Northwind-Labs.txt")).unwrap();
    assert!(!saved.contains("Share on:") && !saved.contains("Trending") && !saved.contains("Pune, India"), "{saved}");
    assert!(saved.contains("- Build React components"));
    assert_eq!(ws.seen.lock().unwrap()[0], saved, "the build reads the cleaned JD");
    let raw = std::fs::read_to_string(ws.root.join("jobs/.raw/UI-Developer-Northwind-Labs.txt")).unwrap();
    assert_eq!(raw, RAW);
    assert!(ws.root.join("jobs/.raw/UI-Developer-Northwind-Labs.json").exists());

    let (s, jd) = json_of(&ws.app, req(Method::GET, "/api/applications/ui-developer-northwind-labs/jd", None)).await;
    assert_eq!(s, StatusCode::OK, "{jd}");
    assert_eq!(jd["text"], saved);
    assert_eq!(jd["original"], RAW);
    let removed: Vec<String> = jd["removed"].as_array().unwrap().iter().map(|r| r["line"].as_str().unwrap().to_string()).collect();
    assert!(removed.contains(&"Share on:".to_string()), "{removed:?}");
    assert_eq!(jd["meta"]["company"], "Northwind Labs");
    assert_eq!(jd["meta"]["workplace"], "hybrid");
    assert!(jd["sections"].as_array().unwrap().iter().any(|s| s["kind"] == "legal"));
}

#[tokio::test]
async fn a_pasted_jd_is_cleaned_and_named_from_its_metadata_when_unnamed() {
    let ws = workspace();
    let v = run(&ws.app, json!({"jd": RAW})).await;
    assert_eq!(v["status"], "done", "{v}");
    assert_eq!(v["app_id"], "ui-developer-northwind-labs");
    let saved = std::fs::read_to_string(ws.root.join("jobs/UI-Developer-Northwind-Labs.txt")).unwrap();
    assert!(!saved.contains("Share on:"));
    assert!(ws.root.join("jobs/.raw/UI-Developer-Northwind-Labs.txt").exists());
}

#[tokio::test]
async fn a_named_pasted_jd_keeps_its_name() {
    let ws = workspace();
    let v = run(&ws.app, json!({"jd": RAW, "job": "My Pick"})).await;
    assert_eq!(v["app_id"], "my-pick");
}

#[tokio::test]
async fn a_rebuild_keeps_the_stored_jd_as_it_is() {
    let ws = workspace();
    // An older mission whose JD was saved before cleaning existed.
    let v = run(&ws.app, json!({"jd": "React engineer wanted\nShare on:\nApply now", "job": "Old Job"})).await;
    assert_eq!(v["status"], "done", "{v}");
    let file = ws.root.join("jobs/Old-Job.txt");
    std::fs::write(&file, "React engineer wanted\nShare on:").unwrap();
    let (st, r) = json_of(&ws.app, req(Method::POST, "/api/applications/old-job/rebuild", None)).await;
    assert!(st.is_success(), "{r}");
    let id = r["run_id"].as_str().unwrap().to_string();
    let mut done = false;
    for _ in 0..300 {
        let (_, v) = json_of(&ws.app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if v["status"] == "done" || v["status"] == "failed" {
            assert_eq!(v["status"], "done", "{v}");
            done = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(done, "the rebuild finished");
    assert_eq!(ws.seen.lock().unwrap().last().unwrap(), "React engineer wanted\nShare on:", "the rebuild reads the stored JD as it is");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "React engineer wanted\nShare on:");
}

#[tokio::test]
async fn the_jd_view_of_an_uncleaned_mission_has_no_original() {
    let ws = workspace();
    run(&ws.app, json!({"jd": "React engineer wanted", "job": "Plain Job"})).await;
    let (s, jd) = json_of(&ws.app, req(Method::GET, "/api/applications/plain-job/jd", None)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(jd["text"], "React engineer wanted");
    assert!(jd["original"].is_null());
    assert_eq!(jd["removed"], json!([]));
    let (s, _) = json_of(&ws.app, req(Method::GET, "/api/applications/nope/jd", None)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

// ------------------------------------------------------------------ CLI

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn resume() -> std::process::Command {
    let f = fixtures();
    let mut c = std::process::Command::new(env!("CARGO_BIN_EXE_resume"));
    c.arg("--profile").arg(f.join("profile.toml")).arg("--lexicon").arg(f.join("lexicon.txt"));
    c
}

#[test]
fn clean_jd_is_a_dry_run_unless_write() {
    let dir = tempfile::tempdir().unwrap();
    let f = dir.path().join("Rippling-Recruiting-UI-Developer.txt");
    std::fs::write(&f, RAW).unwrap();
    let out = resume().arg("clean-jd").arg("--jd").arg(&f).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let s = String::from_utf8_lossy(&out.stdout);
    assert!(s.contains("lines removed"), "{s}");
    assert!(s.contains("- Share on:"), "{s}");
    assert!(s.contains("Company: Northwind Labs"), "{s}");
    assert!(s.contains("dry run"), "{s}");
    assert_eq!(std::fs::read_to_string(&f).unwrap(), RAW, "unchanged without --write");

    let out = resume().arg("clean-jd").arg("--jd").arg(&f).arg("--write").output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let now = std::fs::read_to_string(&f).unwrap();
    assert!(!now.contains("Share on:"));
    assert_eq!(std::fs::read_to_string(dir.path().join(".raw/Rippling-Recruiting-UI-Developer.txt")).unwrap(), RAW);
}

// ------------------------------------------------------------------ analysis

#[test]
fn the_keyword_analysis_ignores_boilerplate_sections() {
    let lex = resume::keywords::Lexicon::load(&fixtures().join("lexicon.txt"), &[]).unwrap();
    let jd = "About the role\nYou will build React apps.\nRequirements\n- TypeScript\nBenefits\n- Mentorship budget and GraphQL conference passes\nPrivacy Notice\nWe protect your privacy; see our Kubernetes-hosted portal.";
    let names = |a: &resume::keywords::JdAnalysis| a.terms.iter().map(|t| lex.terms[t.term].canonical.clone()).collect::<Vec<_>>();
    let all = names(&resume::keywords::JdAnalysis::new(jd, &lex));
    assert!(all.contains(&"GraphQL".to_string()), "{all:?}");
    let focused = names(&resume::keywords::JdAnalysis::for_jd(jd, &lex));
    assert!(focused.contains(&"React".to_string()) && focused.contains(&"TypeScript".to_string()), "{focused:?}");
    for gone in ["GraphQL", "Kubernetes", "mentoring"] {
        assert!(!focused.contains(&gone.to_string()), "{gone} in {focused:?}");
    }
    // The company preamble is read at half weight: a domain term there counts, below the role's.
    let jd2 = "About Contoso\nContoso runs payments on Kubernetes.\nRequirements\n- TypeScript\nPrivacy Notice\nWe protect your privacy with GraphQL tooling.";
    let a = resume::keywords::JdAnalysis::for_jd(jd2, &lex);
    let weight = |name: &str| a.terms.iter().find(|t| lex.terms[t.term].canonical == name).map(|t| t.weight);
    assert_eq!(weight("Kubernetes"), Some(0.5));
    assert_eq!(weight("TypeScript"), Some(1.0));
    assert_eq!(weight("GraphQL"), None);
    // A JD whose role text has no known keyword falls back to the whole text.
    let only_benefits = "About the role\nGreat place.\nBenefits\n- React workshops";
    assert!(names(&resume::keywords::JdAnalysis::for_jd(only_benefits, &lex)).contains(&"React".to_string()));
}
