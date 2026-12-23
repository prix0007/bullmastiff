//! summary-follows-title D3 over HTTP: with AI on, the server asks the background model once
//! (`Purpose::SummaryFit`) to polish the swapped summary toward the title, before the build. The
//! answer is printed only when it passes the improve fact guard and the allow-list (only the summary's own words after the opening),
//! starts with the swapped opening, is 60-140% of its length and adds no unsupported rank; else the
//! swapped summary is printed and the report says why. A used answer is cached in the report
//! (`summary_fit`, keyed by summary, role and JD), so a rebuild makes no call. AI off, a failed
//! call or the usage limit never fail the build.
//!
//! Real builds (tectonic), a scripted fake provider. Every person and company here is fictional.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::fake::Scripted;
use resume::ai::{Provider, Purpose};
use resume::editor_api::EditorConfig;
use resume::engine::{Paths, TailorOpts};
use resume::server::{router, AppConfig, AppState};
use resume::store::SharedStore;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tower::ServiceExt;

const ROLE: &str = "Frontend Web Development Senior Engineer";
const SUMMARY: &str = "Frontend-focused software engineer with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js on top of SQL and dbt models. Owns Ledgerline dashboards end to end.";
const SWAPPED: &str = "Frontend Web Development Senior Engineer with five years of delivering customer websites. Builds dashboards in React, TypeScript and D3.js on top of SQL and dbt models. Owns Ledgerline dashboards end to end.";
/// An honest rewrite: the swapped opening, then only the summary's own words (reordered and
/// merged), about the same length.
const HONEST: &str = "Frontend Web Development Senior Engineer with five years of delivering customer websites. Owns Ledgerline dashboards end to end and builds dashboards in React, TypeScript and D3.js on top of SQL and dbt models.";

fn jd() -> String {
    let filler = "You will collaborate with product and design on accessible interfaces. ".repeat(40);
    format!(
        "{ROLE}\nAbout Quillfeather Labs\nWe build analytics tools.\nWe are looking for a {ROLE} to own our React and TypeScript frontends.\nRequired Skills\n- React\n- TypeScript\n- JavaScript\n- CSS\nQuestions: write to jordan.sample@example.com or call +1 555 0100.\n{filler}\nSECRET-TAIL-MARKER"
    )
}

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// The fixture profile (Jordan Sample) with one summary.
fn write_profile(dir: &Path) -> PathBuf {
    let raw = std::fs::read_to_string(fixtures().join("profile.toml")).unwrap();
    let (start, end) = (raw.find("[[summaries]]").unwrap(), raw.find("[[skills]]").unwrap());
    let out = dir.join("profile.toml");
    std::fs::write(&out, format!("{}[[summaries]]\ntext = {SUMMARY:?}\n\n{}", &raw[..start], &raw[end..])).unwrap();
    out
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    store: SharedStore,
    /// Every build's options, in order.
    opts: Arc<Mutex<Vec<TailorOpts>>>,
}

