//! Privacy and data (P6 T1): export everything, delete everything, and read the audit log.
//!
//! - `POST /api/export`: the backup zip (`store::backup_zip`), which Import and Restore read back;
//!   `?format=json` is the readable bundle (tables, profile, built PDFs) instead. Both audited.
//! - `POST /api/import/check` (one multipart part named `file`): unpacks a backup beside the data
//!   and answers `{id, made_ms, name, now, backup}` without changing anything; `DELETE` forgets it.
//! - `POST /api/import/replace {id}`: replaces all data with the checked backup. Everything here is
//!   first saved to `<data dir>/backups/<ts>/bullmastiff-before-import.zip`, itself importable; if
//!   that or anything before the rows' commit fails, nothing changes.
//! - `POST /api/delete-all`: needs `{"confirm": "delete everything"}`; backs up to
//!   `<data dir>/backups/<ts>/`, clears the store, removes the uploaded resumes in
//!   `<data dir>/sources/` (not backed up: add-onboarding-sources D26), and returns the app to
//!   the first-run gate. Auto-apply's session is cancelled first, and its Brave profile
//!   (`apply-browser/`) and screenshots (`apply/`) are removed (add-auto-apply D22).
//! - `GET /api/audit-log?kind=&limit=&cursor=`: newest first. The log is append-only: there is no
//!   route to change or remove an entry; entries leave only with a full delete.
//!
//! - `POST /api/import` (desktop-first-run D3): restore a backup zip (one multipart part named
//!   `file`, at most [`IMPORT_MAX_BYTES`] uploaded and unpacked) into a new data folder: unpacked
//!   into a private staging folder, dry-run (`store::restore`), then applied. Answers
//!   `{ok, dry_run: {tables}, restored, account, profile, sources}`; errors carry a `code`:
//!   `bad_zip`, `unsafe_entry` (400), `too_large` (413), `not_new` or `busy` (409).
//! - `POST /api/import/folder {from, live_ports?}`: copy an existing Bullmastiff folder in through
//!   `resume migrate-data` into a staging folder, then apply it the same way. An event stream like
//!   `POST /api/migrate`: `progress` (`{step, message}`; the last step is `restore`), then `done`
//!   or `error`. The source is never written.
//!
//! Both work only in a NEW data folder: no applications, and no account or one whose first-run
//! setup is not done. A data folder in use (any account from before desktop-first-run, or a
//! finished setup) is refused with `not_new` and left unchanged. Neither needs an account.
//!
//! The `audit*` helpers are how the other routers record sends, approvals and profile edits.

use crate::server::{bad, internal, ApiError, ApiResult, AppState};
use crate::store::audit::{AuditKind, AuditOutcome, AuditPage, MAX_PAGE};
use crate::store::backup_zip::{self, Contents, FileSwap, Folders};
use crate::store::privacy::{self, DELETE_PHRASE};
use axum::body::Bytes;
use axum::extract::{Query, State};
use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

const DEFAULT_PAGE: usize = 50;
/// The backup made before an import replaces the data.
pub const BEFORE_IMPORT: &str = "bullmastiff-before-import.zip";

pub struct PrivacyConfig {
    /// The data directory (backups go under `backups/` in it).
    pub data_dir: PathBuf,
    /// profile.toml, exported and backed up with the store.
    pub profile: PathBuf,
}

pub struct PrivacyState {
    cfg: PrivacyConfig,
    /// One export or delete at a time.
    busy: tokio::sync::Mutex<()>,
}

impl PrivacyState {
    pub fn new(cfg: PrivacyConfig) -> Self {
        PrivacyState { cfg, busy: tokio::sync::Mutex::new(()) }
    }

    /// The data folder (pre-update backups live under its `backups/`).
    pub(crate) fn data_dir(&self) -> &std::path::Path {
        &self.cfg.data_dir
    }
}

/// The restore cap: the upload, and again everything it unpacks to (design D3).
pub const IMPORT_MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// Restore a backup and folder import (`AppState::enable_restore`).
#[derive(Clone)]
pub struct RestoreConfig {
    pub data_dir: PathBuf,
    /// profile.toml, replaced by the backup's.
    pub profile: PathBuf,
    /// Upload and unpacked size cap (tests lower it).
    pub max_bytes: u64,
    /// One restore at a time.
    busy: Arc<tokio::sync::Mutex<()>>,
    /// The backup unpacked by the last check, waiting for its replace.
    checked: Arc<std::sync::Mutex<Option<Checked>>>,
}

