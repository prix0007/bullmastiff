//! Profile sources and resume import (add-onboarding-sources D9, D12, D17, D24).
//!
//! - `GET /api/profile/sources`: basics, the classified links, the stored imports, `profile_rev`.
//! - `PUT /api/profile/sources`: typed details and links, one checked write with one backup.
//! - `POST /api/profile/imports`: one multipart file (this route only takes up to 10 MiB + 64
//!   KiB), streamed to `<data dir>/sources/.incoming`, sniffed, extracted offline, proposed, and
//!   moved into `<data dir>/sources/<import id>/` (0700 folders, 0600 files, the 5 newest kept).
//! - `GET`/`DELETE /api/profile/imports/{id}`: the proposals (statuses against the current
//!   profile), or remove the folder.
//! - `POST /api/profile/imports/{id}/apply`: proposal ids only; every value comes from the
//!   stored import and is checked again (verbatim and the central fact guard) before one write.
//!
//! Nothing here requests a link's host or writes to the process output. Errors carry codes and
//! fixed sentences, never a file name, its text, a link, an email or a phone. The audit log gets
//! counts only.

use crate::profile::Profile;
use crate::profile_edit::ProfileDoc;
use crate::profile_sources::{plan, Applied};
use crate::resume_import::{self, Candidate, ExtractOpts, ImportError, Kind, Proposal, Section, Status};
use crate::server::{lock, AppState};
use crate::sources::{classify_links, profile_rev, validate_basics, validate_links, FieldError, LinkKind, SourcesBasics, SourcesInput, SourcesLinks};
use crate::store::audit::AuditKind;
use axum::body::Bytes;
use axum::extract::multipart::{Multipart, MultipartRejection};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::BTreeSet;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// The largest file accepted.
pub const MAX_FILE: u64 = 10 * 1024 * 1024;
/// The upload route's body limit: the file plus room for the multipart framing.
pub const UPLOAD_BODY_LIMIT: usize = 10 * 1024 * 1024 + 64 * 1024;
/// Stored imports kept (the newest).
pub const KEEP_IMPORTS: usize = 5;
/// Extractions that may run at once; another gets 429 `busy`.
pub const MAX_EXTRACTIONS: usize = 2;
/// `.incoming` leftovers older than this are removed at start-up.
pub const STALE_INCOMING: std::time::Duration = std::time::Duration::from_secs(3600);
const MAX_FILE_NAME: usize = 120;

pub struct SourcesConfig {
    /// The data directory: uploads live in `<data dir>/sources/`.
    pub data_dir: PathBuf,
    pub profile: PathBuf,
    /// The profile backups (the editor's, so "Undo last change" reverts these writes).
    pub backups: PathBuf,
    /// The workspace lexicon, for the fact guard.
    pub lexicon: PathBuf,
    /// Where pdftotext is looked up (None: this process's `PATH`).
    pub search_path: Option<OsString>,
}

pub struct SourcesState {
    cfg: SourcesConfig,
    extracting: Arc<tokio::sync::Semaphore>,
    /// Serialises this API's profile writes (the editor's lock is taken too, when it is on).
    write: Mutex<()>,
}

impl SourcesState {
    /// Make `<data dir>/sources/` (owner-only) and sweep stale `.incoming` leftovers.
    pub fn open(cfg: SourcesConfig) -> anyhow::Result<Self> {
        let st = SourcesState { cfg, extracting: Arc::new(tokio::sync::Semaphore::new(MAX_EXTRACTIONS)), write: Mutex::new(()) };
        private_dir(&st.dir())?;
        if let Ok(rd) = std::fs::read_dir(st.incoming()) {
            for e in rd.flatten() {
                let old = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > STALE_INCOMING);
                if old {
                    let p = e.path();
                    let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
                }
            }
        }
        Ok(st)
    }

    fn dir(&self) -> PathBuf {
        self.cfg.data_dir.join("sources")
    }

    fn incoming(&self) -> PathBuf {
        self.dir().join(".incoming")
    }

    fn doc(&self) -> ProfileDoc {
        ProfileDoc::new(&self.cfg.profile, &self.cfg.backups)
    }

    fn lexicon(&self, profile: Option<&Profile>) -> Result<crate::keywords::Lexicon, SrcError> {
        let extra = profile.map(Profile::all_skill_items).unwrap_or_default();
        crate::keywords::Lexicon::load(&self.cfg.lexicon, &extra).map_err(|_| SrcError::new(StatusCode::INTERNAL_SERVER_ERROR, "lexicon_unreadable", "The keyword list could not be read."))
    }
}

