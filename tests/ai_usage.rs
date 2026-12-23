//! desktop-ai-provider 6: usage capture, the cost estimate and the optional monthly cap (D5, D6).
//! No real API call: responses are canned JSON, and providers are in-process fakes.

use axum::body::Body;
use axum::http::{header, Method, Request as HttpRequest, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::usage::{self, Metered, Pricing, Usage};
use resume::ai::{self, Provider, Purpose, Request};
use resume::assist::ChatMsg;
use resume::engine::Paths;
use resume::server::{router, AppConfig, AppState, EditorConfig};
use resume::store::migrations::{self, MIGRATIONS};
use resume::store::{SharedStore, Store};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn user(text: &str) -> Vec<ChatMsg> {
    vec![ChatMsg { role: "user".into(), content: text.into() }]
}

fn close(a: f64, b: f64) -> bool {
    (a - b).abs() < 1e-9
}

fn api_reply(stop: &str, text: &str, usage: Value, model: &str) -> Value {
    json!({ "model": model, "stop_reason": stop, "content": [{ "type": "text", "text": text }], "usage": usage })
}

// ------------------------------------------------------------------ parsing

#[test]
fn parse_response_extracts_every_usage_field_and_the_response_model() {
    let v = api_reply(
        "end_turn",
        "{\"text\":\"x\"}",
        json!({ "input_tokens": 1200, "output_tokens": 340, "cache_read_input_tokens": 50, "cache_creation_input_tokens": 70, "server_tool_use": { "web_search_requests": 2 } }),
        // After a server-side fallback the response names the model that answered.
        "claude-opus-5",
    );
    let (answer, u) = ai::claude_api::parse_response_usage(&v, Purpose::Generate).unwrap();
    assert_eq!(answer["text"], "x");
    assert_eq!(u, Usage { input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 50, cache_creation_input_tokens: 70, web_search_requests: 2, model: "claude-opus-5".into(), cli_cost_usd: None });
    // Missing fields read as zero.
    assert_eq!(Usage::from_api(&json!({ "model": "claude-opus-5-5" })).input_tokens, 0);
}

#[test]
fn usage_is_summed_across_pause_turn_rounds() {
    let paused = |n: u64| json!({ "model": "claude-opus-5-5", "stop_reason": "pause_turn", "content": [{ "type": "server_tool_use", "id": "s", "name": "web_search", "input": {} }], "usage": { "input_tokens": n, "output_tokens": 10, "server_tool_use": { "web_search_requests": 1 } } });
    let last = api_reply("end_turn", "{\"reply\":\"ok\"}", json!({ "input_tokens": 300, "output_tokens": 30, "cache_read_input_tokens": 5 }), "claude-opus-5-5");
    let mut replies = vec![paused(100), paused(200), last].into_iter();
    let (v, _, u) = ai::claude_api::run_paused_usage(&json!({ "messages": [] }), Purpose::Assistant, &mut |_b: &Value| Ok(replies.next().unwrap()), &mut || Ok(())).unwrap();
    assert_eq!(v["reply"], "ok");
    assert_eq!((u.input_tokens, u.output_tokens, u.cache_read_input_tokens, u.web_search_requests), (600, 50, 5, 2));
    assert_eq!(u.model, "claude-opus-5-5");
}

#[test]
fn claude_code_output_gives_usage_and_its_cost() {
    let out = r#"{"type":"result","is_error":false,"structured_output":{"reply":"r"},"total_cost_usd":0.0421,"usage":{"input_tokens":900,"output_tokens":120,"cache_read_input_tokens":4000,"cache_creation_input_tokens":300},"modelUsage":{"claude-opus-5-5":{"inputTokens":900}}}"#;
    let u = ai::claude_code::usage_from_output(out).unwrap();
    assert_eq!((u.input_tokens, u.output_tokens, u.cache_read_input_tokens, u.cache_creation_input_tokens), (900, 120, 4000, 300));
    assert_eq!(u.model, "claude-opus-5-5");
    assert_eq!(u.cli_cost_usd, Some(0.0421));
    // stream-json: the last `result` line carries the totals.
    let stream = format!("{{\"type\":\"system\"}}\n{out}\n");
    assert_eq!(ai::claude_code::usage_from_output(&stream).unwrap().cli_cost_usd, Some(0.0421));
    assert!(ai::claude_code::usage_from_output("garbage").is_none());
}

// ------------------------------------------------------------------ migration

#[test]
fn the_migration_adds_ai_usage_and_keeps_every_row() {
    let at = MIGRATIONS.iter().position(|m| m.name == "ai_usage").expect("a migration named ai_usage");
    assert_eq!(MIGRATIONS[at - 1].name, "app_mail_ask", "numbered after the newest at implementation time");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    migrations::apply(&mut conn, &MIGRATIONS[..at]).unwrap();
    conn.execute_batch(
        r#"
        INSERT INTO settings (key, value, updated_ms) VALUES ('chat_provider', '"api"', 0);
        INSERT INTO saved_searches (id, query_json, query_key, interval_hours, min_score, enabled, created_ms, updated_ms) VALUES (1, '{}', 'frontend', 24, 60, 1, 1, 1);
        INSERT INTO notifications (kind, saved_search_id, search_run_id, query_text, count, top_job_id, top_title, top_company, top_score, created_ms) VALUES ('new_matches', 1, NULL, 'frontend', 3, NULL, 'Frontend Engineer', 'Northwind Labs', 81.5, 5);
        "#,
    )
    .unwrap();
    let notes_before: String = conn.query_row("SELECT json_group_array(json_array(id, kind, saved_search_id, query_text, count, top_title, top_company, top_score, created_ms, read_ms)) FROM notifications", [], |r| r.get(0)).unwrap();
    drop(conn);

    let store = Store::open(&path).unwrap();
    assert_eq!(store.schema_version().unwrap(), MIGRATIONS.last().unwrap().version);
    let n = |sql: &str| store.conn().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(n("SELECT count(*) FROM ai_usage"), 0);
    assert_eq!(n("SELECT count(*) FROM settings WHERE key = 'chat_provider'"), 1);
    let notes_after: String = store.conn().query_row("SELECT json_group_array(json_array(id, kind, saved_search_id, query_text, count, top_title, top_company, top_score, created_ms, read_ms)) FROM notifications", [], |r| r.get(0)).unwrap();
    assert_eq!(notes_before, notes_after, "notifications kept");
    // Only api and claude-code calls are recorded; no text column exists.
    let cols: Vec<String> = store.conn().prepare("SELECT name FROM pragma_table_info('ai_usage')").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(cols, ["id", "ts_ms", "purpose", "provider", "model", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "web_searches", "cli_cost_usd"]);
    assert!(store.conn().execute("INSERT INTO ai_usage (ts_ms, purpose, provider, model) VALUES (1, 'chat', 'fake', 'm')", []).is_err());
    // The bell can hold the monthly-limit notice.
    store.conn().execute("INSERT INTO notifications (kind, query_text, count, top_title, top_company, top_score, created_ms) VALUES ('ai_limit', 'x', 1, '', '', 0, 1)", []).unwrap();
}

// ------------------------------------------------------------------ pricing

fn tokens(input: u64, output: u64, read: u64, write: u64, web: u64, model: &str) -> Usage {
    Usage { input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: write, web_search_requests: web, model: model.into(), cli_cost_usd: None }
}

#[test]
fn pricing_per_model_with_haiku_long_prompts_and_unknown_models() {
    let p = Pricing::embedded();
    assert!(p.as_of.len() == 10 && p.as_of.starts_with("20"), "{}", p.as_of);
    let m = 1_000_000;
    let opus = p.cost(&tokens(m, m, m, m, 1000, "claude-opus-5-5"));
    assert!(opus.known && close(opus.usd, 4.0 + 20.0 + 0.20 + 5.0 + 10.0), "{opus:?}");
    let sonnet = p.cost(&tokens(m, m, m, m, 0, "claude-sonnet-5-5"));
    assert!(sonnet.known && close(sonnet.usd, 2.0 + 10.0 + 0.10 + 2.50), "{sonnet:?}");
    // Haiku: up to 100,000 prompt tokens at the short rate, past it every token at the long rate.
    let short = p.cost(&tokens(50_000, m, 0, 0, 0, "claude-haiku-5-5"));
    assert!(short.known && close(short.usd, 0.005 + 0.50), "{short:?}");
    let long = p.cost(&tokens(150_000, m, 0, 0, 0, "claude-haiku-5-5"));
    assert!(close(long.usd, 0.075 + 2.50), "{long:?}");
    // Cache reads and writes count towards the prompt length.
    let cached = p.cost(&tokens(60_000, 0, 50_000, 0, 0, "claude-haiku-5-5"));
    assert!(close(cached.usd, 0.03 + 0.0025), "{cached:?}");
    let haiku_cache = p.cost(&tokens(0, 0, m, m, 0, "claude-haiku-5-5"));
    assert!(close(haiku_cache.usd, 0.50 * 0.1 + 0.625), "long rates apply: {haiku_cache:?}");
    // A model the table doesn't know is estimated at the most expensive known rate, and marked.
    let unknown = p.cost(&tokens(m, m, 0, 0, 0, "claude-mystery-9"));
    assert!(!unknown.known && unknown.usd >= opus.usd - 10.0 - 5.2, "{unknown:?}");
    assert_eq!(unknown.note().as_deref(), Some("estimate unavailable for claude-mystery-9"));
    // The fallback models are priced too.
    assert!(p.cost(&tokens(m, 0, 0, 0, 0, "claude-opus-5")).known);
}

// ------------------------------------------------------------------ the wrapper

/// Answers every purpose with `answer` and reports `usage`; records what it was asked.
struct Metering {
    answer: Value,
    usage: Option<Usage>,
    seen: Mutex<Vec<Request>>,
}

impl Metering {
    fn new(answer: Value) -> Arc<Self> {
        Arc::new(Metering { answer, usage: Some(tokens(1000, 200, 0, 0, 0, "claude-opus-5-5")), seen: Mutex::new(vec![]) })
    }
}

impl Provider for Metering {
    fn complete(&self, req: &Request) -> anyhow::Result<Value> {
        self.seen.lock().unwrap().push(req.clone());
        Ok(self.answer.clone())
    }
    fn complete_usage(&self, req: &Request, _count: &mut dyn FnMut() -> anyhow::Result<()>) -> anyhow::Result<(Value, Vec<ai::web::WebEvent>, Option<Usage>)> {
        Ok((self.complete(req)?, vec![], self.usage.clone()))
    }
}

fn calls(store: &SharedStore) -> i64 {
    store.with(|s| Ok(s.conn().query_row("SELECT count(*) FROM ai_usage", [], |r| r.get(0))?)).unwrap()
}

fn bell(store: &SharedStore) -> Vec<String> {
    store.with(|s| Ok(s.scheduler().notifications(50)?.into_iter().filter(|n| n.kind == "ai_limit").map(|n| n.query_text).collect())).unwrap()
}

#[test]
fn every_call_is_recorded_with_its_purpose_provider_and_model() {
    let store = SharedStore::in_memory().unwrap();
    let inner = Metering::new(json!({ "text": "x" }));
    let p = Metered::wrap(inner.clone(), "api", store.clone());
    p.complete(&Request::new(Purpose::Generate, "S", user("hi"), json!({}))).unwrap();
    // The request carries the model from the settings.
    assert_eq!(inner.seen.lock().unwrap()[0].model.as_deref(), Some("claude-opus-5-5"));
    let row: (String, String, String, i64, i64) = store
        .with(|s| Ok(s.conn().query_row("SELECT purpose, provider, model, input_tokens, output_tokens FROM ai_usage", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))?))
        .unwrap();
    assert_eq!(row, ("generate".into(), "api".into(), "claude-opus-5-5".into(), 1000, 200));
    // A provider that reports no usage (the canned test assistant) records nothing.
    let quiet = Arc::new(Metering { answer: json!({}), usage: None, seen: Mutex::new(vec![]) });
    Metered::wrap(quiet, "api", store.clone()).complete(&Request::new(Purpose::Chat, "S", user("hi"), json!({}))).unwrap();
    assert_eq!(calls(&store), 1);
    // Web calls go through the wrapper too.
    p.complete_web(&Request::new(Purpose::Assistant, "S", user("hi"), json!({}))).unwrap();
    assert_eq!(calls(&store), 2);
}