/// A backup that was unpacked and checked. Dropping it removes the files.
struct Checked {
    id: String,
    data: PathBuf,
    _staging: Staging,
}

impl RestoreConfig {
    pub fn new(data_dir: PathBuf, profile: PathBuf) -> Self {
        // A staging folder left by a crash goes first.
        crate::store::restore::sweep(&data_dir);
        RestoreConfig { data_dir, profile, max_bytes: IMPORT_MAX_BYTES, busy: Arc::default(), checked: Arc::default() }
    }
}

pub fn routes() -> Router<AppState> {
    Router::new()
        // The cap is counted by the handler while the upload streams to disk.
        .route("/api/import", post(restore).layer(axum::extract::DefaultBodyLimit::disable()))
        .route("/api/import/folder", post(import_folder))
        .route("/api/import/check", post(check_import).delete(forget_import).layer(axum::extract::DefaultBodyLimit::disable()))
        .route("/api/import/replace", post(replace_import))
        .route("/api/export", post(export))
        .route("/api/delete-all", post(delete_all))
        .route("/api/audit-log", get(audit_log))
}

fn ps(st: &AppState) -> ApiResult<&PrivacyState> {
    st.privacy().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "export and delete are not enabled".into()))
}

// ------------------------------------------------------------------ audit helpers

thread_local! {
    /// Set while the assistant's Auto-accept applies cards on this thread (add-assistant-auto-accept
    /// AA5): every entry [`audit_after`] writes meanwhile is marked `auto`.
    static AUTO_AUDIT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Marks this thread's audit entries as Auto-accepted until dropped. Hold it only around
/// synchronous code (never across an `.await`).
pub(crate) struct AutoAudit(bool);

impl AutoAudit {
    pub(crate) fn on() -> Self {
        AutoAudit(AUTO_AUDIT.with(|c| c.replace(true)))
    }
}

impl Drop for AutoAudit {
    fn drop(&mut self) {
        AUTO_AUDIT.with(|c| c.set(self.0));
    }
}

/// Record an action that already happened: a failed write is logged, not reported as the action
/// failing. It never makes the request wait for another connection's write lock (a long CLI run,
/// say): when the database is busy, the entry is written in the background as soon as it frees.
pub(crate) fn audit_after(st: &AppState, kind: AuditKind, summary: &str, target: Option<&str>) {
    let auto = AUTO_AUDIT.with(|c| c.get());
    let now = st.store().with(|s| s.without_waiting(|s| s.audit().record_auto(kind, summary, target, auto)));
    match now {
        Ok(_) => {}
        Err(e) if crate::store::is_busy(&e) => {
            let (store, summary, target) = (st.store().clone(), summary.to_string(), target.map(String::from));
            std::thread::spawn(move || {
                if let Err(e) = store.with(|s| s.audit().record_auto(kind, &summary, target.as_deref(), auto)) {
                    eprintln!("warning: the audit log could not be written ({e:#})");
                }
            });
        }
        Err(e) => eprintln!("warning: the audit log could not be written ({e:#})"),
    }
}

/// Open a pending entry before an action (a send): if it can't be written, the action must not run.
pub(crate) fn audit_begin(st: &AppState, kind: AuditKind, summary: &str, target: Option<&str>) -> ApiResult<i64> {
    st.store()
        .with(|s| s.audit().begin(kind, summary, target))
        .map_err(|e| internal(format!("the audit log could not be written ({e:#}), so nothing was sent")))
}

/// Settle a pending entry (logged on failure: the action has already happened).
pub(crate) fn audit_finish(st: &AppState, id: i64, outcome: AuditOutcome) {
    if let Err(e) = st.store().with(|s| s.audit().finish(id, outcome)) {
        eprintln!("warning: audit entry {id} could not be finished: {e:#}");
    }
}

// ------------------------------------------------------------------ export

fn folders(st: &AppState, data_dir: &Path, profile: &Path) -> Folders {
    Folders { data: data_dir.to_path_buf(), profile: profile.to_path_buf(), out: st.out_dir().to_path_buf(), jobs: st.jobs_dir().to_path_buf() }
}

async fn export(State(st): State<AppState>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Response> {
    let json = match q.get("format").map(String::as_str) {
        None | Some("zip") => false,
        Some("json") => true,
        Some(_) => return Err(bad("format must be zip or json")),
    };
    let p = ps(&st)?;
    let _one = p.busy.lock().await;
    let failed = |e: anyhow::Error| internal(format!("the export failed ({e:#}); nothing was written"));
    let (body, tables) = if json {
        let (store, profile, pdfs) = (st.store().clone(), p.cfg.profile.clone(), st.built_pdfs());
        tokio::task::spawn_blocking(move || {
            let mut bundle = store.with(|s| privacy::export_bundle(s, &profile))?;
            bundle["documents"] = privacy::documents_json(&pdfs)?;
            let tables = bundle["tables"].as_object().map_or(0, |t| t.len());
            anyhow::Ok((serde_json::to_vec_pretty(&bundle)?, tables))
        })
        .await
        .map_err(internal)?
        .map_err(failed)?
    } else {
        let (store, at) = (st.store().clone(), folders(&st, &p.cfg.data_dir, &p.cfg.profile));
        tokio::task::spawn_blocking(move || {
            let staging = Staging(crate::store::restore::staging_dir(&at.data)?);
            let zip = staging.0.join("export.zip");
            let rows = store.with(|s| backup_zip::write(s, &at, &staging.0, &zip, Contents::Export))?;
            anyhow::Ok((std::fs::read(&zip)?, rows.len()))
        })
        .await
        .map_err(internal)?
        .map_err(failed)?
    };
    audit_after(&st, AuditKind::Export, &format!("Exported all data ({tables} tables, the built documents and the profile)"), None);
    let (kind, ext) = if json { ("application/json", "json") } else { ("application/zip", "zip") };
    let name = format!("resume-export-{}.{ext}", privacy::stamp(crate::tracker::now_ms()));
    let mut res = body.into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static(kind));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&format!("attachment; filename=\"{name}\"")).map_err(internal)?);
    Ok(res)
}