/// A folder only its owner can use (0700 on Unix).
fn private_dir(p: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(p)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Write a file only its owner can read (0600 on Unix).
fn private_write(p: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut f = o.open(p)?;
    f.write_all(bytes)?;
    f.sync_all()
}

// ------------------------------------------------------------------ the D24 shapes

/// Every error body: `{error, code, field?, errors?, profile_rev?}`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorBody {
    pub error: String,
    pub code: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub errors: Option<Vec<FieldError>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_rev: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportMeta {
    pub id: String,
    pub file_name: String,
    pub kind: Kind,
    pub size: u64,
    pub uploaded_ms: u64,
    pub chars: usize,
    pub pages: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourcesDoc {
    pub basics: SourcesBasics,
    pub links: SourcesLinks,
    pub imports: Vec<ImportMeta>,
    pub profile_rev: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PutRequest {
    #[serde(flatten)]
    pub sources: SourcesInput,
    pub profile_rev: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PutResponse {
    pub ok: bool,
    pub sources: SourcesDoc,
    pub backup: Option<String>,
    pub can_undo: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImportDoc {
    pub import: ImportMeta,
    pub proposals: Vec<Proposal>,
    pub dropped: usize,
    pub notes: Vec<String>,
    pub profile_rev: String,
}

/// What `import.json` holds: the metadata and the candidates without statuses (D9).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredImport {
    pub import: ImportMeta,
    pub proposals: Vec<Candidate>,
    pub dropped: usize,
    pub notes: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApplyRequest {
    pub accepted: Vec<String>,
    pub profile_rev: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sources: Option<SourcesInput>,
    /// Role proposals to write with their title and company swapped (the answer to "Check: is
    /// this the title or the company?").
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub swapped: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Skipped {
    pub id: String,
    pub code: String,
    pub message: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApplyResponse {
    pub ok: bool,
    pub applied: Applied,
    pub skipped: Vec<Skipped>,
    pub backup: Option<String>,
    pub can_undo: bool,
    pub profile_rev: String,
}

// ------------------------------------------------------------------ errors

#[derive(Debug)]
pub(crate) struct SrcError {
    status: StatusCode,
    body: Box<ErrorBody>,
}

impl SrcError {
    fn new(status: StatusCode, code: &str, message: &str) -> Self {
        SrcError { status, body: Box::new(ErrorBody { error: message.to_string(), code: code.to_string(), field: None, errors: None, profile_rev: None }) }
    }

    fn field(mut self, field: &str) -> Self {
        self.body.field = Some(field.to_string());
        self
    }

    fn import(e: ImportError) -> Self {
        let status = StatusCode::from_u16(e.status()).unwrap_or(StatusCode::UNPROCESSABLE_ENTITY);
        SrcError::new(status, e.code(), e.message())
    }

    fn invalid(errors: Vec<FieldError>) -> Self {
        let mut e = SrcError::new(StatusCode::BAD_REQUEST, "invalid_input", "Some details need attention.");
        e.body.errors = Some(errors);
        e
    }

    fn profile_changed(current: String) -> Self {
        let mut e = SrcError::new(StatusCode::CONFLICT, "profile_changed", "Your profile changed since this was read. Check the list and save again.");
        e.body.profile_rev = Some(current);
        e
    }

    fn internal(code: &str, message: &str) -> Self {
        SrcError::new(StatusCode::INTERNAL_SERVER_ERROR, code, message)
    }
}

impl IntoResponse for SrcError {
    fn into_response(self) -> Response {
        (self.status, Json(self.body)).into_response()
    }
}

type SrcResult<T> = Result<T, SrcError>;

fn not_found() -> SrcError {
    SrcError::new(StatusCode::NOT_FOUND, "not_found", "That uploaded resume is no longer stored.")
}

fn damaged() -> SrcError {
    SrcError::new(StatusCode::UNPROCESSABLE_ENTITY, "import_damaged", "This uploaded resume's stored data is damaged. Remove it and upload the file again.")
}

fn too_large() -> SrcError {
    SrcError::new(StatusCode::PAYLOAD_TOO_LARGE, "file_too_large", "This file is larger than 10 MB.")
}

fn fail<E>(_: E) -> SrcError {
    SrcError::internal("storage_failed", "The file could not be stored on this computer.")
}

fn bad_multipart() -> SrcError {
    SrcError::new(StatusCode::BAD_REQUEST, "bad_multipart", "Send the file as a form upload with one part named file.")
}

fn no_file() -> SrcError {
    SrcError::new(StatusCode::BAD_REQUEST, "no_file", "Choose a file to upload.")
}

fn unreadable_profile() -> SrcError {
    SrcError::internal("profile_unreadable", "profile.toml could not be read. Fix it in Settings → Profile, or restore a backup.")
}

/// The handler's own refusal under the tutorial header (the reads: the writes are refused by
/// `tutorials_api::refuse_in_tutorial` before they get here).
fn tutorial_refusal() -> Response {
    (
        StatusCode::CONFLICT,
        Json(json!({
            "error": "tutorial_sandbox",
            "code": "tutorial_sandbox",
            "message": "Not available in a tutorial: tutorials never show your own links or uploaded resumes.",
        })),
    )
        .into_response()
}

fn in_tutorial(h: &HeaderMap) -> bool {
    h.contains_key(crate::tutorials_api::TUTORIAL_HEADER)
}

fn src(st: &AppState) -> SrcResult<&SourcesState> {
    st.sources().ok_or_else(|| SrcError::new(StatusCode::NOT_FOUND, "not_enabled", "Profile sources are not enabled."))
}

// ------------------------------------------------------------------ routes

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/profile/sources", get(get_sources).put(put_sources))
        .route("/api/profile/imports", post(upload).layer(DefaultBodyLimit::max(UPLOAD_BODY_LIMIT)))
        .route("/api/profile/imports/{id}", get(get_import).delete(delete_import))
        .route("/api/profile/imports/{id}/apply", post(apply))
}

fn read_profile(s: &SourcesState) -> SrcResult<(String, Profile)> {
    let raw = std::fs::read_to_string(&s.cfg.profile).map_err(|_| unreadable_profile())?;
    let p = Profile::parse(&raw).map_err(|_| unreadable_profile())?;
    Ok((raw, p))
}

fn valid_import_id(id: &str) -> bool {
    let b = id.as_bytes();
    b.len() == 24
        && id.starts_with("imp-")
        && b[4..17].iter().all(u8::is_ascii_digit)
        && b[17] == b'-'
        && b[18..].iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c))
}

/// The stored imports, newest first (folders whose metadata can't be read are left out).
fn list_imports(s: &SourcesState) -> Vec<ImportMeta> {
    let mut ids: Vec<String> = std::fs::read_dir(s.dir())
        .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| valid_import_id(n)).collect())
        .unwrap_or_default();
    ids.sort();
    ids.into_iter().rev().filter_map(|id| load_import(s, &id).ok().map(|i| i.import)).collect()
}

fn load_import(s: &SourcesState, id: &str) -> SrcResult<StoredImport> {
    let dir = s.dir().join(id);
    if !dir.is_dir() {
        return Err(not_found());
    }
    let raw = std::fs::read(dir.join("import.json")).map_err(|_| damaged())?;
    serde_json::from_slice(&raw).map_err(|_| damaged())
}

fn sources_doc(s: &SourcesState, raw: &str, p: &Profile) -> SourcesDoc {
    SourcesDoc {
        basics: SourcesBasics { name: p.basics.name.clone(), email: p.basics.email.clone(), phone: p.basics.phone.clone(), location: p.basics.location.clone() },
        links: classify_links(&p.basics.links),
        imports: list_imports(s),
        profile_rev: profile_rev(raw.as_bytes()),
    }
}

async fn get_sources(State(st): State<AppState>, headers: HeaderMap) -> Response {
    if in_tutorial(&headers) {
        return tutorial_refusal();
    }
    let run = || -> SrcResult<SourcesDoc> {
        let s = src(&st)?;
        let (raw, p) = read_profile(s)?;
        Ok(sources_doc(s, &raw, &p))
    };
    match run() {
        Ok(doc) => Json(doc).into_response(),
        Err(e) => e.into_response(),
    }
}

/// Parse a JSON body into `T`, as a 400 `invalid_input` when it doesn't fit.
fn parse_body<T: serde::de::DeserializeOwned>(body: &Bytes) -> SrcResult<T> {
    serde_json::from_slice(body).map_err(|_| SrcError::new(StatusCode::BAD_REQUEST, "invalid_input", "Send the request as JSON in the documented shape."))
}

fn validate_sources(input: &SourcesInput) -> SrcResult<()> {
    let mut errors = vec![];
    if let Some(b) = &input.basics {
        errors.extend(validate_basics(b));
    }
    if let Some(l) = &input.links {
        errors.extend(validate_links(l));
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(SrcError::invalid(errors))
    }
}

/// Run a profile write under the editor's lock and undo bookkeeping, and this API's own lock.
fn profile_write<T>(st: &AppState, s: &SourcesState, f: impl FnOnce() -> SrcResult<T>) -> SrcResult<T> {
    let out = crate::editor_api::profile_write(st, || {
        let _w = lock(&s.write);
        Ok(f())
    });
    out.unwrap_or_else(|e| Err(SrcError::internal("write_failed", &format!("The profile could not be saved ({}).", e.1))))
}

async fn put_sources(State(st): State<AppState>, body: Bytes) -> Response {
    let run = || -> SrcResult<PutResponse> {
        let s = src(&st)?;
        let req: PutRequest = parse_body(&body)?;
        if req.sources.basics.is_none() && req.sources.links.is_none() {
            return Err(SrcError::new(StatusCode::BAD_REQUEST, "nothing_to_apply", "Add a detail or a link to save."));
        }
        validate_sources(&req.sources)?;
        profile_write(&st, s, || {
            let (raw, _) = read_profile(s)?;
            let rev = profile_rev(raw.as_bytes());
            if rev != req.profile_rev {
                return Err(SrcError::profile_changed(rev));
            }
            let planned = plan(&raw, Some(&req.sources), &[], &BTreeSet::new()).map_err(|_| invalid_profile())?;
            let backup = if planned.changed { Some(write_checked(s, &raw, &planned.new_raw)?) } else { None };
            let (raw, p) = read_profile(s)?;
            if backup.is_some() {
                let n = p.basics.links.len();
                let summary = format!("Profile links and details saved: {n} link{}", if n == 1 { "" } else { "s" });
                crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, &summary, None);
            }
            Ok(PutResponse { ok: true, sources: sources_doc(s, &raw, &p), backup, can_undo: s.doc().can_undo() })
        })
    };
    match run() {
        Ok(r) => Json(r).into_response(),
        Err(e) => e.into_response(),
    }
}

fn invalid_profile() -> SrcError {
    SrcError::new(StatusCode::UNPROCESSABLE_ENTITY, "invalid_profile", "That change would make your profile invalid, so nothing was saved.")
}

fn write_checked(s: &SourcesState, before: &str, after: &str) -> SrcResult<String> {
    s.doc().write_checked(before, after).map_err(|_| SrcError::internal("write_failed", "The profile could not be saved; nothing was changed."))
}

// ------------------------------------------------------------------ upload

/// Removes a partial upload unless disarmed: on every failure, and when the client goes away
/// (axum drops the handler's future, which drops this).
struct Cleanup(Vec<PathBuf>);

impl Drop for Cleanup {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = if p.is_dir() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) };
        }
    }
}

