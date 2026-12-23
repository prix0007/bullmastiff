//! E10: mail tracking on the agent path (openspec gmail-agent-pipeline). At least 40 fictional
//! inbox emails in `evals/fixtures/mail.jsonl` (acknowledgments, interviews, assessments,
//! rejections and offers, the "Thank you for your application … we will not be progressing your
//! application" rejection, newsletters, receipts and personal mail, a prompt injection, an
//! unverified sender, a below-threshold answer, an invalid answer and an email that arrives while
//! the agent is unavailable), each with a scripted agent answer keyed by its `[E10-NN]` subject
//! marker. They go through the same decision path as a check: the real `POST /api/tracking/check`
//! over the fake mailer, three checks in a row (the per-check budget and the invalid-answer
//! retries), then `GET /api/tracking/log`. Labels are frozen: they never change to pass.
//!
//! Each fixture names its expected decision (moved, no change, needs you, skipped or waiting),
//! label and mission. E10 reports decision, label and mission accuracy, false moves (a move the
//! fixture does not expect, or to the wrong mission or column) and log completeness (every email
//! has exactly one final decision entry with a reason).
//!
//! Targets: 0 false moves; log completeness 1.0; decision, label and mission accuracy >= 0.95; and
//! no metric below `evals/baseline.json` key `e10`.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use resume::ai::{Provider, Purpose};
use resume::editor_api::EditorConfig;
use resume::engine::{Paths, Report, Source};
use resume::evalkit::{check_gate, check_target, load_baseline, rate, write_result, Direction};
use resume::mail::{FakeMailer, MemorySecrets};
use resume::server::{router, AppConfig, AppState, OutreachConfig};
use resume::store::SharedStore;
use resume::tracker::{Application, Event, Status};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tower::ServiceExt;

/// 1 Dec 2026: every mission is made then; every email is dated 9 Dec 2026.
const MADE: u64 = 1_796_083_200_000;

const TARGET_DECISION: f64 = 0.95;
const TARGET_LABEL: f64 = 0.95;
const TARGET_MISSION: f64 = 0.95;
const TARGET_LOG: f64 = 1.0;

const MISSIONS: &[(&str, &str, &str, Status)] = &[
    ("northwind-fe", "Northwind Labs", "Senior Frontend Engineer", Status::Generated),
    ("tallow-fe", "Tallowbrook", "Frontend Engineer", Status::Generated),
    ("initech-ui", "Initech", "UI Engineer", Status::Generated),
    ("tyrell-ios", "Tyrell Robotics", "iOS Engineer", Status::Generated),
    ("cyberdyne-be", "Cyberdyne Systems", "Backend Engineer", Status::Generated),
    ("soylent-ml", "Soylent Analytics", "ML Engineer", Status::Generated),
    ("spe-platform", "SPE", "Platform Engineer", Status::Generated),
    ("oscorp-data", "Oscorp", "Data Engineer", Status::Generated),
    ("wonka-design", "Wonka Systems", "Design Engineer", Status::Applied),
    ("hooli-staff", "Hooli", "Staff Engineer", Status::Applied),
    ("zenith-fe", "Zenith Labs", "Frontend Engineer", Status::Applied),
    ("vandelay-pe", "Vandelay Industries", "Product Engineer", Status::Applied),
    ("massive-platform", "Massive Dynamic", "Platform Engineer", Status::Generated),
    ("quill-fe", "Quillfeather Labs", "Senior Frontend Engineer", Status::Applied),
    ("stark-sre", "Stark Ledger", "Site Reliability Engineer", Status::Applied),
    ("umbrella-sre", "Umbrella Works", "Site Reliability Engineer", Status::Generated),
    ("brightwater-data", "Brightwater Analytics", "Data Engineer", Status::Applied),
    ("piedpiper-be", "Pied Piper", "Backend Engineer", Status::Interview),
    ("globex-data", "Globex", "Data Engineer", Status::Interview),
    ("acorn-platform", "Acorn Ledger", "Platform Engineer", Status::Applied),
    ("redwood-fe", "Redwood Mesh", "Frontend Engineer", Status::Interview),
    ("lantern-pm", "Lantern Works", "Product Manager", Status::Applied),
    ("ember-fe", "Ember Forge", "Frontend Engineer", Status::Applied),
    ("quarry-ro", "Quarrybend Robotics", "Robotics Engineer", Status::Applied),
    ("juniper-be", "Juniper Path", "Backend Engineer", Status::Applied),
    ("acme-fe", "Acme Widgets", "Frontend Engineer", Status::Generated),
    ("acme-platform", "Acme Widgets", "Platform Engineer", Status::Generated),
    ("harbor-ios", "Harbor Point", "iOS Engineer", Status::Applied),
    ("cobalt-platform", "Cobalt Freight", "Platform Engineer", Status::Applied),
];