// ------------------------------------------------------------------ delete everything

#[derive(Deserialize)]
struct DeleteReq {
    confirm: String,
}

/// Nothing may be building, sending or applying while the store's rows are cleared or replaced.
/// Hold the answer until that is done: no send can start or be half-recorded meanwhile.
async fn quiet<'a>(st: &'a AppState, then: &str) -> ApiResult<Option<tokio::sync::MutexGuard<'a, ()>>> {
    if st.builds_in_flight() > 0 {
        return Err(ApiError(StatusCode::CONFLICT, format!("Resumes are still building; wait for them to finish (or fail), then {then}.")));
    }
    let no_send = match st.outreach() {
        Some(o) => Some(o.sending.try_lock().map_err(|_| ApiError(StatusCode::CONFLICT, "An email is being sent; try again in a moment.".into()))?),
        None => None,
    };
    // Auto-apply (add-auto-apply D22): cancel any session and close its Brave, so nothing is sent
    // and the profile folder is free.
    crate::apply_api::shut_down(st).await;
    Ok(no_send)
}

async fn delete_all(State(st): State<AppState>, body: Bytes) -> ApiResult<Json<Value>> {
    let p = ps(&st)?;
    let confirmed = serde_json::from_slice::<DeleteReq>(&body).is_ok_and(|r| r.confirm == DELETE_PHRASE);
    if !confirmed {
        return Err(bad(format!("Type \"{DELETE_PHRASE}\" exactly to confirm; nothing was deleted.")));
    }
    let _one = p.busy.lock().await;
    let _no_send = quiet(&st, "delete").await?;
    let (store, data_dir, profile) = (st.store().clone(), p.cfg.data_dir.clone(), p.cfg.profile.clone());
    let (backup, removed) = tokio::task::spawn_blocking(move || {
        store.with(|s| {
            let backup = privacy::backup(s, &data_dir, &profile)?;
            let removed = s.transaction(|s| {
                let removed = privacy::wipe(s)?;
                let rows: u64 = removed.values().sum();
                s.audit().record(AuditKind::Delete, &format!("Deleted all data ({rows} rows); a backup was kept first"), None)?;
                Ok(removed)
            })?;
            Ok((backup, removed))
        })
    })
    .await
    .map_err(internal)?
    .map_err(|e| internal(format!("{e:#}")))?;
    // The uploaded resumes go too (the user's decision, add-onboarding-sources D26).
    let sources = match std::fs::remove_dir_all(p.cfg.data_dir.join("sources")) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Some(e),
        _ => None,
    };
    // The auto-apply Brave profile and the confirmation screenshots go too (never backed up).
    let mut apply_left = vec![];
    for dir in [crate::apply::session::BROWSER_DIR, crate::apply::session::SHOTS_DIR] {
        if let Err(e) = std::fs::remove_dir_all(p.cfg.data_dir.join(dir)) {
            if e.kind() != std::io::ErrorKind::NotFound {
                apply_left.push(dir);
            }
        }
    }
    let reset = st.reset_after_wipe();
    crate::assistant_api::forget_sessions(&st);
    let mut out = json!({ "ok": true, "backup": backup.display().to_string(), "removed": removed, "first_run": true });
    let mut warnings = vec![];
    if let Some(e) = sources {
        warnings.push(format!("the data was deleted, but the uploaded resumes in the sources folder could not be removed ({e}); remove that folder by hand"));
    }
    for dir in apply_left {
        warnings.push(format!("the data was deleted, but the auto-apply folder {dir}/ in the data folder could not be removed; remove it by hand"));
    }
    if let Err(e) = reset {
        warnings.push(format!("the data was deleted, but the app could not reload it ({e:#}); restart the app"));
    }
    if !warnings.is_empty() {
        out["warning"] = json!(warnings.join(". "));
    }
    Ok(Json(out))
}