/// The display name: the last path component, other characters than `A-Za-z0-9 ._-` made `_`,
/// at most 120 characters. Never used as a path.
fn display_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: Vec<char> = last.chars().map(|c| if c.is_ascii_alphanumeric() || " ._-".contains(c) { c } else { '_' }).collect();
    if clean.len() <= MAX_FILE_NAME {
        return clean.into_iter().collect();
    }
    // Too long: keep the extension, so the shown name still says what kind of file it is.
    let dot = clean.iter().rposition(|c| *c == '.').filter(|d| clean.len() - d <= 6).unwrap_or(clean.len());
    let ext: String = clean[dot..].iter().collect();
    clean[..MAX_FILE_NAME - ext.chars().count()].iter().collect::<String>() + &ext
}

/// A new import id, `imp-<13-digit ms>-<6 hex>`, increasing within this process.
fn new_import_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    static LAST_MS: AtomicU64 = AtomicU64::new(0);
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let now = crate::tracker::now_ms();
    let mut last = LAST_MS.load(Ordering::SeqCst);
    let ms = loop {
        let next = now.max(last + 1);
        match LAST_MS.compare_exchange_weak(last, next, Ordering::SeqCst, Ordering::SeqCst) {
            Ok(_) => break next,
            Err(seen) => last = seen,
        }
    };
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u64(SEQ.fetch_add(1, Ordering::Relaxed));
    h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default());
    format!("imp-{ms:013}-{:06x}", h.finish() & 0xff_ffff)
}