#[test]
fn with_the_cap_reached_background_work_is_skipped_and_interactive_work_warns_once() {
    let store = SharedStore::in_memory().unwrap();
    let inner = Metering::new(json!({ "subject": "s", "body": "b" }));
    let p = Metered::wrap(inner.clone(), "api", store.clone());
    // No cap: nothing is gated.
    p.complete(&Request::new(Purpose::Rerank, "S", user("hi"), json!({}))).unwrap();
    // A $5 cap and $5.10 spent this month.
    usage::set_cap(&store, Some(5.0)).unwrap();
    usage::record(&store, Purpose::Chat, "api", &tokens(0, 255_000, 0, 0, 0, "claude-opus-5-5")).unwrap();
    let summary = usage::summary(&store, resume::tracker::now_ms()).unwrap();
    assert!(summary["month"]["api_usd_estimate"].as_f64().unwrap() >= 5.1 - 1e-6, "{summary}");
    assert_eq!(summary["cap"]["reached"], true);

    let before = inner.seen.lock().unwrap().len();
    let err = p.complete(&Request::new(Purpose::MailAgent, "S", user("hi"), json!({}))).unwrap_err().to_string();
    assert!(err.contains("Monthly AI limit reached") && err.contains("paused until"), "{err}");
    assert_eq!(inner.seen.lock().unwrap().len(), before, "the background call was never sent");
    // A saved-search rerank (no user waiting) is paused too.
    assert!(p.complete(&Request::new(Purpose::Rerank, "S", user("hi"), json!({})).unattended()).is_err());
    assert_eq!(inner.seen.lock().unwrap().len(), before);
    for bg in [Purpose::MailAgent, Purpose::MissionCompany] {
        assert!(p.complete(&Request::new(bg, "S", user("hi"), json!({}))).is_err(), "{bg:?}");
    }
    let notes = bell(&store);
    assert_eq!(notes.len(), 1, "one bell item: {notes:?}");
    assert!(notes[0].starts_with("Monthly AI limit reached. Background AI paused until "), "{notes:?}");

    // Interactive work still runs, with one warning (no second bell item): a Jobs-search rerank
    // is interactive (D6 pauses only saved-search reranks).
    p.complete(&Request::new(Purpose::Rerank, "S", user("hi"), json!({}))).unwrap();
    p.complete(&Request::new(Purpose::Polish, "S", user("hi"), json!({}))).unwrap();
    p.complete(&Request::new(Purpose::Polish, "S", user("hi"), json!({}))).unwrap();
    assert_eq!(bell(&store).len(), 1);
    // The cap is about API spend: the user's own Claude Code is not paused.
    Metered::wrap(inner.clone(), "claude-code", store.clone()).complete(&Request::new(Purpose::Rerank, "S", user("hi"), json!({}))).unwrap();
    // Raising the cap lifts the pause.
    usage::set_cap(&store, Some(50.0)).unwrap();
    p.complete(&Request::new(Purpose::Rerank, "S", user("hi"), json!({}))).unwrap();
    // A cap must be a positive amount.
    assert!(usage::set_cap(&store, Some(0.0)).is_err());
    assert!(usage::set_cap(&store, Some(f64::NAN)).is_err());
    usage::set_cap(&store, None).unwrap();
    assert_eq!(usage::summary(&store, resume::tracker::now_ms()).unwrap()["cap"]["usd"], Value::Null);
}