// ------------------------------------------------------------------ audit log

async fn audit_log(State(st): State<AppState>, Query(q): Query<HashMap<String, String>>) -> ApiResult<Json<AuditPage>> {
    let kind = match q.get("kind").map(String::as_str).filter(|k| !k.is_empty()) {
        Some(k) => Some(AuditKind::parse(k).ok_or_else(|| {
            let names: Vec<&str> = AuditKind::ALL.iter().map(|k| k.as_str()).collect();
            bad(format!("kind must be one of {}", names.join(", ")))
        })?),
        None => None,
    };
    let limit = match q.get("limit") {
        Some(l) => l.parse::<usize>().ok().filter(|n| (1..=MAX_PAGE).contains(n)).ok_or_else(|| bad(format!("limit must be 1 to {MAX_PAGE}")))?,
        None => DEFAULT_PAGE,
    };
    let cursor = match q.get("cursor").filter(|c| !c.is_empty()) {
        Some(c) => Some(c.parse::<i64>().ok().filter(|n| *n > 0).ok_or_else(|| bad("cursor must be the next_cursor of the previous page"))?),
        None => None,
    };
    let page = st.store().with(|s| s.audit().page(kind, cursor, limit)).map_err(internal)?;
    Ok(Json(page))
}

// ------------------------------------------------------------------ restore (desktop-first-run D3)

fn coded(status: StatusCode, code: &str, message: impl Into<String>) -> Response {
    (status, Json(json!({ "error": message.into(), "code": code }))).into_response()
}

const NOT_NEW: &str = "Restore works only in a new data folder, before you start using it. Your data was not changed.";

/// The data folder is new: no applications and no finished setup (the owner's folder never is).
fn is_new(st: &AppState) -> Result<bool, Response> {
    let apps = st.store().with(|s| s.applications().count()).map_err(|e| internal(e).into_response())?;
    let set_up = st.account().and_then(|a| a.get()).is_some_and(|a| a.setup_done);
    Ok(apps == 0 && !set_up && st.builds_in_flight() == 0)
}

fn restore_cfg(st: &AppState) -> Result<RestoreConfig, Response> {
    st.restore().cloned().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "restore is not enabled".into()).into_response())
}

/// Removes the staging folder when dropped (every outcome).
struct Staging(PathBuf);

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn restore_error(e: crate::store::restore::RestoreError) -> Response {
    use crate::store::restore::RestoreError as E;
    match e {
        E::BadZip(m) => coded(StatusCode::BAD_REQUEST, "bad_zip", m),
        E::Unsafe(m) => coded(StatusCode::BAD_REQUEST, "unsafe_entry", m),
        E::TooLarge => coded(StatusCode::PAYLOAD_TOO_LARGE, "too_large", "This backup is larger than 2 GB, so it can't be restored here."),
        E::Other(e) => coded(StatusCode::INTERNAL_SERVER_ERROR, "restore_failed", format!("The restore failed, and nothing was changed ({e:#}).")),
    }
}