/// A multipart error: over the route's body limit is `file_too_large`, anything else malformed.
fn multipart_error(e: axum::extract::multipart::MultipartError) -> SrcError {
    if e.status() == StatusCode::PAYLOAD_TOO_LARGE {
        too_large()
    } else {
        bad_multipart()
    }
}

async fn upload(State(st): State<AppState>, multipart: Result<Multipart, MultipartRejection>) -> Response {
    match upload_inner(&st, multipart).await {
        Ok(doc) => (StatusCode::CREATED, Json(doc)).into_response(),
        Err(e) => e.into_response(),
    }
}

async fn upload_inner(st: &AppState, multipart: Result<Multipart, MultipartRejection>) -> SrcResult<ImportDoc> {
    use std::io::Write;
    let s = src(st)?;
    let mut multipart = multipart.map_err(|_| bad_multipart())?;
    let mut field = multipart.next_field().await.map_err(multipart_error)?.ok_or_else(no_file)?;
    if field.name() != Some("file") {
        return Err(bad_multipart());
    }
    let sent_name = field.file_name().filter(|n| !n.trim().is_empty()).ok_or_else(no_file)?.to_string();
    // The kind comes from the whole last path component, before the display name is shortened.
    let kind = Kind::from_name(sent_name.rsplit(['/', '\\']).next().unwrap_or_default()).ok_or_else(|| SrcError::import(ImportError::UnsupportedType))?;
    let file_name = display_name(&sent_name);

    private_dir(&s.dir()).map_err(fail)?;
    private_dir(&s.incoming()).map_err(fail)?;
    let id = new_import_id();
    let part = s.incoming().join(format!("{id}.part"));
    let mut guard = Cleanup(vec![part.clone()]);
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut out = o.open(&part).map_err(fail)?;
    let mut size: u64 = 0;
    while let Some(chunk) = field.chunk().await.map_err(multipart_error)? {
        size += chunk.len() as u64;
        if size > MAX_FILE {
            return Err(too_large());
        }
        out.write_all(&chunk).map_err(fail)?;
    }
    out.sync_all().map_err(fail)?;
    drop(out);
    drop(field);
    if size == 0 {
        return Err(SrcError::new(StatusCode::BAD_REQUEST, "empty_file", "This file is empty."));
    }
    if multipart.next_field().await.map_err(multipart_error)?.is_some() {
        return Err(SrcError::new(StatusCode::BAD_REQUEST, "too_many_files", "Upload one file at a time."));
    }

    // One of the extraction slots, held by the blocking task itself: a client that goes away
    // does not free it while pdftotext is still running.
    let permit = s.extracting.clone().try_acquire_owned().map_err(|_| SrcError::new(StatusCode::TOO_MANY_REQUESTS, "busy", "Another file is being read. Try again in a moment."))?;
    // Sniff, extract and propose off the async threads.
    let opts = ExtractOpts { search_path: s.cfg.search_path.clone(), ..Default::default() };
    let (profile_path, lexicon_path, part_path) = (s.cfg.profile.clone(), s.cfg.lexicon.clone(), part.clone());
    let read = tokio::task::spawn_blocking(move || -> SrcResult<(resume_import::Extracted, resume_import::Candidates)> {
        let _permit = permit;
        resume_import::sniff(kind, &part_path).map_err(SrcError::import)?;
        let got = resume_import::extract(kind, &part_path, &opts).map_err(SrcError::import)?;
        let profile = Profile::load(&profile_path).ok();
        let extra = profile.as_ref().map(Profile::all_skill_items).unwrap_or_default();
        let lex = crate::keywords::Lexicon::load(&lexicon_path, &extra)
            .map_err(|_| SrcError::internal("lexicon_unreadable", "The keyword list could not be read."))?;
        let candidates = resume_import::propose(&got.text, &lex);
        Ok((got, candidates))
    })
    .await
    .map_err(|_| SrcError::import(ImportError::Unreadable))??;
    let (got, candidates) = read;

    // Build the folder next to the uploads, then move it into place in one rename.
    let meta = ImportMeta { id: id.clone(), file_name, kind, size, uploaded_ms: crate::tracker::now_ms(), chars: got.text.chars().count(), pages: got.pages };
    let stored = StoredImport { import: meta, proposals: candidates.proposals, dropped: candidates.dropped, notes: candidates.notes };
    let building = s.incoming().join(format!("{id}.dir"));
    guard.0.push(building.clone());
    private_dir(&building).map_err(fail)?;
    std::fs::rename(&part, building.join(format!("original.{}", kind.ext()))).map_err(fail)?;
    private_write(&building.join("text.txt"), got.text.as_bytes()).map_err(fail)?;
    private_write(&building.join("import.json"), &serde_json::to_vec_pretty(&stored).map_err(fail)?).map_err(fail)?;
    std::fs::rename(&building, s.dir().join(&id)).map_err(fail)?;
    guard.0.clear();
    keep_newest(s);

    let (raw, p) = read_profile(s)?;
    Ok(ImportDoc {
        proposals: resume_import::with_status(&stored.proposals, &p),
        import: stored.import,
        dropped: stored.dropped,
        notes: stored.notes,
        profile_rev: profile_rev(raw.as_bytes()),
    })
}