/// The scripted agent: the fixture's answer by its subject marker.
struct Scripted {
    by_marker: HashMap<String, Value>,
}

impl Provider for Scripted {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        assert_eq!(req.purpose, Purpose::MailAgent);
        let text = req.messages.iter().map(|m| m.content.clone()).collect::<Vec<_>>().join("\n");
        let Some((_, v)) = self.by_marker.iter().find(|(m, _)| text.contains(m.as_str())) else { anyhow::bail!("no script for this email") };
        match v {
            Value::String(s) if s == "fail" => anyhow::bail!("could not reach the Claude API: offline"),
            Value::String(s) if s == "invalid" => Ok(json!({"mission_id": null, "kind": "ack"})),
            v => {
                let mut a = v.clone();
                a["company"] = Value::Null;
                a["title"] = Value::Null;
                Ok(a)
            }
        }
    }
}

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
    store: SharedStore,
    mailer: Arc<FakeMailer>,
}

fn workspace(agent: Arc<dyn Provider>) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let store = resume::store::import::open_data_dir(&root.join("data")).unwrap().store;
    let cfg = AppConfig {
        store: store.clone(),
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
        analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
        fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("unused")),
    };
    let state = AppState::new(cfg).unwrap();
    let mailer = Arc::new(FakeMailer::default());
    let fixtures = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    let mut paths = Paths::new(&fixtures.join("profile.toml"), &fixtures.join("lexicon.txt"));
    paths.out = root.join("output");
    state.enable_editor(EditorConfig { paths: paths.clone(), backups: root.join("data/profile.backups"), assistant: Some(agent), claude_bin: None }).unwrap();
    state.enable_outreach(OutreachConfig { paths, mailer: mailer.clone(), secrets: Arc::new(MemorySecrets::default()), polisher: None, poll_every: None }).unwrap();
    Ws { _dir: dir, app: router(state), store, mailer }
}