/// The staged data's profile must parse (checked before anything is applied).
fn check_profile(data: &Path) -> Result<(), crate::store::restore::RestoreError> {
    let p = data.join("profile.toml");
    if p.is_file() {
        let text = std::fs::read_to_string(&p).map_err(|_| crate::store::restore::RestoreError::BadZip("The backup's profile can't be read.".into()))?;
        crate::profile::Profile::parse(&text).map_err(|e| crate::store::restore::RestoreError::BadZip(format!("The backup's profile is damaged ({e:#}).")))?;
    }
    Ok(())
}

/// A restore that failed, and whether its rows had already replaced this folder's.
struct StagedError {
    applied: bool,
    /// The current data could not be saved first.
    unsaved: bool,
    err: anyhow::Error,
}

impl StagedError {
    /// What the person reads: what happened to their data, then the cause.
    fn message(&self) -> String {
        let e = &self.err;
        if self.unsaved {
            format!("Your current data couldn't be backed up first, so nothing was changed ({e:#}).")
        } else if self.applied {
            format!("Your backup was restored, but the app couldn't load it ({e:#}). Restart the app to see it.")
        } else {
            format!("The restore failed, and nothing was changed ({e:#}).")
        }
    }

    fn response(&self) -> Response {
        let code = if self.unsaved { "backup_failed" } else if self.applied { "restore_partial" } else { "restore_failed" };
        coded(StatusCode::INTERNAL_SERVER_ERROR, code, self.message())
    }
}

/// How a staged backup goes in.
enum Goal<'a> {
    /// A new data folder: setup continues on the Ready step, and uploads already there stay.
    New,
    /// A folder in use: its data is first saved to this backup folder.
    Replace(&'a Path),
}

/// Apply a dry-run staged data folder to this server: its files (profile, uploaded resumes, built
/// PDFs, job descriptions), then its rows. The files go first and are put back if anything before
/// the rows' commit fails, so a failure changes nothing and can be retried; once the rows are
/// committed the app always reloads them. Blocking.
fn apply_staged(st: &AppState, cfg: &RestoreConfig, data: &Path, goal: Goal) -> Result<Value, StagedError> {
    use crate::store::restore;
    let db = data.join(crate::store::import::DB_FILE);
    // One hold of the store from the backup to the commit: nothing can be written between them.
    let put_in = |s: &crate::store::Store| -> anyhow::Result<_> {
        let since = match goal {
            Goal::New => None,
            Goal::Replace(kept) => {
                let v = restore::version(s.conn())?;
                let zip = kept.join(BEFORE_IMPORT);
                let saved = backup_zip::write(s, &folders(st, &cfg.data_dir, &cfg.profile), data.parent().unwrap_or(data), &zip, Contents::Everything)
                    .and_then(|_| restore::check_importable(&zip, cfg.max_bytes));
                if let Err(e) = saved {
                    return Ok(Err(e));
                }
                Some(v)
            }
        };
        backup_zip::localize(&db, st.out_dir(), st.jobs_dir())?;
        let mut swap = FileSwap::new(data.join(".replaced"))?;
        if let Goal::Replace(kept) = goal {
            // Kept beside the backup, not in staging, so a crash halfway loses neither.
            swap.take_to(&cfg.data_dir.join("sources"), kept.join("sources"))?;
            swap.take_to(&cfg.data_dir.join("profile.backups"), kept.join("profile.backups"))?;
            let lexicon = data.join(backup_zip::LEXICON);
            if lexicon.is_file() {
                swap.put(&lexicon, &cfg.data_dir.join(backup_zip::LEXICON))?;
            }
        }
        let profile = data.join("profile.toml");
        let has_profile = profile.is_file();
        if has_profile {
            swap.put(&profile, &cfg.profile)?;
        }
        let mut sources = 0;
        for (from, to) in backup_zip::source_files(data, &cfg.data_dir).into_iter().filter(|(_, to)| !to.exists()) {
            swap.put(&from, &to)?;
            sources += 1;
        }
        let built = backup_zip::built_files(data, st.out_dir(), st.jobs_dir());
        for (from, to) in &built {
            swap.put(from, to)?;
        }
        let rows = restore::apply(s, &db, since)?;
        swap.keep();
        Ok(Ok((rows, has_profile, sources, built.len())))
    };
    let failed = |unsaved, err| StagedError { applied: false, unsaved, err };
    let (rows, has_profile, sources, files) = st.store().with(put_in).map_err(|e| failed(false, e))?.map_err(|e| failed(true, e))?;
    // The rows are in place: from here on always reload, and say the data was restored.
    let new = matches!(goal, Goal::New);
    let flag = st.store().with(|s| {
        if let Some(mut a) = s.account().get()?.filter(|_| new) {
            a.setup_done = false;
            s.account().put(&a)?;
        }
        Ok(())
    });
    let reload = st.reload_after_restore();
    flag.and(reload).map_err(|err| StagedError { applied: true, unsaved: false, err })?;
    let account = st.account().and_then(|a| a.get());
    let n = rows.get("applications").copied().unwrap_or(0);
    let (kind, did) = if new { (AuditKind::Export, "Restored a backup") } else { (AuditKind::Import, "Replaced all data with a backup") };
    audit_after(st, kind, &format!("{did} ({n} applications)"), None);
    Ok(json!({ "ok": true, "restored": rows, "account": account, "profile": has_profile, "sources": sources, "files": files }))
}