#[test]
fn claude_code_calls_count_as_equivalent_cost_not_api_spend() {
    let store = SharedStore::in_memory().unwrap();
    let mut u = tokens(1000, 100, 0, 0, 0, "claude-opus-5-5");
    u.cli_cost_usd = Some(0.25);
    usage::record(&store, Purpose::Chat, "claude-code", &u).unwrap();
    usage::record(&store, Purpose::Chat, "api", &tokens(1_000_000, 0, 0, 0, 0, "claude-mystery-9")).unwrap();
    let s = usage::summary(&store, resume::tracker::now_ms()).unwrap();
    assert!(close(s["today"]["cli_equivalent_usd"].as_f64().unwrap(), 0.25), "{s}");
    assert_eq!(s["today"]["calls"], 2);
    assert!(s["today"]["api_usd_estimate"].as_f64().unwrap() >= 4.0, "{s}");
    assert_eq!(s["today"]["tokens"], 1_000_000 + 1100);
    assert_eq!(s["unknown_models"], json!(["claude-mystery-9"]));
    // Old rows are outside today but inside the month window only when they are this month.
    store.with(|st| Ok(st.conn().execute("UPDATE ai_usage SET ts_ms = 1000", [])?)).unwrap();
    let s = usage::summary(&store, resume::tracker::now_ms()).unwrap();
    assert_eq!(s["today"]["calls"], 0);
    assert_eq!(s["month"]["calls"], 0);
}