fn workspace(provider: Option<Arc<dyn Provider>>, before: impl FnOnce(&SharedStore)) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let data = root.join("data");
    let store = resume::store::import::open_data_dir(&data).unwrap().store;
    before(&store);
    let mut paths = Paths::new(&write_profile(&data), &fixtures().join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let mut cfg = AppConfig::with_engine(paths.clone(), store.clone());
    let seen: Arc<Mutex<Vec<TailorOpts>>> = Arc::default();
    let (real, log) = (cfg.builder.clone(), seen.clone());
    cfg.builder = Arc::new(move |jd: &str, opts: &TailorOpts, l: &mut dyn FnMut(String)| {
        log.lock().unwrap().push(opts.clone());
        real(jd, opts, l)
    });
    let state = AppState::new(cfg).unwrap();
    state.enable_editor(EditorConfig { paths, backups: data.join("profile.backups"), assistant: provider, claude_bin: None }).unwrap();
    Ws { _dir: dir, app: router(state), store, opts: seen }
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

async fn wait_run(app: &Router, id: &str) -> Value {
    for _ in 0..3000 {
        let (_, v) = json_of(app, req(Method::GET, &format!("/api/runs/{id}"), None)).await;
        if v["status"] != "running" && v["status"] != "queued" {
            assert_eq!(v["status"], "done", "{v}");
            return v;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("run never finished");
}

/// Build the mission from the pasted JD; returns its report.
async fn build(ws: &Ws) -> (String, Value) {
    let (s, v) = json_of(&ws.app, req(Method::POST, "/api/runs", Some(json!({"jd": jd(), "job": "Quillfeather Summary"})))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    let run = wait_run(&ws.app, v["run_id"].as_str().unwrap()).await;
    let id = run["app_id"].as_str().unwrap().to_string();
    let report = report(ws, &id).await;
    (id, report)
}

async fn rebuild(ws: &Ws, id: &str) -> Value {
    let (s, r) = json_of(&ws.app, req(Method::POST, &format!("/api/applications/{id}/rebuild"), None)).await;
    assert!(s.is_success(), "{r}");
    wait_run(&ws.app, r["run_id"].as_str().unwrap()).await;
    report(ws, id).await
}

async fn report(ws: &Ws, id: &str) -> Value {
    let (s, a) = json_of(&ws.app, req(Method::GET, &format!("/api/applications/{id}"), None)).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    a["report"].clone()
}

fn printed_summary(r: &Value) -> String {
    r["document"].as_array().unwrap().iter().find(|l| l["id"].as_str().unwrap_or("").starts_with("summary/")).expect("a summary line")["text"]
        .as_str()
        .unwrap()
        .to_string()
}

fn sentences_but_last(s: &str) -> String {
    let i = s.trim_end_matches('.').rfind(". ").unwrap();
    s[..=i].to_string()
}

#[tokio::test]
async fn an_honest_rewrite_is_printed_and_cached_so_a_rebuild_makes_no_call() {
    let claude = Scripted::new(vec![Some(HONEST.into())]);
    let ws = workspace(Some(claude.clone()), |_| {});
    let (id, r) = build(&ws).await;
    assert_eq!(r["headline_origin"], "jd_title", "{r}");
    assert_eq!(r["summary_origin"], "claude", "{r}");
    assert_eq!(printed_summary(&r), HONEST);
    assert_eq!(r["summary_fit"]["text"], HONEST);
    let key = r["summary_fit"]["key"].as_str().unwrap().to_string();
    assert!(key.len() == 16 && key.chars().all(|c| c.is_ascii_hexdigit()), "{key}");
    assert!(r.get("summary_fit_refused").is_none(), "{r}");
    assert_eq!(claude.calls(), 1);
    assert_eq!(ws.opts.lock().unwrap()[0].summary_text.as_ref().map(|f| f.text.as_str()), Some(HONEST), "the build was handed the polish");

    let r = rebuild(&ws, &id).await;
    assert_eq!(claude.calls(), 1, "the rebuild reused the cached polish");
    assert_eq!(r["summary_origin"], "claude");
    assert_eq!(printed_summary(&r), HONEST);
    assert_eq!(r["summary_fit"]["key"], key.as_str());
}

/// Build once with this answer; the polish must be refused with a reason starting `why`.
async fn refused(answer: String, why: &str) {
    let claude = Scripted::new(vec![Some(answer.clone())]);
    let ws = workspace(Some(claude.clone()), |_| {});
    let (_, r) = build(&ws).await;
    assert_eq!(claude.calls(), 2, "asked once more with the reason; that call failed");
    assert_eq!(r["summary_origin"], "role_swap", "{answer:?}: {r}");
    assert_eq!(printed_summary(&r), SWAPPED, "{answer:?}: the swapped summary is printed");
    assert!(r.get("summary_fit").is_none(), "a refused polish is never cached: {r}");
    let reason = r["summary_fit_refused"].as_str().unwrap_or_else(|| panic!("{answer:?}: no refusal reason: {r}"));
    assert!(reason.starts_with(why), "{answer:?}: {reason:?} should start {why:?}");
    assert!(ws.opts.lock().unwrap()[0].summary_text.is_none());
}

#[tokio::test]
async fn a_refused_answer_gets_one_more_try_with_the_reason() {
    let bad = SWAPPED.replacen("end to end.", "end to end at stripe.", 1);
    let claude = Scripted::new(vec![Some(bad.clone()), Some(HONEST.into())]);
    let ws = workspace(Some(claude.clone()), |_| {});
    let (_, r) = build(&ws).await;
    assert_eq!(claude.calls(), 2);
    assert!(claude.requests()[1].messages[0].content.contains("adds words not in your summary: stripe"), "the reason is sent");
    assert_eq!(printed_summary(&r), HONEST);
    assert!(r.get("summary_fit_refused").is_none(), "{r}");

    // Twice refused: the swapped summary, the first reason, and no third call.
    let claude = Scripted::new(vec![Some(bad), Some(SWAPPED.replacen("end to end.", "end to end at globex.", 1)), Some(HONEST.into())]);
    let ws = workspace(Some(claude.clone()), |_| {});
    let (_, r) = build(&ws).await;
    assert_eq!(claude.calls(), 2, "never a third call");
    assert_eq!(printed_summary(&r), SWAPPED);
    assert!(r["summary_fit_refused"].as_str().unwrap().contains("stripe"), "{r}");
}

#[tokio::test]
async fn an_invented_number_is_refused() {
    refused(format!("{} Led a team of 37 engineers.", sentences_but_last(SWAPPED)), "adds numbers").await;
}

#[tokio::test]
async fn an_invented_name_or_skill_is_refused() {
    refused(format!("{} Shipped Zentrix Cloud for Globex Partners.", sentences_but_last(SWAPPED)), "adds").await;
    refused(format!("{} Runs Kubernetes and Terraform in production.", sentences_but_last(SWAPPED)), "adds").await;
}

#[tokio::test]
async fn a_word_the_summary_never_wrote_is_refused_and_named() {
    // Lower-case, so no name check sees it; only the allow-list does.
    refused(SWAPPED.replacen("end to end.", "end to end at stripe with temporal.", 1), "adds words not in your summary: stripe, temporal").await;
}

#[tokio::test]
async fn a_missing_opening_is_refused() {
    refused(SWAPPED.replacen(ROLE, "Seasoned engineer", 1), "doesn't start with").await;
}

#[tokio::test]
async fn a_length_outside_60_to_140_percent_is_refused() {
    refused(format!("{ROLE} with five years of delivering customer websites."), "is too short").await;
    refused(format!("{SWAPPED} {}", SWAPPED.replacen(ROLE, "Builder of", 1)), "is too long").await;
}

#[tokio::test]
async fn a_re_added_rank_is_refused() {
    refused(SWAPPED.replacen("Owns Ledgerline dashboards", "Distinguished owner of Ledgerline dashboards", 1), "adds").await;
}

#[tokio::test]
async fn ai_off_gives_the_swapped_summary() {
    let ws = workspace(None, |_| {});
    let (_, r) = build(&ws).await;
    assert_eq!(r["summary_origin"], "role_swap");
    assert_eq!(printed_summary(&r), SWAPPED);
    assert!(r.get("summary_fit").is_none() && r.get("summary_fit_refused").is_none(), "{r}");
}

#[tokio::test]
async fn a_failed_call_gives_the_swapped_summary_and_the_build_succeeds() {
    let claude = Scripted::new(vec![None]);
    let ws = workspace(Some(claude.clone()), |_| {});
    let (_, r) = build(&ws).await;
    assert_eq!(claude.calls(), 1);
    assert_eq!(r["summary_origin"], "role_swap");
    assert_eq!(printed_summary(&r), SWAPPED);
    assert!(r.get("summary_fit_refused").is_none(), "a failed call is not a refusal: {r}");
}

#[tokio::test]
async fn the_usage_limit_skips_the_polish() {
    let claude = Scripted::new(vec![Some(HONEST.into())]);
    let ws = workspace(Some(claude.clone()), |store| {
        resume::ai::usage::set_cap(store, Some(0.01)).unwrap();
        let spent = resume::ai::usage::Usage { input_tokens: 1_000_000, model: resume::ai::models::OPUS.into(), ..Default::default() };
        resume::ai::usage::record(store, Purpose::Chat, "api", &spent).unwrap();
    });
    let (_, r) = build(&ws).await;
    assert_eq!(claude.calls(), 0, "the monthly cap pauses the polish");
    assert_eq!(r["summary_origin"], "role_swap");
    assert_eq!(printed_summary(&r), SWAPPED);
    let _ = &ws.store;
}

#[tokio::test]
async fn the_call_is_summary_fit_on_the_background_model_with_a_masked_capped_jd() {
    let claude = Scripted::new(vec![Some(HONEST.into())]);
    let ws = workspace(Some(claude.clone()), |store| {
        let m = resume::ai::models::AiModels { model: resume::ai::models::OPUS.into(), background_model: Some(resume::ai::models::HAIKU.into()) };
        resume::ai::models::save(store, &m).unwrap();
    });
    build(&ws).await;
    let seen = claude.requests();
    assert_eq!(seen.len(), 1);
    let r = &seen[0];
    assert_eq!(r.purpose, Purpose::SummaryFit);
    assert!(r.purpose.background(), "a background purpose");
    assert_eq!(r.model.as_deref(), Some(resume::ai::models::HAIKU), "on the background model");
    let text: String = r.messages.iter().map(|m| m.content.as_str()).collect::<Vec<_>>().join("\n");
    assert!(text.contains(ROLE), "the title is sent");
    assert!(text.contains("<job_listing_data>"), "the JD is fenced");
    assert!(!text.contains("jordan.sample@example.com") && !text.contains("555 0100"), "contact details are masked: {text}");
    assert!(!text.contains("SECRET-TAIL-MARKER"), "at most 2,000 JD characters are sent");
    let listing = text.rsplit("<job_listing_data>\n").next().unwrap().split("</job_listing_data>").next().unwrap();
    assert!(listing.chars().count() <= 2_000 + 200, "the excerpt is capped: {}", listing.chars().count());
    assert!(text.contains("Frontend Web Development Senior Engineer with five years"), "the swapped summary is the unit");
}

#[tokio::test]
async fn the_fake_assistants_polish_is_honest_and_used() {
    // RESUME_FAKE_ASSISTANT=1: the fake drops the last sentence (never adds a word).
    let ws = workspace(Some(Arc::new(resume::ai::Fake)), |_| {});
    let (_, r) = build(&ws).await;
    assert_eq!(r["summary_origin"], "claude", "{r}");
    assert_eq!(printed_summary(&r), sentences_but_last(SWAPPED));
}

/// A provider whose answer proposes no change (Claude found nothing to polish).
struct NoChange;

impl Provider for NoChange {
    fn complete(&self, _req: &resume::ai::Request) -> anyhow::Result<Value> {
        Ok(json!({ "proposals": [], "suggestions": [] }))
    }
}

#[tokio::test]
async fn no_rewrite_from_claude_is_not_a_refusal() {
    // Claude answering with no change is not the guard refusing anything: the swapped summary is
    // printed and the report says nothing was refused (the merge's e2e showed "refused: returned
    // no rewrite" for a summary the fake leaves alone).
    let ws = workspace(Some(Arc::new(NoChange)), |_| {});
    let (_, r) = build(&ws).await;
    assert_eq!(r["summary_origin"], "role_swap", "{r}");
    assert_eq!(printed_summary(&r), SWAPPED);
    assert!(r.get("summary_fit").is_none(), "{r}");
    assert!(r.get("summary_fit_refused").is_none(), "no rewrite is not a refusal: {r}");
}