/// Stream the upload's part named `file` to a new staging folder, counting it against the cap (a
/// client that goes away drops it).
async fn receive(cfg: &RestoreConfig, mp: Result<axum::extract::Multipart, axum::extract::multipart::MultipartRejection>) -> Result<Staging, Response> {
    use crate::store::restore::RestoreError as E;
    let cut_off = || coded(StatusCode::BAD_REQUEST, "bad_zip", "The upload was cut off. Try again.");
    let mut mp = mp.map_err(|_| coded(StatusCode::BAD_REQUEST, "bad_zip", "Send the backup as a form upload with one part named file."))?;
    let staging = Staging(crate::store::restore::staging_dir(&cfg.data_dir).map_err(|e| restore_error(e.into()))?);
    let mut field = loop {
        match mp.next_field().await {
            Ok(Some(f)) if f.name() == Some("file") => break f,
            Ok(Some(_)) => {}
            Ok(None) => return Err(coded(StatusCode::BAD_REQUEST, "bad_zip", "Choose a backup zip to restore.")),
            Err(_) => return Err(cut_off()),
        }
    };
    // Local-disk writes of each chunk: short, so done in place.
    let mut out = std::fs::File::create(staging.0.join(UPLOAD)).map_err(|e| restore_error(E::Other(e.into())))?;
    let mut total: u64 = 0;
    while let Some(chunk) = field.chunk().await.map_err(|_| cut_off())? {
        total += chunk.len() as u64;
        if total > cfg.max_bytes {
            return Err(restore_error(E::TooLarge));
        }
        std::io::Write::write_all(&mut out, &chunk).map_err(|e| restore_error(E::Other(e.into())))?;
    }
    out.sync_all().map_err(|e| restore_error(E::Other(e.into())))?;
    Ok(staging)
}

const UPLOAD: &str = "upload.zip";

/// Unpack a received upload and check it: its data folder and the rows per table. Blocking.
fn unpack(cfg: &RestoreConfig, staging: &Staging) -> Result<(PathBuf, crate::store::restore::DryRun), Response> {
    use crate::store::restore;
    let unpacked = staging.0.join("unpacked");
    std::fs::create_dir(&unpacked).map_err(|e| restore_error(restore::RestoreError::Other(e.into())))?;
    let upload = staging.0.join(UPLOAD);
    restore::extract(&upload, &unpacked, cfg.max_bytes).map_err(restore_error)?;
    let _ = std::fs::remove_file(&upload);
    let data = restore::locate(&unpacked).map_err(restore_error)?;
    let tables = restore::dry_run(&data).map_err(restore_error)?;
    check_profile(&data).map_err(restore_error)?;
    Ok((data, tables))
}

async fn restore(State(st): State<AppState>, mp: Result<axum::extract::Multipart, axum::extract::multipart::MultipartRejection>) -> Response {
    let cfg = match restore_cfg(&st) {
        Ok(c) => c,
        Err(r) => return r,
    };
    match is_new(&st) {
        Ok(true) => {}
        Ok(false) => return coded(StatusCode::CONFLICT, "not_new", NOT_NEW),
        Err(r) => return r,
    }
    let Ok(_one) = cfg.busy.clone().try_lock_owned() else {
        return coded(StatusCode::CONFLICT, "busy", "A restore is already running.");
    };
    let staging = match receive(&cfg, mp).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    let st2 = st.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, Response> {
        let (data, tables) = unpack(&cfg, &staging)?;
        // Checked again right before writing: the folder may have been used meanwhile.
        if !is_new(&st2)? {
            return Err(coded(StatusCode::CONFLICT, "not_new", NOT_NEW));
        }
        let mut out = apply_staged(&st2, &cfg, &data, Goal::New).map_err(|e| e.response())?;
        out["dry_run"] = json!({ "tables": tables });
        drop(staging);
        Ok(out)
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(r)) => r,
        Err(e) => internal(e).into_response(),
    }
}