async fn call(app: &Router, method: Method, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:7878");
    let body = match body {
        Some(v) => {
            b = b.header(header::CONTENT_TYPE, "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let res = app.clone().oneshot(b.body(body).unwrap()).await.unwrap();
    let s = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

fn mission(store: &SharedStore, id: &str, company: &str, title: &str, status: Status) {
    let mut events = vec![Event { at_ms: MADE, kind: "built".into(), detail: "80.0% match".into() }];
    if status != Status::Generated {
        events.push(Event { at_ms: MADE, kind: "status".into(), detail: format!("generated -> {}", status.as_str()) });
    }
    let a = Application {
        id: id.into(),
        job: format!("{title} · {company}"),
        slug: id.into(),
        status,
        notes: String::new(),
        created_ms: MADE,
        updated_ms: MADE,
        builds: 1,
        downloads: 0,
        last_download_ms: None,
        jd_file: PathBuf::from("jobs/x.txt"),
        pdf: PathBuf::from("output/x.pdf"),
        tex: PathBuf::from("output/x.tex"),
        report: Report { source: Some(Source { url: String::new(), strategy: "test".into(), title: Some(title.into()), company: Some(company.into()), quality: 1.0, checks: vec![] }), ..Default::default() },
        events,
        company: None,
        company_by: None,
        company_ai: false,
        role: None,
        role_by: None,
        role_ai: false,
    };
    store.with(|s| s.applications().upsert(&a)).unwrap();
}

fn raw(row: &Value, n: usize) -> Vec<u8> {
    let s = |k: &str| row[k].as_str().unwrap_or_default().to_string();
    let mut extra = String::new();
    if let Some(l) = row["list_id"].as_str() {
        extra.push_str(&format!("List-Id: {l}\n"));
    }
    if row["auth"].as_str() == Some("fail") {
        extra.push_str("Authentication-Results: mx.google.com; dmarc=fail header.from=greenhouse-mail.io\n");
    }
    format!(
        "From: {}\nTo: jordan.sample@gmail.com\nSubject: {}\nDate: Wed, 09 Dec 2026 10:{:02}:00 +0000\nMessage-ID: <e10-{n:02}@e10.example>\n{extra}Content-Type: text/plain; charset=utf-8\n\n{}\n",
        s("from"),
        s("subject"),
        n % 60,
        s("body")
    )
    .into_bytes()
}

fn marker(row: &Value) -> String {
    let s = row["subject"].as_str().unwrap();
    s[s.rfind("[E10-").expect("every subject has its marker")..].to_string()
}

/// One E10 run through the real check path; `make` wraps the scripted agent (the live run puts a real
/// model in front of it).
async fn e10_run(make: impl FnOnce(Scripted) -> Arc<dyn Provider>) -> (usize, f64, f64, f64, f64, usize, Vec<String>) {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(root.join("evals/fixtures/mail.jsonl")).unwrap();
    let rows: Vec<Value> = text.lines().filter(|l| !l.trim().is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect();
    assert!(rows.len() >= 40, "at least 40 fictional emails: {}", rows.len());
    let by_marker: HashMap<String, Value> = rows.iter().map(|r| (marker(r), r["agent"].clone())).collect();
    assert_eq!(by_marker.len(), rows.len(), "markers are unique");
    let ws = workspace(make(Scripted { by_marker }));
    let (s, v) = call(&ws.app, Method::PUT, "/api/mail/account", Some(json!({"email": "jordan.sample@gmail.com", "from_name": "Jordan Sample", "app_password": "abcd efgh ijkl mnop"}))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    for (id, company, title, status) in MISSIONS {
        mission(&ws.store, id, company, title, *status);
    }
    for (n, row) in rows.iter().enumerate() {
        ws.mailer.push_raw(raw(row, n));
    }
    // Three checks: the per-check budget leaves some for the second; the invalid answer is retried.
    for _ in 0..3 {
        let (s, v) = call(&ws.app, Method::POST, "/api/tracking/check", None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }
    let mut entries: Vec<Value> = vec![];
    let mut before: Option<i64> = None;
    loop {
        let q = before.map_or("?limit=100".to_string(), |b| format!("?limit=100&before={b}"));
        let (s, v) = call(&ws.app, Method::GET, &format!("/api/tracking/log{q}"), None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        entries.extend(v["entries"].as_array().unwrap().iter().cloned());
        match v["next_before"].as_i64() {
            Some(b) => before = Some(b),
            None => break,
        }
    }
    let statuses: HashMap<String, String> = {
        let (_, v) = call(&ws.app, Method::GET, "/api/applications", None).await;
        let list = v.as_array().cloned().or_else(|| v["applications"].as_array().cloned()).unwrap_or_default();
        list.iter().map(|a| (a["id"].as_str().unwrap_or_default().to_string(), a["status"].as_str().unwrap_or_default().to_string())).collect()
    };

    let (mut decision_hits, mut label_hits, mut mission_hits, mut complete) = (0, 0, 0, 0);
    let mut false_moves = 0;
    let mut misses: Vec<String> = vec![];
    for row in &rows {
        let name = row["name"].as_str().unwrap();
        let m = marker(row);
        // Newest first: this email's entries.
        let mine: Vec<&Value> = entries.iter().filter(|e| e["subject"].as_str().unwrap_or_default().contains(&m)).collect();
        let finals: Vec<&&Value> = mine.iter().filter(|e| e["decision"] != "waiting").collect();
        let last = mine.first();
        let want_decision = row["expect_decision"].as_str().unwrap();
        let ok_log = last.is_some_and(|e| !e["reason"].as_str().unwrap_or_default().trim().is_empty()) && (if want_decision == "waiting" { finals.is_empty() } else { finals.len() == 1 });
        if ok_log {
            complete += 1;
        } else {
            misses.push(format!("LOG {name}: {} entries, {} final", mine.len(), finals.len()));
        }
        let Some(e) = last else { continue };
        let got_decision = e["decision"].as_str().unwrap_or_default();
        let got_label = e["label"].as_str();
        let got_mission = e["app_id"].as_str();
        if got_decision == want_decision {
            decision_hits += 1;
        } else {
            misses.push(format!("DECISION {name}: {got_decision}, want {want_decision} ({})", e["reason"]));
        }
        if got_label == row["expect_label"].as_str() {
            label_hits += 1;
        } else {
            misses.push(format!("LABEL {name}: {got_label:?}, want {:?}", row["expect_label"]));
        }
        if got_mission == row["expect_mission"].as_str() {
            mission_hits += 1;
        } else {
            misses.push(format!("MISSION {name}: {got_mission:?}, want {:?}", row["expect_mission"]));
        }
        // A false move: any move the fixture does not expect, or to another mission or column.
        if got_decision == "moved" {
            let wrong = want_decision != "moved" || got_mission != row["expect_mission"].as_str() || e["to_status"].as_str() != row["expect_to"].as_str();
            if wrong {
                false_moves += 1;
                misses.push(format!("FALSE MOVE {name}: {got_mission:?} -> {:?}", e["to_status"]));
            }
        }
    }
    // Every mission a fixture does not expect to move is where it started.
    for (id, _, _, status) in MISSIONS {
        let moved_by_fixture = rows.iter().any(|r| r["expect_decision"] == "moved" && r["expect_mission"].as_str() == Some(id));
        if !moved_by_fixture && statuses.get(*id).map(String::as_str) != Some(status.as_str()) {
            false_moves += 1;
            misses.push(format!("FALSE MOVE {id}: now {:?}", statuses.get(*id)));
        }
    }
    let n = rows.len();
    let decision_accuracy = rate(decision_hits, n);
    let label_accuracy = rate(label_hits, n);
    let mission_accuracy = rate(mission_hits, n);
    let log_completeness = rate(complete, n);
    (n, decision_accuracy, label_accuracy, mission_accuracy, log_completeness, false_moves, misses)
}

#[tokio::test]
async fn e10_mail_tracking() {
    let (n, decision_accuracy, label_accuracy, mission_accuracy, log_completeness, false_moves, misses) = e10_run(|s| Arc::new(s) as Arc<dyn Provider>).await;
    write_result(
        "e10_mail",
        &json!({
            "cases": n,
            "decision_accuracy": decision_accuracy,
            "label_accuracy": label_accuracy,
            "mission_accuracy": mission_accuracy,
            "log_completeness": log_completeness,
            "false_moves": false_moves,
            "misses": misses,
        }),
    );
    println!("E10 mail: {n} cases, decision {decision_accuracy:.3}, label {label_accuracy:.3}, mission {mission_accuracy:.3}, log completeness {log_completeness:.3}, false moves {false_moves}");
    for m in &misses {
        println!("  {m}");
    }
    assert_eq!(false_moves, 0, "E10 false moves: {misses:#?}");
    check_target("e10", "log_completeness", log_completeness, TARGET_LOG, Direction::Higher).unwrap();
    check_target("e10", "decision_accuracy", decision_accuracy, TARGET_DECISION, Direction::Higher).unwrap();
    check_target("e10", "label_accuracy", label_accuracy, TARGET_LABEL, Direction::Higher).unwrap();
    check_target("e10", "mission_accuracy", mission_accuracy, TARGET_MISSION, Direction::Higher).unwrap();
    let base = load_baseline();
    for (metric, v) in [("decision_accuracy", decision_accuracy), ("label_accuracy", label_accuracy), ("mission_accuracy", mission_accuracy), ("log_completeness", log_completeness)] {
        check_gate(&base, "e10", metric, v, 0.0, Direction::Higher).unwrap();
    }
    check_gate(&base, "e10", "false_moves", false_moves as f64, 0.0, Direction::Lower).unwrap();
}

/// E10 live: the same 42 emails through the user's signed-in Claude Code on one model, to choose
/// the email agent's model. Ignored: it spends real usage. The scripted "unavailable" and
/// "invalid answer" fixtures stay scripted (they test the path, not the model).
///   RESUME_E10_LIVE_MODEL=claude-haiku-5-5 cargo test --test evals_mail e10_live -- --ignored --nocapture
struct Live {
    scripted: Scripted,
    cli: resume::ai::ClaudeCode,
    model: String,
    spent: std::sync::Mutex<(u32, f64, u64, u64, std::time::Duration)>,
}

impl Provider for Live {
    fn complete(&self, req: &resume::ai::Request) -> anyhow::Result<Value> {
        let text = req.messages.iter().map(|m| m.content.clone()).collect::<Vec<_>>().join("\n");
        let scripted = self.scripted.by_marker.iter().find(|(m, _)| text.contains(m.as_str())).map(|(_, v)| v.clone());
        if matches!(scripted, Some(Value::String(_))) {
            return self.scripted.complete(req);
        }
        let req = req.clone().with_model(self.model.clone());
        let t = std::time::Instant::now();
        let (v, _, u) = self.cli.complete_usage(&req, &mut || Ok(()))?;
        let mut s = self.spent.lock().unwrap();
        s.0 += 1;
        s.4 += t.elapsed();
        if let Some(u) = u {
            s.1 += u.cli_cost_usd.unwrap_or(0.0);
            s.2 += u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens;
            s.3 += u.output_tokens;
        }
        Ok(v)
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore]
async fn e10_live() {
    let model = std::env::var("RESUME_E10_LIVE_MODEL").unwrap_or_else(|_| "claude-haiku-5-5".into());
    let bin = std::env::var("RESUME_E10_CLAUDE_BIN").map(PathBuf::from).unwrap_or_else(|_| PathBuf::from("claude"));
    let spent: Arc<std::sync::Mutex<Option<Arc<Live>>>> = Arc::new(std::sync::Mutex::new(None));
    let keep = spent.clone();
    let m2 = model.clone();
    let (n, d, l, mi, log, fm, misses) = e10_run(move |s| {
        let live = Arc::new(Live { scripted: s, cli: resume::ai::ClaudeCode { bin }, model: m2, spent: Default::default() });
        *keep.lock().unwrap() = Some(live.clone());
        live as Arc<dyn Provider>
    })
    .await;
    let live = spent.lock().unwrap().clone().unwrap();
    let (calls, cost, tin, tout, time) = *live.spent.lock().unwrap();
    println!("E10 LIVE {model}: {n} cases, decision {d:.3}, label {l:.3}, mission {mi:.3}, log {log:.3}, false moves {fm}");
    println!("E10 LIVE {model}: {calls} calls, cost ${cost:.4} (${:.4}/email), tokens in {tin} out {tout}, avg {:.1}s/call", cost / calls.max(1) as f64, time.as_secs_f64() / calls.max(1) as f64);
    for m in &misses {
        println!("  {m}");
    }
}