/// Remove all but the newest [`KEEP_IMPORTS`] import folders.
fn keep_newest(s: &SourcesState) {
    let mut ids: Vec<String> = std::fs::read_dir(s.dir())
        .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| valid_import_id(n)).collect())
        .unwrap_or_default();
    ids.sort();
    while ids.len() > KEEP_IMPORTS {
        let old = ids.remove(0);
        let _ = std::fs::remove_dir_all(s.dir().join(old));
    }
}

// ------------------------------------------------------------------ one import

fn checked_id(id: &str) -> SrcResult<()> {
    if valid_import_id(id) {
        Ok(())
    } else {
        Err(SrcError::new(StatusCode::BAD_REQUEST, "bad_id", "That is not an uploaded resume's id."))
    }
}

async fn get_import(State(st): State<AppState>, Path(id): Path<String>, headers: HeaderMap) -> Response {
    if in_tutorial(&headers) {
        return tutorial_refusal();
    }
    let run = || -> SrcResult<ImportDoc> {
        let s = src(&st)?;
        checked_id(&id)?;
        let stored = load_import(s, &id)?;
        let (raw, p) = read_profile(s)?;
        Ok(ImportDoc {
            proposals: resume_import::with_status(&stored.proposals, &p),
            import: stored.import,
            dropped: stored.dropped,
            notes: stored.notes,
            profile_rev: profile_rev(raw.as_bytes()),
        })
    };
    match run() {
        Ok(doc) => Json(doc).into_response(),
        Err(e) => e.into_response(),
    }
}