// ------------------------------------------------------------------ import into a folder in use

/// The numbers the user compares before replacing.
fn summary(tables: &std::collections::BTreeMap<String, u64>) -> Value {
    let n = |t: &str| tables.get(t).copied().unwrap_or(0);
    json!({ "applications": n("applications"), "documents": n("generated_documents"), "letters": n("letters"), "contacts": n("contacts") })
}

fn profile_name(profile: &Path) -> Option<String> {
    let text = std::fs::read_to_string(profile).ok()?;
    crate::profile::Profile::parse(&text).ok().map(|p| p.basics.name).filter(|n| !n.trim().is_empty())
}

async fn check_import(State(st): State<AppState>, mp: Result<axum::extract::Multipart, axum::extract::multipart::MultipartRejection>) -> Response {
    let cfg = match restore_cfg(&st) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let Ok(_one) = cfg.busy.clone().try_lock_owned() else {
        return coded(StatusCode::CONFLICT, "busy", "An import is already running.");
    };
    crate::server::lock(&cfg.checked).take();
    let staging = match receive(&cfg, mp).await {
        Ok(s) => s,
        Err(r) => return r,
    };
    let res = tokio::task::spawn_blocking(move || -> Result<Value, Response> {
        let (data, tables) = unpack(&cfg, &staging)?;
        // The check opened the database, making an empty one when the zip had none.
        let rows = tables.get("account").is_some_and(|n| *n > 0) || tables.get("applications").is_some_and(|n| *n > 0);
        if !rows || !data.join("profile.toml").is_file() {
            return Err(coded(StatusCode::BAD_REQUEST, "bad_zip", "This backup has no profile or no data in it, so it can't replace yours."));
        }
        let now = st.store().with(|s| privacy::counts(s.conn())).map_err(|e| internal(e).into_response())?;
        let id = staging.0.file_name().map(|n| n.to_string_lossy().trim_start_matches(crate::store::restore::STAGING_PREFIX).to_string()).unwrap_or_default();
        let out = json!({
            "id": id,
            "made_ms": backup_zip::manifest(&data).map(|m| m.made_ms),
            "name": profile_name(&data.join("profile.toml")),
            "backup": summary(&tables),
            "now": summary(&now),
        });
        *crate::server::lock(&cfg.checked) = Some(Checked { id, data, _staging: staging });
        Ok(out)
    })
    .await;
    match res {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(r)) => r,
        Err(e) => internal(e).into_response(),
    }
}

/// The user looked and said no: remove the unpacked copy.
async fn forget_import(State(st): State<AppState>) -> Response {
    match restore_cfg(&st) {
        Ok(cfg) => {
            crate::server::lock(&cfg.checked).take();
            Json(json!({ "ok": true })).into_response()
        }
        Err(r) => r,
    }
}

#[derive(Deserialize)]
struct ReplaceReq {
    id: String,
}

/// Runs as its own task: closing the page must not let go of the locks halfway.
async fn replace_import(State(st): State<AppState>, Json(b): Json<ReplaceReq>) -> Response {
    tokio::spawn(replace_checked(st, b)).await.unwrap_or_else(|e| internal(e).into_response())
}

