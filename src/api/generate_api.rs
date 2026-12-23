//! Generators API: cover letter, application answers and interview prep as cancellable jobs
//! with named steps and elapsed time; stored documents (DRAFT until approved), guarded edits,
//! approval, regeneration and the PDF. Errors are JSON `{error, retryable, field?}`. Nothing here
//! sends anything.
//!
//! - `POST /api/generate/{cover-letter|answers|interview-prep}` → 202 `{job_id, state, step}`
//! - `GET /api/generate/jobs/{id}`: state (running, done, failed, cancelled), step, steps,
//!   elapsed_ms, the document, or an error with `retryable`
//! - `DELETE /api/generate/jobs/{id}`: cancel (a cancelled job stores nothing)
//! - `GET /api/documents[?kind=&app_id=]`, `GET/PUT /api/documents/{id}`,
//!   `POST /api/documents/{id}/approve`, `POST /api/documents/{id}/regenerate`
//! - `GET /pdf/doc/{id}`: the PDF, watermarked DRAFT unless approved (`x-document-status`)

use crate::ai::Provider;
use crate::engine::Paths;
use crate::generate::document::{self as gd, DocKind, DocStatus, Draft, FieldError, GenInput, GeneratedDocument, PolishOutcome};
use crate::generate::render::{render_tex, RenderInput};
use crate::server::{lock, AppState};
use crate::tracker::{now_ms, valid_id};
use axum::body::Body;
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub struct GenerateConfig {
    /// Profile, lexicon and `output/` (PDFs go to `output/documents/`).
    pub paths: Paths,
    /// Tests: a fixed polish provider. None: the AI provider in use (Settings), taken per call.
    pub provider: Option<Arc<dyn Provider>>,
    /// How long a polish may take before the job fails with a retryable error.
    pub polish_timeout: Duration,
}

/// Step names, in the order a job can pass them.
pub const SELECTING: &str = "Selecting evidence";
pub const POLISHING: &str = "Polishing";
pub const CHECKING: &str = "Checking facts";
pub const RENDERING: &str = "Rendering PDF";

/// Jobs running at once; more is a 429 (retryable).
const MAX_RUNNING: usize = 4;
/// Finished jobs kept for polling.
const MAX_KEPT: usize = 50;

struct Job {
    kind: DocKind,
    state: &'static str,
    step: &'static str,
    steps: Vec<&'static str>,
    started: Instant,
    started_ms: u64,
    elapsed_ms: Option<u64>,
    document: Option<String>,
    error: Option<(String, bool)>,
    cancel: tokio::sync::watch::Sender<bool>,
}

impl Job {
    fn view(&self, id: &str, doc: Option<Value>) -> Value {
        json!({
            "id": id,
            "kind": self.kind.as_str(),
            "state": self.state,
            "step": self.step,
            "steps": self.steps,
            "started_ms": self.started_ms,
            "elapsed_ms": self.elapsed_ms.unwrap_or_else(|| self.started.elapsed().as_millis() as u64),
            "document": doc,
            "error": self.error.as_ref().map(|(m, r)| json!({ "message": m, "retryable": r })),
        })
    }
}

pub struct GenerateState {
    pub(crate) cfg: GenerateConfig,
    jobs: Mutex<HashMap<String, Job>>,
    seq: AtomicU64,
    /// One PDF render at a time.
    rendering: Mutex<()>,
}

impl GenerateState {
    pub fn new(cfg: GenerateConfig) -> Self {
        GenerateState { cfg, jobs: Mutex::new(HashMap::new()), seq: AtomicU64::new(0), rendering: Mutex::new(()) }
    }