async fn delete_import(State(st): State<AppState>, Path(id): Path<String>) -> Response {
    let run = || -> SrcResult<()> {
        let s = src(&st)?;
        checked_id(&id)?;
        let dir = s.dir().join(&id);
        if !dir.is_dir() {
            return Err(not_found());
        }
        std::fs::remove_dir_all(&dir).map_err(|_| SrcError::internal("storage_failed", "The stored resume could not be removed."))
    };
    match run() {
        Ok(()) => Json(json!({ "ok": true })).into_response(),
        Err(e) => e.into_response(),
    }
}

// ------------------------------------------------------------------ apply

async fn apply(State(st): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    match apply_inner(&st, &id, &body) {
        Ok(r) => Json(r).into_response(),
        Err(e) => e.into_response(),
    }
}

/// A typed value of a basics field (present and not empty).
fn typed_basics(input: Option<&SourcesInput>, field: &str) -> bool {
    let Some(b) = input.and_then(|i| i.basics.as_ref()) else { return false };
    let filled = |v: &Option<String>| v.as_deref().is_some_and(|s| !s.trim().is_empty());
    match field {
        "name" => filled(&b.name),
        "email" => filled(&b.email),
        "phone" => b.phone.as_ref().is_some_and(filled),
        "location" => b.location.as_ref().is_some_and(filled),
        "headline" => b.headline.as_ref().is_some_and(filled),
        _ => false,
    }
}