async fn replace_checked(st: AppState, b: ReplaceReq) -> Response {
    let cfg = match restore_cfg(&st) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let p = match ps(&st) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    let Ok(_restoring) = cfg.busy.clone().try_lock_owned() else {
        return coded(StatusCode::CONFLICT, "busy", "An import is already running.");
    };
    let _one = p.busy.lock().await;
    let _no_send = match quiet(&st, "import").await {
        Ok(g) => g,
        Err(e) => return e.into_response(),
    };
    // Taken only now, so a refusal above can be retried without another upload.
    let checked = {
        let mut c = crate::server::lock(&cfg.checked);
        if c.as_ref().is_some_and(|c| c.id == b.id) { c.take() } else { None }
    };
    let Some(checked) = checked else {
        return coded(StatusCode::GONE, "expired", "That backup is no longer ready. Choose the file again. Your data was not changed.");
    };
    let st2 = st.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<Value, Response> {
        // The whole of it, so the unpacked files stay until this is done.
        let checked = checked;
        let unsaved = |err| StagedError { applied: false, unsaved: true, err }.response();
        let kept = privacy::new_backup_dir(&cfg.data_dir).map_err(unsaved)?;
        let zip = kept.join(BEFORE_IMPORT);
        let mut out = apply_staged(&st2, &cfg, &checked.data, Goal::Replace(&kept)).map_err(|e| {
            if e.unsaved {
                let _ = std::fs::remove_dir_all(&kept);
            }
            e.response()
        })?;
        out["before"] = json!(zip.display().to_string());
        Ok(out)
    })
    .await;
    match res {
        Ok(Ok(v)) => {
            crate::assistant_api::forget_sessions(&st);
            Json(v).into_response()
        }
        Ok(Err(r)) => r,
        Err(e) => internal(e).into_response(),
    }
}

#[derive(Deserialize)]
struct FolderReq {
    from: PathBuf,
    /// Ports to probe for a running source server (tests); default `resume serve`'s.
    #[serde(default)]
    live_ports: Vec<u16>,
}

/// This server's own port, from the Host header (it is never the source's server).
fn own_port(headers: &axum::http::HeaderMap) -> Option<u16> {
    headers.get(header::HOST)?.to_str().ok()?.rsplit_once(':')?.1.parse().ok()
}

async fn import_folder(State(st): State<AppState>, headers: axum::http::HeaderMap, Json(b): Json<FolderReq>) -> Response {
    use axum::response::sse::{Event, Sse};
    use tokio_stream::StreamExt;
    let cfg = match restore_cfg(&st) {
        Ok(c) => c,
        Err(r) => return r,
    };
    if !b.from.is_absolute() {
        return bad("Give the folder as a full path.").into_response();
    }
    match is_new(&st) {
        Ok(true) => {}
        Ok(false) => return coded(StatusCode::CONFLICT, "not_new", NOT_NEW),
        Err(r) => return r,
    }
    let Ok(one) = cfg.busy.clone().try_lock_owned() else {
        return coded(StatusCode::CONFLICT, "busy", "A restore is already running.");
    };
    let own = own_port(&headers);
    let (tx, rx) = tokio::sync::mpsc::channel::<Event>(64);
    tokio::task::spawn_blocking(move || {
        let _one = one;
        let send = |e: Event| {
            let _ = tx.blocking_send(e);
        };
        let progress = |step: &str, message: &str| Event::default().event("progress").data(json!({ "step": step, "message": message }).to_string());
        let result = (|| -> anyhow::Result<Value> {
            let staging = Staging(crate::store::restore::staging_dir(&cfg.data_dir)?);
            let to = staging.0.join("data");
            let mut opts = crate::cli::migrate::MigrateOpts::new(b.from.clone(), to.clone());
            opts.cache = Some(staging.0.join("cache"));
            if !b.live_ports.is_empty() {
                opts.live_ports = b.live_ports.clone();
            }
            opts.live_ports.retain(|p| Some(*p) != own);
            crate::cli::migrate::run(&opts, &mut |p| send(Event::default().event("progress").data(serde_json::to_string(p).unwrap_or_else(|_| "{}".into()))))?;
            send(progress("restore", "Restoring your data…"));
            crate::store::restore::dry_run(&to).map_err(|e| anyhow::anyhow!("{e}"))?;
            check_profile(&to).map_err(|e| anyhow::anyhow!("{e}"))?;
            anyhow::ensure!(is_new(&st).unwrap_or(false), NOT_NEW);
            // Cancelled (the client went away): stop before anything is applied.
            anyhow::ensure!(!tx.is_closed(), "the import was cancelled; nothing was changed");
            apply_staged(&st, &cfg, &to, Goal::New).map_err(|e| anyhow::anyhow!(e.message()))
        })();
        match result {
            Ok(v) => send(Event::default().event("done").data(v.to_string())),
            Err(e) => {
                eprintln!("import-folder: {e:#}");
                send(Event::default().event("error").data(json!({ "message": format!("{e:#}") }).to_string()))
            }
        }
    });
    let stream = tokio_stream::wrappers::ReceiverStream::new(rx).map(Ok::<_, std::convert::Infallible>);
    let mut res = Sse::new(stream).into_response();
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res
}