    fn new_id(&self, prefix: &str) -> String {
        format!("{prefix}-{}-{}", now_ms(), self.seq.fetch_add(1, Ordering::Relaxed) + 1)
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/generate/{kind}", post(start))
        .route("/api/generate/jobs/{id}", get(job).delete(cancel))
        .route("/api/documents", get(list))
        .route("/api/documents/{id}", get(get_doc).put(edit))
        .route("/api/documents/{id}/approve", post(approve))
        .route("/api/documents/{id}/regenerate", post(regenerate))
        .route("/pdf/doc/{id}", get(pdf))
}

// ------------------------------------------------------------------ errors

/// A JSON error: `{error, retryable, field?}`.
struct GenError {
    status: StatusCode,
    message: String,
    retryable: bool,
    field: Option<&'static str>,
}

impl IntoResponse for GenError {
    fn into_response(self) -> Response {
        let mut v = json!({ "error": self.message, "retryable": self.retryable });
        if let Some(f) = self.field {
            v["field"] = json!(f);
        }
        (self.status, Json(v)).into_response()
    }
}

type GenResult<T> = Result<T, GenError>;

fn err(status: StatusCode, message: impl Into<String>) -> GenError {
    GenError { status, message: message.into(), retryable: false, field: None }
}

fn not_found(what: &str) -> GenError {
    err(StatusCode::NOT_FOUND, format!("{what} not found"))
}

fn internal(e: impl std::fmt::Display) -> GenError {
    GenError { status: StatusCode::INTERNAL_SERVER_ERROR, message: e.to_string(), retryable: true, field: None }
}

fn field_error(e: FieldError) -> GenError {
    let status = if e.too_large { StatusCode::PAYLOAD_TOO_LARGE } else { StatusCode::BAD_REQUEST };
    GenError { status, message: e.message, retryable: false, field: Some(e.field) }
}

fn json_rejection(r: JsonRejection) -> GenError {
    let status = r.status();
    let message = if status == StatusCode::PAYLOAD_TOO_LARGE {
        "the request is too large (at most 256 KB)".to_string()
    } else {
        format!("the request is not valid: {}", r.body_text())
    };
    let status = if status == StatusCode::PAYLOAD_TOO_LARGE { status } else { StatusCode::BAD_REQUEST };
    err(status, message)
}

fn gs(st: &AppState) -> GenResult<&GenerateState> {
    st.generate().ok_or_else(|| err(StatusCode::NOT_FOUND, "the generators are not enabled"))
}

fn load(g: &GenerateState) -> GenResult<(crate::profile::Profile, crate::keywords::Lexicon, String)> {
    let (p, lex) = g.cfg.paths.load().map_err(|e| err(StatusCode::INTERNAL_SERVER_ERROR, format!("could not read your profile: {e:#}")))?;
    let raw = std::fs::read_to_string(&g.cfg.paths.profile).unwrap_or_default();
    Ok((p, lex, raw))
}

fn get_document(st: &AppState, id: &str) -> GenResult<GeneratedDocument> {
    if !valid_id(id) {
        return Err(not_found("document"));
    }
    st.store().with(|s| s.documents().get(id)).map_err(internal)?.ok_or_else(|| not_found("document"))
}

/// Write `d` only if the stored document is still at `version` (checked in the same
/// transaction, so two edits never overwrite each other).
fn write_if_version(st: &AppState, d: &GeneratedDocument, version: u64, conflict: &str) -> GenResult<()> {
    #[derive(PartialEq)]
    enum Out {
        Written,
        Missing,
        Moved,
    }
    let out = st
        .store()
        .with(|s| {
            s.transaction(|s| {
                let repo = s.documents();
                Ok(match repo.get(&d.id)? {
                    None => Out::Missing,
                    Some(cur) if cur.updated_ms != version => Out::Moved,
                    Some(_) => {
                        repo.update(d)?;
                        Out::Written
                    }
                })
            })
        })
        .map_err(internal)?;
    match out {
        Out::Written => Ok(()),
        Out::Missing => Err(not_found("document")),
        Out::Moved => Err(err(StatusCode::CONFLICT, conflict)),
    }
}

// ------------------------------------------------------------------ views

fn doc_view(d: &GeneratedDocument) -> Value {
    json!({
        "id": d.id,
        "kind": d.kind.as_str(),
        "label": d.kind.label(),
        "app_id": d.app_id,
        "job": d.job,
        "company": d.inputs.company,
        "role": d.inputs.role,
        "questions": d.inputs.questions,
        "status": d.status,
        "watermarked": d.status != DocStatus::Approved,
        "body": d.body,
        "word_count": gd::word_count(&d.body),
        "covered": d.covered,
        "missing": d.missing,
        "notes": d.notes,
        "items": d.items,
        "guard": d.guard,
        "polished": d.polished,
        "inputs_hash": d.inputs_hash,
        "version": d.updated_ms,
        "created_ms": d.created_ms,
        "updated_ms": d.updated_ms,
        "approved_ms": d.approved_ms,
        "edited": d.edited_ms.is_some(),
        "edited_ms": d.edited_ms,
        "pdf_url": format!("/pdf/doc/{}", d.id),
    })
}

// ------------------------------------------------------------------ starting jobs

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GenReq {
    #[serde(default)]
    jd: Option<String>,
    #[serde(default)]
    app_id: Option<String>,
    #[serde(default)]
    job: Option<String>,
    #[serde(default)]
    company: Option<String>,
    #[serde(default)]
    role: Option<String>,
    #[serde(default)]
    questions: Vec<String>,
    #[serde(default)]
    polish: bool,
    #[serde(default)]
    pdf: bool,
}

/// What a job writes to: a new document (with its application link and job name) or an
/// existing one (regenerate) at the version it was read at, so a job never overwrites an edit
/// or approval that lands while it runs.
#[derive(Clone)]
struct Target {
    app_id: Option<String>,
    job: String,
    existing: Option<(String, u64)>,
}

async fn start(State(st): State<AppState>, Path(kind): Path<String>, body: Result<Json<GenReq>, JsonRejection>) -> GenResult<Response> {
    let g = gs(&st)?;
    let kind = DocKind::from_slug(&kind).ok_or_else(|| not_found("generator"))?;
    let Json(req) = body.map_err(json_rejection)?;
    let app = match req.app_id.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
        Some(id) => Some(if valid_id(id) { st.application(id) } else { None }.ok_or_else(|| not_found("application"))?),
        None => None,
    };
    let jd = match (req.jd.as_deref().filter(|j| !j.trim().is_empty()), &app) {
        (Some(j), _) => j.to_string(),
        (None, Some(a)) => read_app_jd(&st, &a.jd_file).ok_or_else(|| GenError {
            status: StatusCode::BAD_REQUEST,
            message: "jd: this application's job description could not be read; paste the jd instead".into(),
            retryable: false,
            field: Some("jd"),
        })?,
        (None, None) if req.jd.is_some() => return Err(field_error(gd::validate(kind, &GenInput::default()).unwrap_err())),
        (None, None) => {
            return Err(GenError {
                status: StatusCode::BAD_REQUEST,
                message: "jd is missing: paste the job description or pick an application".into(),
                retryable: false,
                field: Some("jd"),
            })
        }
    };
    let (role, company) = crate::store::missions::draft_role_company(app.as_ref(), req.role.as_deref(), req.company.as_deref());
    let input = gd::validate(kind, &GenInput { jd, company, role, questions: req.questions.clone() }).map_err(field_error)?;
    let job_name = req
        .job
        .clone()
        .filter(|j| !j.trim().is_empty())
        .or_else(|| app.as_ref().map(|a| a.job.clone()))
        .or_else(|| input.role.clone())
        .or_else(|| input.company.clone())
        .unwrap_or_else(|| kind.label().to_string());
    let job_name: String = job_name.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).take(120).collect();
    let target = Target { app_id: app.map(|a| a.id), job: job_name, existing: None };
    spawn(&st, g, kind, input, req.polish, req.pdf, target)
}