// ------------------------------------------------------------------ the API

fn app_with(provider: Arc<dyn Provider>) -> (tempfile::TempDir, Router, SharedStore) {
    let d = tempfile::tempdir().unwrap();
    let root = d.path().to_path_buf();
    std::fs::copy(fixtures().join("profile.toml"), root.join("profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("lexicon.txt")).unwrap();
    let mut paths = Paths::new(&root.join("profile.toml"), &root.join("lexicon.txt"));
    paths.out = root.join("output");
    paths.jobs = root.join("jobs");
    let store = resume::store::import::open_data_dir(&root).unwrap().store;
    let state = AppState::new(AppConfig::with_engine(paths.clone(), store.clone())).unwrap();
    state.enable_editor(EditorConfig { paths, backups: root.join("profile.backups"), assistant: Some(provider), claude_bin: None }).unwrap();
    (d, router(state), store)
}

fn req(method: Method, uri: &str, body: Option<Value>) -> HttpRequest<Body> {
    let mut b = HttpRequest::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    b.body(body).unwrap()
}

async fn call(app: &Router, r: HttpRequest<Body>) -> (StatusCode, Value) {
    let res = app.clone().oneshot(r).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

#[tokio::test]
async fn get_usage_returns_today_and_month_and_the_chat_is_metered() {
    let inner = Metering::new(json!({ "reply": "Done.", "proposals": [] }));
    let (_d, app, store) = app_with(inner.clone());
    let (s, v) = call(&app, req(Method::GET, "/api/ai/usage", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["today"]["calls"], 0);
    assert_eq!(v["month"]["calls"], 0);
    assert_eq!(v["as_of"], Pricing::embedded().as_of);
    // A resume chat turn goes through the metered provider.
    let (s, v) = call(&app, req(Method::POST, "/api/chat", Some(json!({ "messages": [{ "role": "user", "content": "hi" }] })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(calls(&store), 1);
    let (_, v) = call(&app, req(Method::GET, "/api/ai/usage", None)).await;
    assert_eq!(v["today"]["calls"], 1);
    assert_eq!(v["month"]["calls"], 1);
    assert!(close(v["today"]["api_usd_estimate"].as_f64().unwrap(), 1000.0 * 4.0 / 1e6 + 200.0 * 20.0 / 1e6), "{v}");
    let (_, t) = call(&app, req(Method::GET, "/api/ai/usage?range=today", None)).await;
    assert_eq!(t["calls"], 1);
    assert_eq!(t["as_of"], v["as_of"]);
    let (s, _) = call(&app, req(Method::GET, "/api/ai/usage?range=year", None)).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn ai_settings_hold_the_models_and_the_cap() {
    let (_d, app, store) = app_with(Metering::new(json!({})));
    let (s, v) = call(&app, req(Method::GET, "/api/ai/settings", None)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["model"], "claude-opus-5-5");
    assert_eq!(v["background_model"], Value::Null);
    assert_eq!(v["offered"], json!(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]));
    assert_eq!(v["monthly_cap_usd"], Value::Null);
    let (s, v) = call(&app, req(Method::PUT, "/api/ai/settings", Some(json!({ "background_model": "claude-haiku-5-5", "monthly_cap_usd": 20 })))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["model"], "claude-opus-5-5");
    assert_eq!(v["background_model"], "claude-haiku-5-5");
    assert_eq!(v["monthly_cap_usd"], 20.0);
    assert_eq!(resume::ai::models::load(&store).unwrap().background_model.as_deref(), Some("claude-haiku-5-5"));
    let (s, v) = call(&app, req(Method::PUT, "/api/ai/settings", Some(json!({ "model": "gpt-9" })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    let (s, _) = call(&app, req(Method::PUT, "/api/ai/settings", Some(json!({ "monthly_cap_usd": -1 })))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    // null clears the cap and the background model.
    let (_, v) = call(&app, req(Method::PUT, "/api/ai/settings", Some(json!({ "monthly_cap_usd": null, "background_model": null })))).await;
    assert_eq!(v["monthly_cap_usd"], Value::Null);
    assert_eq!(v["background_model"], Value::Null);
    // Cross-site writes are refused like every other write.
    let r = HttpRequest::builder()
        .method(Method::PUT)
        .uri("/api/ai/settings")
        .header(header::HOST, "127.0.0.1:7878")
        .header(header::ORIGIN, "https://evil.example")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from("{}"))
        .unwrap();
    assert_eq!(call(&app, r).await.0, StatusCode::FORBIDDEN);
}

// ------------------------------------------------------------------ privacy

#[test]
fn export_and_delete_everything_cover_ai_usage() {
    let store = SharedStore::in_memory().unwrap();
    usage::record(&store, Purpose::Rerank, "api", &tokens(10, 20, 0, 0, 0, "claude-opus-5-5")).unwrap();
    let dir = tempfile::tempdir().unwrap();
    let bundle = store.with(|s| resume::store::privacy::export_bundle(s, &dir.path().join("profile.toml"))).unwrap();
    let rows = bundle["tables"]["ai_usage"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["purpose"], "rerank");
    let removed = store.with(resume::store::privacy::wipe).unwrap();
    assert_eq!(removed.get("ai_usage"), Some(&1));
    assert_eq!(calls(&store), 0);
}

/// Two ranked listings for a rerank run.
fn two_listings() -> Vec<resume::jobsearch::Listing> {
    [("Senior React Engineer", "Initech", "React and TypeScript."), ("Web Engineer", "Wayne", "JavaScript and CSS.")]
        .iter()
        .enumerate()
        .map(|(i, (t, c, d))| resume::jobsearch::Listing {
            id: format!("l{i}"),
            title: t.to_string(),
            company: c.to_string(),
            location: "Remote".into(),
            remote: true,
            url: format!("https://example.test/{i}"),
            source: "remotive".into(),
            description: d.to_string(),
            fit: 90.0 - i as f64 * 5.0,
            ..Default::default()
        })
        .collect()
}

#[test]
fn at_the_cap_a_jobs_search_rerank_still_runs_and_spends_one_daily_slot() {
    use resume::matching::rerank::{self, RerankConfig, RerankContext, RerankStatus};
    let store = SharedStore::in_memory().unwrap();
    usage::set_cap(&store, Some(5.0)).unwrap();
    usage::record(&store, Purpose::Chat, "api", &tokens(0, 255_000, 0, 0, 0, "claude-opus-5-5")).unwrap();
    let profile = resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap();
    let lex = resume::keywords::Lexicon::load(&fixtures().join("lexicon.txt"), &profile.all_skill_items()).unwrap();
    let mut prefs = resume::matching::preferences::Preferences::default();
    prefs.rerank.enabled = true;
    let summary = rerank::profile_summary(&profile);
    let ctx = RerankContext { profile_summary: &summary, prefs: &prefs, lex: &lex, today: "2026-12-05" };
    let cfg = RerankConfig { top_n: 2, timeout: std::time::Duration::from_secs(5), ..RerankConfig::default() };
    let provider = Metered::wrap(Arc::new(ai::Fake), "api", store.clone());
    let mut results = two_listings();
    let out = rerank::run(&mut results, Some(provider), &store, &cfg, &ctx);
    assert_eq!(out.status, RerankStatus::Applied, "{}", out.message);
    assert!(!out.message.contains("Monthly AI limit"), "{}", out.message);
    assert_eq!(out.used, 1, "one daily slot, spent on a call that ran");
    // The bell still says the limit was reached (once).
    assert_eq!(bell(&store).len(), 1);
}