fn apply_inner(st: &AppState, id: &str, body: &Bytes) -> SrcResult<ApplyResponse> {
    let s = src(st)?;
    checked_id(id)?;
    // 1. The import, as stored by this server.
    let stored = load_import(s, id)?;
    let text = std::fs::read_to_string(s.dir().join(id).join("text.txt")).map_err(|_| damaged())?;
    let req: ApplyRequest = parse_body(body)?;
    profile_write(st, s, || {
        let (raw, profile) = read_profile(s)?;
        // 2. The profile is the one the client read.
        let rev = profile_rev(raw.as_bytes());
        if rev != req.profile_rev {
            return Err(SrcError::profile_changed(rev));
        }
        // 3. Every id is in the import (duplicates ignored).
        let mut accepted: Vec<&str> = vec![];
        for a in &req.accepted {
            if !stored.proposals.iter().any(|c| c.id == *a) {
                return Err(SrcError::new(StatusCode::BAD_REQUEST, "unknown_proposal", "That entry is not in this uploaded resume.").field(a));
            }
            if !accepted.contains(&a.as_str()) {
                accepted.push(a);
            }
        }
        // 4. The typed details and links follow the rules.
        if let Some(input) = &req.sources {
            validate_sources(input)?;
        }
        let candidates = resume_import::swap_roles(&stored.proposals, &req.swapped).map_err(|(id, known)| {
            if known {
                SrcError::new(StatusCode::BAD_REQUEST, "bad_swap", "Only a role with both a title and a company can be swapped.").field(&id)
            } else {
                SrcError::new(StatusCode::BAD_REQUEST, "unknown_proposal", "That entry is not in this uploaded resume.").field(&id)
            }
        })?;
        let proposals = resume_import::with_status(&candidates, &profile);
        let by_id = |id: &str| proposals.iter().find(|p| p.candidate.id == id);
        // In proposal order (a role before its bullets), whatever order the client sent.
        let chosen: Vec<&Proposal> = proposals.iter().filter(|p| accepted.contains(&p.candidate.id.as_str())).collect();
        // 5. A typed value and a proposal for the same field.
        for p in &chosen {
            let c = &p.candidate;
            match c.section {
                Section::Headline if typed_basics(req.sources.as_ref(), "headline") => {
                    return Err(SrcError::new(StatusCode::BAD_REQUEST, "duplicate_field", "You typed a headline yourself; untick the one from your resume.").field("basics.headline"));
                }
                Section::Basics if typed_basics(req.sources.as_ref(), &c.field) => {
                    return Err(SrcError::new(StatusCode::BAD_REQUEST, "duplicate_field", "You typed this yourself; untick the entry from your resume.").field(&format!("basics.{}", c.field)));
                }
                Section::Links => {
                    let kind = LinkKind::parse(&c.field).unwrap_or(LinkKind::Other);
                    let typed = req.sources.as_ref().and_then(|i| i.links.as_ref()).and_then(|l| l.typed(kind)).is_some();
                    if typed && kind != LinkKind::Other {
                        return Err(SrcError::new(StatusCode::BAD_REQUEST, "duplicate_field", "You typed this link yourself; untick the one from your resume.").field(&format!("links.{}", c.field)));
                    }
                }
                _ => {}
            }
        }
        // 6. Bullets go with their role, and a new role needs a bullet.
        for p in &chosen {
            let c = &p.candidate;
            if c.field == "bullet" {
                let parent = c.parent.as_deref().and_then(by_id);
                let ok = parent.is_some_and(|r| r.status == Status::Same || accepted.contains(&r.candidate.id.as_str()));
                if !ok {
                    return Err(SrcError::new(StatusCode::BAD_REQUEST, "bullet_without_role", "Tick the role for this bullet too.").field(&c.id));
                }
            }
            if (c.field == "role" || c.field == "project") && p.status == Status::New && !chosen.iter().any(|b| b.candidate.parent.as_deref() == Some(c.id.as_str())) {
                let message = if c.field == "project" { "Tick at least one bullet, or untick this project." } else { "Tick at least one bullet, or untick this role." };
                return Err(SrcError::new(StatusCode::BAD_REQUEST, "role_without_bullets", message).field(&c.id));
            }
        }
        // 7. Something to do.
        if accepted.is_empty() && req.sources.is_none() {
            return Err(SrcError::new(StatusCode::BAD_REQUEST, "nothing_to_apply", "Tick at least one entry, or add a detail or a link."));
        }
        // 8. Each value again: already there, or no longer passing the verbatim check and the guard.
        let lex = s.lexicon(Some(&profile))?;
        let mut skipped: Vec<Skipped> = vec![];
        let mut write: BTreeSet<String> = BTreeSet::new();
        let skip = |id: &str, code: &str| Skipped {
            id: id.to_string(),
            code: code.to_string(),
            message: if code == "same" { "Already in your profile.".to_string() } else { "Not found in the uploaded file, so it was not added.".to_string() },
        };
        let mut blocked_roles: Vec<&str> = vec![];
        for p in &chosen {
            let c = &p.candidate;
            let parent_blocked = c.parent.as_deref().is_some_and(|r| blocked_roles.contains(&r));
            if p.status == Status::Same {
                skipped.push(skip(&c.id, "same"));
            } else if parent_blocked || !resume_import::passes_filter(c, &text, &lex) {
                if c.field == "role" || c.field == "project" {
                    blocked_roles.push(&c.id);
                }
                skipped.push(skip(&c.id, "guard_blocked"));
            } else {
                write.insert(c.id.clone());
            }
        }
        // A new role or project whose bullets were all blocked is not written either.
        for p in &chosen {
            let c = &p.candidate;
            if (c.field == "role" || c.field == "project") && p.status == Status::New && write.contains(&c.id) && !write.iter().any(|w| by_id(w).is_some_and(|b| b.candidate.parent.as_deref() == Some(c.id.as_str()))) {
                write.remove(&c.id);
                skipped.push(skip(&c.id, "guard_blocked"));
            }
        }
        // 9-10. Build, re-parse and verify.
        let planned = plan(&raw, req.sources.as_ref(), &proposals, &write).map_err(|_| invalid_profile())?;
        // 11. One write and one backup, or none when nothing changed.
        let backup = if planned.changed { Some(write_checked(s, &raw, &planned.new_raw)?) } else { None };
        // 12. Counts only.
        if backup.is_some() {
            let n = planned.applied.total();
            crate::privacy_api::audit_after(st, AuditKind::ProfileEdit, &format!("Resume import: {n} entr{} applied", if n == 1 { "y" } else { "ies" }), None);
        }
        let now = std::fs::read(&s.cfg.profile).map_err(|_| unreadable_profile())?;
        Ok(ApplyResponse { ok: true, applied: planned.applied, skipped, backup, can_undo: s.doc().can_undo(), profile_rev: profile_rev(&now) })
    })
}