/// A JD file of an application, only from inside `jobs/`.
fn read_app_jd(st: &AppState, file: &std::path::Path) -> Option<String> {
    let root = st.jobs_dir().canonicalize().ok()?;
    let canon = file.canonicalize().ok()?;
    if !canon.starts_with(&root) {
        return None;
    }
    std::fs::read_to_string(canon).ok().filter(|s| !s.trim().is_empty())
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct RegenReq {
    #[serde(default)]
    polish: bool,
    #[serde(default)]
    pdf: bool,
    /// Replace approved or hand-edited text.
    #[serde(default)]
    confirm: bool,
    /// The version the user is regenerating from (a stale one is refused).
    #[serde(default)]
    version: Option<u64>,
}

/// Regenerating raced an edit, an approval or a delete: what the job reports.
const REGEN_MOVED: &str = "The document changed while it was being regenerated (it was edited, approved or deleted). Your change is kept; regenerate again to replace it.";

async fn regenerate(State(st): State<AppState>, Path(id): Path<String>, body: Result<Json<RegenReq>, JsonRejection>) -> GenResult<Response> {
    let g = gs(&st)?;
    let d = get_document(&st, &id)?;
    let Json(req) = body.map_err(json_rejection)?;
    if req.version.is_some_and(|v| v != d.updated_ms) {
        return Err(err(StatusCode::CONFLICT, "the document changed since you opened it; reload it, then regenerate again"));
    }
    if !req.confirm {
        let what = if d.status == DocStatus::Approved {
            Some("approved")
        } else if d.edited_ms.is_some() {
            Some("edited by hand")
        } else {
            None
        };
        if let Some(what) = what {
            return Err(err(
                StatusCode::CONFLICT,
                format!("This document was {what}; regenerating replaces its text with a new draft. Confirm to replace it (send confirm: true)."),
            ));
        }
    }
    let target = Target { app_id: d.app_id.clone(), job: d.job.clone(), existing: Some((d.id.clone(), d.updated_ms)) };
    spawn(&st, g, d.kind, d.inputs.clone(), req.polish, req.pdf, target)
}

fn spawn(st: &AppState, g: &GenerateState, kind: DocKind, input: GenInput, polish: bool, pdf: bool, target: Target) -> GenResult<Response> {
    let id = spawn_job(st, g, kind, input, polish, pdf, target)?;
    Ok((StatusCode::ACCEPTED, Json(json!({ "job_id": id, "state": "running", "step": SELECTING }))).into_response())
}

/// The assistant's `document.generate` (assistant-full-coverage C2): the same job as
/// `POST /api/generate/{kind}` for an application (its JD, role and company), not polished.
/// Returns the job id.
pub(crate) fn start_job(st: &AppState, kind: DocKind, app_id: &str, questions: Vec<String>) -> Result<String, String> {
    let g = gs(st).map_err(|e| e.message)?;
    let app = (if valid_id(app_id) { st.application(app_id) } else { None }).ok_or("there's no such application")?;
    let jd = read_app_jd(st, &app.jd_file).ok_or("this application's job description could not be read")?;
    let (role, company) = crate::store::missions::draft_role_company(Some(&app), None, None);
    let input = gd::validate(kind, &GenInput { jd, company, role, questions }).map_err(|e| field_error(e).message)?;
    let target = Target { app_id: Some(app.id.clone()), job: app.job.chars().take(120).collect(), existing: None };
    spawn_job(st, g, kind, input, false, false, target).map_err(|e| e.message)
}

/// The assistant's `document.regenerate`: the same job as `POST /api/documents/{id}/regenerate`
/// with `confirm` (the card said it replaces the text) at the version the card showed.
pub(crate) fn regenerate_job(st: &AppState, id: &str, version: u64) -> Result<String, String> {
    let g = gs(st).map_err(|e| e.message)?;
    let d = get_document(st, id).map_err(|e| e.message)?;
    if d.updated_ms != version {
        return Err("the document changed since; ask again".into());
    }
    let target = Target { app_id: d.app_id.clone(), job: d.job.clone(), existing: Some((d.id.clone(), d.updated_ms)) };
    spawn_job(st, g, d.kind, d.inputs.clone(), false, false, target).map_err(|e| e.message)
}

/// A stored document (the assistant's cards read it).
pub(crate) fn document(st: &AppState, id: &str) -> Option<GeneratedDocument> {
    get_document(st, id).ok()
}

fn spawn_job(st: &AppState, g: &GenerateState, kind: DocKind, input: GenInput, polish: bool, pdf: bool, target: Target) -> GenResult<String> {
    let (tx, rx) = tokio::sync::watch::channel(false);
    let id = g.new_id("gen");
    {
        let mut jobs = lock(&g.jobs);
        if jobs.values().filter(|j| j.state == "running").count() >= MAX_RUNNING {
            return Err(GenError {
                status: StatusCode::TOO_MANY_REQUESTS,
                message: format!("{MAX_RUNNING} documents are being generated already; wait for one to finish, then try again"),
                retryable: true,
                field: None,
            });
        }
        if jobs.len() >= MAX_KEPT {
            let mut done: Vec<(u64, String)> = jobs.iter().filter(|(_, j)| j.state != "running").map(|(k, j)| (j.started_ms, k.clone())).collect();
            done.sort();
            for (_, k) in done.into_iter().take(jobs.len() + 1 - MAX_KEPT) {
                jobs.remove(&k);
            }
        }
        jobs.insert(
            id.clone(),
            Job {
                kind,
                state: "running",
                step: SELECTING,
                steps: vec![SELECTING],
                started: Instant::now(),
                started_ms: now_ms(),
                elapsed_ms: None,
                document: None,
                error: None,
                cancel: tx,
            },
        );
    }
    let st2 = st.clone();
    let id2 = id.clone();
    tokio::spawn(async move { run(st2, id2, kind, input, polish, pdf, target, rx).await });
    Ok(id)
}

// ------------------------------------------------------------------ running jobs

fn set_step(g: &GenerateState, id: &str, step: &'static str) {
    if let Some(j) = lock(&g.jobs).get_mut(id).filter(|j| j.state == "running") {
        j.step = step;
        j.steps.push(step);
    }
}

/// End a running job (a cancelled one stays cancelled).
fn finish(g: &GenerateState, id: &str, state: &'static str, document: Option<String>, error: Option<(String, bool)>) {
    if let Some(j) = lock(&g.jobs).get_mut(id).filter(|j| j.state == "running") {
        j.state = state;
        j.elapsed_ms = Some(j.started.elapsed().as_millis() as u64);
        j.document = document;
        j.error = error;
    }
}

fn running(g: &GenerateState, id: &str) -> bool {
    lock(&g.jobs).get(id).is_some_and(|j| j.state == "running")
}

#[allow(clippy::too_many_arguments)]
async fn run(st: AppState, id: String, kind: DocKind, input: GenInput, polish: bool, pdf: bool, target: Target, mut cancel: tokio::sync::watch::Receiver<bool>) {
    let Some(g) = st.generate() else { return };
    // 1. Selecting evidence: the deterministic draft.
    let st2 = st.clone();
    let input2 = input.clone();
    let drafted = tokio::task::spawn_blocking(move || -> Result<(Draft, String, crate::ai::Request), String> {
        let g = st2.generate().ok_or("the generators are not enabled")?;
        let (p, lex, raw) = load(g).map_err(|e| e.message)?;
        let d = gd::draft(kind, &p, &lex, &input2).map_err(|e| format!("{e:#}"))?;
        // Built here, where the profile is at hand: contact details are masked out of it.
        let req = gd::polish_call(kind, &d, &input2, &p);
        Ok((d, gd::inputs_hash(kind, &input2, &raw), req))
    })
    .await;
    let (mut draft, hash, polish_req) = match drafted {
        Ok(Ok(x)) => x,
        Ok(Err(e)) => return finish(g, &id, "failed", None, Some((e, false))),
        Err(e) => return finish(g, &id, "failed", None, Some((format!("generation stopped unexpectedly: {e}"), true))),
    };
    // 2. Polishing (optional): cancellable, with a timeout.
    let mut polished: Option<String> = None;
    let mut outcome = PolishOutcome::NotRequested;
    let mut failure: Option<String> = None;
    if polish {
        let provider = g.cfg.provider.clone().or_else(|| st.ai_provider());
        match provider {
            None => outcome = PolishOutcome::Unavailable { note: gd::POLISH_UNAVAILABLE.into() },
            Some(p) => {
                set_step(g, &id, POLISHING);
                let call = tokio::task::spawn_blocking(move || p.complete(&polish_req).and_then(|v| gd::polished_text(&v)));
                let timeout = g.cfg.polish_timeout;
                tokio::select! {
                    r = tokio::time::timeout(timeout, call) => match r {
                        Ok(Ok(Ok(text))) => polished = Some(text),
                        Ok(Ok(Err(e))) => {
                            let note = gd::polish_failed(&e);
                            failure = Some(note.clone());
                            outcome = PolishOutcome::Failed { note };
                        }
                        Ok(Err(e)) => {
                            let note = format!("Polish stopped unexpectedly ({e}). The deterministic draft is kept; try again.");
                            failure = Some(note.clone());
                            outcome = PolishOutcome::Failed { note };
                        }
                        Err(_) => {
                            let note = format!("The polish took too long (over {} s). The deterministic draft is kept; try again.", timeout.as_secs_f32().ceil());
                            failure = Some(note.clone());
                            outcome = PolishOutcome::Failed { note };
                        }
                    },
                    _ = cancel.changed() => return,
                }
            }
        }
    }
    if *cancel.borrow() || !running(g, &id) {
        return;
    }
    // 3. Checking facts: the polish only replaces the draft when it passes the guard; the final
    //    text is checked again before it is stored.
    set_step(g, &id, CHECKING);
    let st2 = st.clone();
    let id2 = id.clone();
    let input2 = input.clone();
    let stored = tokio::task::spawn_blocking(move || -> Result<String, (String, bool)> {
        let g = st2.generate().ok_or(("the generators are not enabled".to_string(), false))?;
        let (p, lex, _) = load(g).map_err(|e| (e.message, false))?;
        let (guard, outcome) = gd::check_facts(kind, &mut draft, polished.as_deref(), outcome, polish, &p, &lex, &input2)
            .map_err(|problem| (format!("the text failed the fact guard ({problem}); nothing was stored"), false))?;
        // Store only while the job still runs (a cancel takes the same lock first).
        let jobs = lock(&g.jobs);
        if jobs.get(&id2).is_none_or(|j| j.state != "running") {
            return Err(("cancelled".into(), false));
        }
        let now = now_ms();
        let doc_id = st2
            .store()
            .with(|s| {
                s.transaction(|s| {
                    let repo = s.documents();
                    if let Some((existing, version)) = &target.existing {
                        // Only the version the job was started from is replaced.
                        let Some(mut d) = repo.get(existing)?.filter(|d| d.updated_ms == *version) else {
                            return Ok(None);
                        };
                        d.inputs_hash = hash;
                        d.body = draft.body.clone();
                        d.status = DocStatus::Draft;
                        d.approved_ms = None;
                        d.guard = guard;
                        d.covered = draft.covered.clone();
                        d.missing = draft.gaps.clone();
                        d.notes = draft.notes.clone();
                        d.items = draft.items.clone();
                        d.polished = outcome == PolishOutcome::Applied;
                        d.updated_ms = now.max(d.updated_ms + 1);
                        d.edited_ms = None;
                        repo.update(&d)?;
                        return Ok(Some(d.id));
                    }
                    let d = GeneratedDocument::new_draft(g.new_id("doc"), target.app_id.clone(), target.job.clone(), hash, input2.clone(), &draft, guard, now);
                    repo.insert(&d)?;
                    Ok(Some(d.id))
                })
            })
            .map_err(|e| (format!("the document could not be saved: {e:#}"), true))?;
        drop(jobs);
        doc_id.ok_or_else(|| (REGEN_MOVED.to_string(), true))
    })
    .await;
    let doc_id = match stored {
        Ok(Ok(d)) => d,
        Ok(Err((m, _))) if m == "cancelled" => return,
        Ok(Err((m, retry))) => return finish(g, &id, "failed", None, Some((m, retry))),
        Err(e) => return finish(g, &id, "failed", None, Some((format!("generation stopped unexpectedly: {e}"), true))),
    };
    if let Some(note) = failure {
        // The provider failed or timed out: the deterministic draft is stored and the job says so.
        return finish(g, &id, "failed", Some(doc_id), Some((note, true)));
    }
    // 4. Rendering PDF (optional).
    if pdf {
        set_step(g, &id, RENDERING);
        let st2 = st.clone();
        let doc2 = doc_id.clone();
        let rendered = tokio::task::spawn_blocking(move || render_pdf(&st2, &doc2)).await;
        match rendered {
            Ok(Ok(_)) => {}
            Ok(Err(e)) => return finish(g, &id, "failed", Some(doc_id), Some((e.message, true))),
            Err(e) => return finish(g, &id, "failed", Some(doc_id), Some((format!("rendering stopped unexpectedly: {e}"), true))),
        }
    }
    finish(g, &id, "done", Some(doc_id), None);
}

async fn job(State(st): State<AppState>, Path(id): Path<String>) -> GenResult<Json<Value>> {
    let g = gs(&st)?;
    let (doc_id, view) = {
        let jobs = lock(&g.jobs);
        let j = jobs.get(&id).ok_or_else(|| not_found("job"))?;
        (j.document.clone(), j.view(&id, None))
    };
    let mut view = view;
    if let Some(d) = doc_id {
        let doc = st.store().with(|s| s.documents().get(&d)).map_err(internal)?;
        view["document"] = doc.as_ref().map(doc_view).unwrap_or(Value::Null);
    }
    Ok(Json(view))
}

async fn cancel(State(st): State<AppState>, Path(id): Path<String>) -> GenResult<Json<Value>> {
    let g = gs(&st)?;
    let mut jobs = lock(&g.jobs);
    let j = jobs.get_mut(&id).ok_or_else(|| not_found("job"))?;
    if j.state == "running" {
        j.state = "cancelled";
        j.elapsed_ms = Some(j.started.elapsed().as_millis() as u64);
        let _ = j.cancel.send(true);
    }
    Ok(Json(j.view(&id, None)))
}

// ------------------------------------------------------------------ documents

#[derive(Deserialize)]
struct ListQuery {
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    app_id: Option<String>,
}

async fn list(State(st): State<AppState>, Query(q): Query<ListQuery>) -> GenResult<Json<Value>> {
    gs(&st)?;
    let kind = match q.kind.as_deref().filter(|k| !k.is_empty()) {
        Some(k) => Some(DocKind::from_slug(k).ok_or_else(|| GenError {
            status: StatusCode::BAD_REQUEST,
            message: "kind must be cover_letter, answers or interview_prep".into(),
            retryable: false,
            field: Some("kind"),
        })?),
        None => None,
    };
    let docs = st.store().with(|s| s.documents().list(kind, q.app_id.as_deref().filter(|a| !a.is_empty()))).map_err(internal)?;
    Ok(Json(json!({ "documents": docs.iter().map(doc_view).collect::<Vec<_>>() })))
}

async fn get_doc(State(st): State<AppState>, Path(id): Path<String>) -> GenResult<Json<Value>> {
    gs(&st)?;
    Ok(Json(doc_view(&get_document(&st, &id)?)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditReq {
    body: String,
    version: u64,
}

/// The note an edit of an approved document leaves.
const EDITED_AFTER_APPROVAL: &str = "Edited after approval: it is a draft again. Review it and approve it before you use it.";

async fn edit(State(st): State<AppState>, Path(id): Path<String>, body: Result<Json<EditReq>, JsonRejection>) -> GenResult<Json<Value>> {
    let g = gs(&st)?;
    let mut d = get_document(&st, &id)?;
    let Json(req) = body.map_err(json_rejection)?;
    let text = req.body.replace("\r\n", "\n").trim_end().to_string();
    if text.chars().count() > gd::MAX_BODY_CHARS {
        return Err(GenError {
            status: StatusCode::PAYLOAD_TOO_LARGE,
            message: format!("body is too long: at most {} characters", gd::MAX_BODY_CHARS),
            retryable: false,
            field: Some("body"),
        });
    }
    if text.trim().is_empty() || text.contains('\0') {
        return Err(GenError { status: StatusCode::BAD_REQUEST, message: "body is empty".into(), retryable: false, field: Some("body") });
    }
    const MOVED: &str = "the document changed since you opened it; reload it, then edit again";
    if req.version != d.updated_ms {
        return Err(err(StatusCode::CONFLICT, MOVED));
    }
    if text == d.body {
        return Ok(Json(doc_view(&d)));
    }
    let (p, lex, _) = load(g)?;
    if let Some(problem) = gd::fact_problem(d.kind, &text, &p, &lex, &d.inputs) {
        return Err(GenError {
            status: StatusCode::UNPROCESSABLE_ENTITY,
            message: format!("Edit refused: it {problem}. The stored text is unchanged."),
            retryable: false,
            field: Some("body"),
        });
    }
    if d.status == DocStatus::Approved && !d.notes.iter().any(|n| n == EDITED_AFTER_APPROVAL) {
        d.notes.push(EDITED_AFTER_APPROVAL.into());
    }
    d.body = text;
    d.status = DocStatus::Draft;
    d.approved_ms = None;
    d.updated_ms = now_ms().max(d.updated_ms + 1);
    d.edited_ms = Some(d.updated_ms);
    d.guard.ok = true;
    d.guard.problem = None;
    write_if_version(&st, &d, req.version, MOVED)?;
    Ok(Json(doc_view(&d)))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ApproveReq {
    #[serde(default)]
    confirm: bool,
    #[serde(default)]
    version: Option<u64>,
}

async fn approve(State(st): State<AppState>, Path(id): Path<String>, body: Result<Json<ApproveReq>, JsonRejection>) -> GenResult<Json<Value>> {
    let g = gs(&st)?;
    let mut d = get_document(&st, &id)?;
    let Json(req) = body.map_err(json_rejection)?;
    if !req.confirm {
        return Err(GenError {
            status: StatusCode::BAD_REQUEST,
            message: "confirm that you reviewed this exact text before approving it".into(),
            retryable: false,
            field: Some("confirm"),
        });
    }
    let Some(version) = req.version else {
        return Err(GenError { status: StatusCode::BAD_REQUEST, message: "version: name the version of the text you are approving".into(), retryable: false, field: Some("version") });
    };
    const MOVED: &str = "the text changed since you reviewed it; review the latest text, then approve";
    if version != d.updated_ms {
        return Err(err(StatusCode::CONFLICT, MOVED));
    }
    // The guard runs again: approval never lets an unguarded text through.
    let (p, lex, _) = load(g)?;
    if let Some(problem) = gd::fact_problem(d.kind, &d.body, &p, &lex, &d.inputs) {
        return Err(GenError { status: StatusCode::UNPROCESSABLE_ENTITY, message: format!("Cannot approve: the text {problem}."), retryable: false, field: Some("body") });
    }
    if d.status != DocStatus::Approved {
        // An approval is a new version, so a regenerate job (or any client) holding the
        // pre-approval version can never overwrite it.
        let now = now_ms();
        d.status = DocStatus::Approved;
        d.approved_ms = Some(now);
        d.updated_ms = now.max(d.updated_ms + 1);
        write_if_version(&st, &d, version, MOVED)?;
        // The kind and id only: never the text, the company or the role.
        let summary = format!("{} approved", d.kind.label());
        crate::privacy_api::audit_after(&st, crate::store::audit::AuditKind::Approval, &summary, Some(&d.id));
    }
    Ok(Json(doc_view(&d)))
}

// ------------------------------------------------------------------ PDF

/// "CoverLetter", "Answers", "InterviewPrep".
fn file_kind(k: DocKind) -> &'static str {
    match k {
        DocKind::CoverLetter => "CoverLetter",
        DocKind::Answers => "Answers",
        DocKind::InterviewPrep => "InterviewPrep",
    }
}

/// Render a document to `output/documents/<First>-<Kind>-<Job>-<id>.pdf` (re-rendered when the
/// text or the status changed since the last render). Returns the PDF and the status it shows.
fn render_pdf(st: &AppState, id: &str) -> GenResult<(PathBuf, DocStatus)> {
    let g = gs(st)?;
    let _one = lock(&g.rendering);
    let d = get_document(st, id)?;
    let (p, _, _) = load(g)?;
    let dir = g.cfg.paths.out.join("documents");
    let stem = format!("{}-{}-{}-{}", crate::engine::slugify(&p.basics.first_name), file_kind(d.kind), crate::engine::slugify(&d.job), d.id.trim_start_matches("doc-"));
    let pdf = dir.join(format!("{stem}.pdf"));
    let key_file = dir.join(format!(".{stem}.key"));
    let key = format!("{}:{}:{}", d.updated_ms, d.inputs_hash, if d.status == DocStatus::Approved { "approved" } else { "draft" });
    if pdf.exists() && std::fs::read_to_string(&key_file).ok().as_deref() == Some(key.as_str()) {
        return Ok((pdf, d.status));
    }
    let build = dir.join("build").join(&d.id);
    std::fs::create_dir_all(&build).map_err(internal)?;
    let tex_path = build.join(format!("{stem}.tex"));
    let title = match (d.inputs.role.as_deref(), d.inputs.company.as_deref()) {
        (Some(r), Some(c)) => format!("{}: {r} at {c}", d.kind.label()),
        (Some(r), None) => format!("{}: {r}", d.kind.label()),
        _ => format!("{}: {}", d.kind.label(), d.job),
    };
    let date = crate::lor_api::date_today();
    let approved = d.status == DocStatus::Approved;
    let tex = render_tex(&RenderInput { kind: d.kind, body: &d.body, gaps: &d.missing, title: &title, date: &date, approved }, &p);
    std::fs::write(&tex_path, tex).map_err(internal)?;
    crate::engine::compile_tex(&tex_path, &build).map_err(|e| GenError {
        status: StatusCode::UNPROCESSABLE_ENTITY,
        message: format!("the PDF could not be rendered: {}", format!("{e:#}").chars().take(300).collect::<String>()),
        retryable: true,
        field: None,
    })?;
    std::fs::copy(build.join(format!("{stem}.pdf")), &pdf).map_err(internal)?;
    // Keep the .tex next to the PDF, as for resumes.
    let _ = std::fs::copy(&tex_path, dir.join(format!("{stem}.tex")));
    std::fs::write(&key_file, key).map_err(internal)?;
    Ok((pdf, d.status))
}

async fn pdf(State(st): State<AppState>, Path(id): Path<String>) -> GenResult<Response> {
    let g = gs(&st)?;
    get_document(&st, &id)?;
    let st2 = st.clone();
    let (path, status) = tokio::task::spawn_blocking(move || render_pdf(&st2, &id)).await.map_err(internal)??;
    let root = g.cfg.paths.out.join("documents").canonicalize().map_err(|_| not_found("document"))?;
    let canon = path.canonicalize().map_err(|_| not_found("document"))?;
    if !canon.starts_with(&root) || !canon.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf")) {
        return Err(not_found("document"));
    }
    let bytes = tokio::fs::read(&canon).await.map_err(|_| not_found("document"))?;
    let mut h = HeaderMap::new();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/pdf"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert("x-document-status", HeaderValue::from_static(if status == DocStatus::Approved { "approved" } else { "draft" }));
    let name: String = canon.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default().chars().filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c)).collect();
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&format!("inline; filename=\"{name}\"")).map_err(internal)?);
    Ok((h, Body::from(bytes)).into_response())
}
