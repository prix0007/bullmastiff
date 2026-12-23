//! Editor stage API: structured profile view + edits (backups/undo), per-resume overrides with
//! automatic rebuilds, and the resume chat (guarded edit proposals).

use crate::ai::{LineGuard, Provider};
use crate::assist::{build_system, sanitize_messages, ChatMsg};
use crate::engine::Paths;
use crate::overrides::{Overrides, Reindex};
use crate::profile_edit::{parse_entry, split_dates, Entry, Op, ProfileDoc, Target};
use crate::server::{bad, check_id, enqueue_run, internal, lock, not_found, ApiError, ApiResult, AppState, RunReq};
use crate::store::audit::AuditKind;
use crate::store::SharedStore;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub struct EditorConfig {
    /// Profile and lexicon (the overrides come from the HUD's store).
    pub paths: Paths,
    pub backups: PathBuf,
    /// Tests: a stand-in API provider that seeds the AI slot when `enable_ai` was not called
    /// (it needs no key). The HUD configures AI through `enable_ai` and passes None.
    pub assistant: Option<Arc<dyn Provider>>,
    /// Tests: where Claude Code is found, seeding the AI slot like `assistant`.
    pub claude_bin: Option<ClaudeBin>,
}

/// Where the subscription chat finds the Claude Code CLI.
#[derive(Clone, Debug)]
pub enum ClaudeBin {
    /// This program (tests).
    At(PathBuf),
    /// The vetted lookup (`tools.rs`), asked at each use, so Settings → Rescan applies at once.
    Lookup,
}

const MAX_THREAD_MESSAGES: usize = 200;
const MAX_THREAD_CONTENT: usize = 8_000;
const MSG_KEYS: &[&str] = &["role", "content", "proposals", "error", "stopped", "orphan", "retry", "reply_unverified"];
/// The longest `reply_unverified` note kept with a saved message.
const MAX_UNVERIFIED: usize = 500;
const PROPOSAL_KEYS: &[&str] = &["id", "section", "old_text", "new_text", "reason", "allowed", "problem", "applied"];

/// Keep only known fields, enforce roles and sizes.
fn clean_thread(messages: &[Value]) -> Result<Vec<Value>, String> {
    if messages.len() > MAX_THREAD_MESSAGES {
        return Err(format!("a conversation can hold at most {MAX_THREAD_MESSAGES} messages; clear it to continue"));
    }
    let mut out = Vec::with_capacity(messages.len());
    for m in messages {
        let o = m.as_object().ok_or("each message must be an object")?;
        let role = o.get("role").and_then(Value::as_str).ok_or("each message needs a role")?;
        if role != "user" && role != "assistant" {
            return Err("roles must be user or assistant".into());
        }
        let content = o.get("content").and_then(Value::as_str).ok_or("each message needs content")?;
        if content.chars().count() > MAX_THREAD_CONTENT {
            return Err("a message is too long".into());
        }
        let mut c = serde_json::Map::new();
        for k in MSG_KEYS {
            if let Some(v) = o.get(*k) {
                if *k == "proposals" {
                    let arr = v.as_array().ok_or("proposals must be a list")?;
                    if arr.len() > 10 {
                        return Err("too many proposals on one message".into());
                    }
                    let ps: Vec<Value> = arr
                        .iter()
                        .filter_map(Value::as_object)
                        .map(|p| Value::Object(p.iter().filter(|(k, _)| PROPOSAL_KEYS.contains(&k.as_str())).map(|(k, v)| (k.clone(), v.clone())).collect()))
                        .collect();
                    c.insert("proposals".into(), Value::Array(ps));
                } else if *k == "reply_unverified" {
                    if let Some(note) = v.as_str().filter(|n| !n.is_empty()) {
                        c.insert((*k).into(), Value::String(note.chars().take(MAX_UNVERIFIED).collect()));
                    }
                } else if *k == "role" || *k == "content" || v.is_boolean() {
                    c.insert((*k).into(), v.clone());
                }
            }
        }
        out.push(Value::Object(c));
    }
    Ok(out)
}

pub struct EditorState {
    cfg: EditorConfig,
    store: SharedStore,
    /// Serializes profile.toml and overrides writes.
    write: Mutex<()>,
    /// Applications with a rebuild waiting for their current build to finish.
    pending: Arc<Mutex<std::collections::HashSet<String>>>,
}

/// Override changes an edit made, saved next to its profile backup so Undo restores them:
/// `<job key>.json` -> the overrides before the edit (JSON), or None for ones the edit created.
type Snapshot = std::collections::BTreeMap<String, Option<String>>;

/// A parsed snapshot: (job key, the overrides to put back, or None to delete them).
type Restore = Vec<(String, Option<Overrides>)>;

impl EditorState {
    /// Every job's overrides in the snapshot's form (`<job key>.json` -> JSON).
    fn overrides_now(&self) -> ApiResult<std::collections::BTreeMap<String, String>> {
        let all = self.store.with(|s| s.overrides().all()).map_err(internal)?;
        all.into_iter().map(|(slug, o)| Ok((format!("{slug}.json"), serde_json::to_string_pretty(&o).map_err(internal)?))).collect()
    }

    /// Run a profile-changing edit; the overrides it changes are saved next to the profile
    /// backup it made, so Undo restores both together.
    fn with_undo<T>(&self, f: impl FnOnce() -> ApiResult<T>) -> ApiResult<T> {
        let before = self.overrides_now()?;
        let backup_before = self.doc().latest_backup();
        let out = f()?;
        let backup = self.doc().latest_backup();
        if let Some(backup) = backup.filter(|b| Some(b) != backup_before.as_ref()) {
            let after = self.overrides_now()?;
            let mut snap: Snapshot = before.iter().filter(|(k, v)| after.get(*k) != Some(*v)).map(|(k, v)| (k.clone(), Some(v.clone()))).collect();
            for k in after.keys().filter(|k| !before.contains_key(*k)) {
                snap.insert(k.clone(), None);
            }
            if !snap.is_empty() {
                std::fs::write(backup.with_extension("overrides.json"), serde_json::to_vec(&snap).map_err(internal)?).map_err(internal)?;
            }
        }
        Ok(out)
    }

    /// Read the override snapshot saved next to backup `b`: (job key, overrides to restore or
    /// None to delete). None when there is no snapshot; an error when it can't be read.
    fn read_snapshot(b: &std::path::Path) -> anyhow::Result<Option<Restore>> {
        let raw = match std::fs::read_to_string(b.with_extension("overrides.json")) {
            Ok(raw) => raw,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(err) => return Err(err.into()),
        };
        let snap: Snapshot = serde_json::from_str(&raw)?;
        let mut out = vec![];
        for (name, content) in snap {
            // Names come from our own snapshots; refuse anything that isn't a job key.
            let Some(slug) = name.strip_suffix(".json").filter(|k| crate::overrides::key(k).ok().as_deref() == Some(*k)) else { continue };
            out.push((slug.to_string(), content.map(|c| serde_json::from_str::<Overrides>(&c)).transpose()?));
        }
        Ok(Some(out))
    }

    /// Undo the last profile edit (backup `b`) together with the overrides it changed. The
    /// overrides are put back in a transaction, the profile is restored before it commits, and
    /// the backup is only used up (by the caller, through the returned [`Restored`]) once it has:
    /// if the commit fails the profile is put back, so either both change or neither does (and the
    /// backup stays for another try). Without overrides to restore, the database isn't touched.
    fn undo_with_overrides(&self, b: &std::path::Path, snap: Option<Restore>) -> anyhow::Result<crate::profile_edit::Restored> {
        let Some(snap) = snap else { return self.doc().restore_expecting(b) };
        let mut restored = None;
        let committed = self.store.with(|s| {
            s.transaction(|s| {
                for (slug, o) in &snap {
                    match o {
                        Some(o) => s.overrides().put(slug, o)?,
                        None => {
                            s.overrides().delete(slug)?;
                        }
                    }
                }
                // Only the backup this snapshot belongs to, and only if it is still the latest.
                restored = Some(self.doc().restore_expecting(b)?);
                Ok(())
            })
        });
        match (committed, restored) {
            (Ok(()), Some(r)) => Ok(r),
            // The transaction only commits after the restore; kept as an error rather than a panic.
            (Ok(()), None) => Err(anyhow::anyhow!("the undo committed without restoring the profile")),
            (Err(e), Some(r)) => match r.revert() {
                Ok(()) => Err(e.context("nothing was undone")),
                Err(re) => Err(e.context(format!(
                    "profile.toml was restored but its per-resume overrides were not, and putting it back failed ({re:#})"
                ))),
            },
            (Err(e), None) => Err(e),
        }
    }

    fn overrides_of(&self, job: &str) -> ApiResult<Overrides> {
        self.store.with(|s| s.overrides().get(job)).map_err(internal)
    }

    fn save_overrides(&self, job: &str, o: &Overrides) -> ApiResult<()> {
        self.store.with(|s| s.overrides().put(job, o)).map_err(internal)
    }
}

impl EditorState {
    pub fn new(cfg: EditorConfig, store: SharedStore) -> anyhow::Result<Self> {
        Ok(EditorState { cfg, store, write: Mutex::new(()), pending: Arc::new(Mutex::new(Default::default())) })
    }

    /// A resume's saved conversation (empty when there is none).
    fn read_thread(&self, app_id: &str) -> anyhow::Result<Vec<Value>> {
        self.store.with(|s| s.chats().get(app_id))
    }

    /// Save a resume's conversation; an empty one is deleted. Fails when the resume doesn't exist.
    fn write_thread(&self, app_id: &str, messages: &[Value]) -> anyhow::Result<()> {
        self.store.with(|s| s.chats().put(app_id, messages))
    }

    /// Forget a resume's conversation.
    fn delete_thread(&self, app_id: &str) -> anyhow::Result<()> {
        self.store.with(|s| s.chats().delete(app_id)).map(drop)
    }

    fn doc(&self) -> ProfileDoc {
        ProfileDoc::new(&self.cfg.paths.profile, &self.cfg.backups)
    }

    /// The profile, lexicon and overrides builds read (summary-follows-title D3: the polish
    /// resolves the summary with them).
    pub(crate) fn paths(&self) -> &Paths {
        &self.cfg.paths
    }

    /// The profile file builds read (add-resume-rebuild: stale detection hashes it).
    pub(crate) fn profile_path(&self) -> &std::path::Path {
        &self.cfg.paths.profile
    }

    /// The profile document (ask-claude-improve: `apply_texts` inside [`profile_write`]).
    pub(crate) fn profile_doc(&self) -> ProfileDoc {
        self.doc()
    }

    /// Shift every resume's override ids after a profile edit (add-assistant D7), all shifts in
    /// one transaction.
    pub(crate) fn reindex_overrides_all(&self, rs: &[Reindex]) -> anyhow::Result<()> {
        if rs.is_empty() {
            return Ok(());
        }
        self.store.with(|s| {
            s.transaction(|s| {
                for r in rs {
                    s.overrides().reindex_all(r)?;
                }
                Ok(())
            })
        })
    }
}

/// The connection as `/api/chat/status` reports it (the AI provider, desktop-ai-provider D1).
pub(crate) fn chat_status_json(st: &AppState) -> Value {
    let ai = st.ai();
    let kind = ai.kind();
    json!({
        "available": ai.current().is_some(),
        "provider": (kind != crate::ai::choice::ProviderKind::Off).then(|| kind.as_str()),
        "plan": ai.plan(),
        "can_connect": ai.claude_bin().is_some(),
    })
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/profile/doc", get(profile_doc))
        .route("/api/profile/ops", post(profile_op))
        .route("/api/profile/undo", post(profile_undo))
        .route("/api/edits", post(edit_line))
        .route("/api/applications/{id}/rebuild", post(rebuild))
        .route("/api/chat/status", get(chat_status))
        .route("/api/chat/connect", post(chat_connect))
        .route("/api/chat/threads", get(chat_threads))
        .route("/api/chat/thread/{id}", get(thread_get).put(thread_put).delete(thread_delete))
        .route("/api/chat/disconnect", post(chat_disconnect))
        .route("/api/chat", post(chat))
}

/// Undo the profile edit that made `backup` (add-assistant D10), with the overrides saved next to
/// it, only while it is still the latest backup: otherwise 409 and nothing changes.
pub(crate) fn undo_backup(st: &AppState, backup: &std::path::Path) -> ApiResult<()> {
    let e = ed(st)?;
    let _w = lock(&e.write);
    if e.doc().latest_backup().as_deref() != Some(backup) {
        return Err(ApiError(StatusCode::CONFLICT, "the profile changed again since".into()));
    }
    let snap = EditorState::read_snapshot(backup).map_err(|err| internal(format!("the override snapshot can't be read ({err}); nothing was undone")))?;
    let restored = e.undo_with_overrides(backup, snap).map_err(|err| internal(format!("{err:#}")))?;
    let _ = restored.finish();
    Ok(())
}

/// Run a whole-profile write (add-onboarding-sources D12) under the editor's profile-write lock
/// and through its `with_undo`, so the per-resume overrides are kept with the backup it makes.
/// Without the editor, `f` runs as it is.
pub(crate) fn profile_write<T>(st: &AppState, f: impl FnOnce() -> ApiResult<T>) -> ApiResult<T> {
    match st.editor() {
        Some(e) => {
            let _w = lock(&e.write);
            e.with_undo(f)
        }
        None => f(),
    }
}

fn ed(st: &AppState) -> ApiResult<&EditorState> {
    st.editor().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "the editor is not enabled".into()))
}

async fn profile_doc(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let e = ed(&st)?;
    let p = crate::profile::Profile::load(&e.cfg.paths.profile).map_err(internal)?;
    Ok(Json(json!({
        "headlines": p.headlines.iter().enumerate().map(|(i, h)| json!({"id": format!("headline/{i}"), "text": h})).collect::<Vec<_>>(),
        "summaries": p.summaries.iter().enumerate().map(|(i, s)| json!({"id": format!("summary/{i}"), "text": s.text})).collect::<Vec<_>>(),
        "skills": p.skills.iter().enumerate().map(|(i, g)| json!({"id": format!("skillgroup/{i}"), "category": g.category, "text": g.items.join(", ")})).collect::<Vec<_>>(),
        // profile-entry-add-delete: each entry's id, and its dates split for the editor's form.
        "experience": p.experience.iter().enumerate().map(|(r, x)| json!({
            "id": format!("role/{r}"), "index": r, "title": x.title, "company": x.company, "location": x.location, "dates": x.dates,
            "start": split_dates(&x.dates).0, "end": split_dates(&x.dates).1, "max_bullets": x.max_bullets,
            "bullets": x.bullets.iter().enumerate().map(|(b, bl)| json!({"id": format!("exp/{r}/b/{b}"), "text": bl.text, "pin": bl.pin, "boost": bl.boost})).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "projects": p.projects.iter().enumerate().map(|(i, x)| json!({
            "id": format!("proj/{i}"), "index": i, "name": x.name, "stack": x.stack, "dates": x.dates,
            "start": split_dates(&x.dates).0, "end": split_dates(&x.dates).1,
            "bullets": x.bullets.iter().enumerate().map(|(b, t)| json!({"id": format!("proj/{i}/b/{b}"), "text": t})).collect::<Vec<_>>(),
        })).collect::<Vec<_>>(),
        "education": p.education.iter().enumerate().map(|(i, x)| json!({
            "id": format!("edu/{i}"), "index": i, "school": x.school, "degree": x.degree, "location": x.location, "dates": x.dates,
            "start": split_dates(&x.dates).0, "end": split_dates(&x.dates).1,
        })).collect::<Vec<_>>(),
        "can_undo": e.doc().can_undo(),
    })))
}

async fn profile_op(State(st): State<AppState>, Json(op): Json<Op>) -> ApiResult<Json<Value>> {
    let e = ed(&st)?;
    let _w = lock(&e.write);
    let doc = e.doc();
    // How this op shifts ids, so every resume's overrides follow their lines.
    let reindex = match &op {
        // profile-entry-add-delete: a role's or a project's bullets move with it; a deleted one's go.
        Op::Delete { id } if parse_entry(id).is_some() => match parse_entry(id) {
            Some(Entry::Role(role)) => Some(Reindex::RoleDelete { role }),
            Some(Entry::Project(project)) => Some(Reindex::ProjectDelete { project }),
            _ => None,
        },
        Op::Move { id, up } if parse_entry(id).is_some() => {
            let (from, e) = parse_entry(id).map(|e| (e.index(), e)).expect("checked");
            match (if *up { from.checked_sub(1) } else { Some(from + 1) }, e) {
                (Some(to), Entry::Role(_)) => Some(Reindex::RoleMove { from, to }),
                (Some(to), Entry::Project(_)) => Some(Reindex::ProjectMove { from, to }),
                _ => None,
            }
        }
        Op::Delete { id } => match crate::profile_edit::parse_id(id) {
            Ok(Target::Exp(role, index)) => Some(Reindex::Delete { role, index }),
            Ok(Target::Proj(project, index)) => Some(Reindex::ProjDelete { project, index }),
            // profile-add-delete: the later headlines, summaries and skill groups move up one.
            Ok(Target::Headline(index)) => Some(Reindex::TopDelete { prefix: "headline", index }),
            Ok(Target::Summary(index)) => Some(Reindex::TopDelete { prefix: "summary", index }),
            Ok(Target::SkillGroup(index)) => Some(Reindex::TopDelete { prefix: "skillgroup", index }),
            Err(_) => None,
        },
        Op::Move { id, up } => match crate::profile_edit::parse_id(id) {
            Ok(Target::Exp(role, b)) => (if *up { b.checked_sub(1) } else { Some(b + 1) }).map(|o| Reindex::Swap { role, a: b, b: o }),
            _ => None,
        },
        _ => None,
    };
    let summary = op_summary(&op);
    let created = e.with_undo(|| {
        let created = doc.apply(op).map_err(|err| bad(format!("{err:#}")))?;
        if let Some(r) = reindex {
            e.store.with(|s| s.overrides().reindex_all(&r)).map_err(internal)?;
        }
        Ok(created)
    })?;
    crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, &summary.0, summary.1.as_deref().or(created.as_deref()));
    Ok(Json(json!({ "ok": true, "id": created })))
}

/// The audit summary of a profile op: its name and the line it targets, never its text.
fn op_summary(op: &Op) -> (String, Option<String>) {
    let (name, id) = match op {
        Op::SetText { id, .. } => ("set_text", Some(id.clone())),
        Op::AddBullet { role, .. } => ("add_bullet", Some(format!("exp/{role}"))),
        Op::Delete { id } => ("delete", Some(id.clone())),
        Op::Move { id, up } => (if *up { "move_up" } else { "move_down" }, Some(id.clone())),
        Op::Pin { id, pin } => (if *pin { "pin" } else { "unpin" }, Some(id.clone())),
        Op::Boost { id, .. } => ("boost", Some(id.clone())),
        Op::AddHeadline { .. } => ("add_headline", None),
        Op::AddSummary { .. } => ("add_summary", None),
        Op::AddSkillGroup { .. } => ("add_skill_group", None),
        Op::SetCategory { id, .. } => ("set_category", Some(id.clone())),
        Op::AddRole(_) => ("add_role", None),
        Op::SetRole { id, .. } => ("set_role", Some(id.clone())),
        Op::AddEducation(_) => ("add_education", None),
        Op::SetEducation { id, .. } => ("set_education", Some(id.clone())),
        Op::AddProject(_) => ("add_project", None),
        Op::SetProject { id, .. } => ("set_project", Some(id.clone())),
        Op::AddProjectBullet { project, .. } => ("add_project_bullet", Some(format!("proj/{project}"))),
    };
    (format!("Profile edit: {name} {}", id.as_deref().unwrap_or("")), id)
}

async fn profile_undo(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let e = ed(&st)?;
    let _w = lock(&e.write);
    let latest = e.doc().latest_backup();
    // Read the override snapshot first: a damaged one must stop the undo before the profile changes.
    let snap = match &latest {
        Some(b) => EditorState::read_snapshot(b).map_err(|err| {
            internal(format!(
                "the override snapshot {} saved with the last profile backup can't be read ({err}); nothing was undone. \
                 Remove that file to undo the profile without its per-resume overrides",
                b.with_extension("overrides.json").display()
            ))
        })?,
        None => None,
    };
    let Some(b) = &latest else { return Ok(Json(json!({ "undone": false }))) };
    let restored = e.undo_with_overrides(b, snap).map_err(|err| internal(format!("{err:#}")))?;
    crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, "Profile edit: undo of the last edit", None);
    // The undo stands from here; a backup that can't be cleared is a warning, not a failure.
    match restored.finish() {
        Ok(()) => Ok(Json(json!({ "undone": true }))),
        Err(err) => Ok(Json(json!({ "undone": true, "warning": format!("{err:#}") }))),
    }
}

/// Queue a rebuild of an application with its saved JD, headline and listing source.
fn queue_rebuild(st: &AppState, app_id: &str) -> ApiResult<String> {
    queue_rebuild_as(st, app_id, None)
}

/// Queue a rebuild, with `headline` instead of the last build's when given. The build uses this
/// resume's own build options over the defaults (add-resume-build-options); a headline fixed in
/// them wins over the last build's.
fn queue_rebuild_as(st: &AppState, app_id: &str, headline: Option<String>) -> ApiResult<String> {
    let app = st.application(app_id).ok_or_else(not_found)?;
    let jd = std::fs::read_to_string(&app.jd_file).map_err(|_| bad("the job description for this resume is missing; rebuild it from the Resumes stage"))?;
    let own = crate::build_options_api::resume_options(st, &app);
    let fixed = own.headline.is_some() || crate::build_options_api::defaults(st).headline.is_some();
    // jd-title-headline: only a headline that was fixed carries over; a picked one would pin the
    // profile headline over the mission's role on every rebuild.
    let was_fixed = app.report.headline_origin.as_deref() == Some("fixed");
    let headline = headline.or_else(|| (!fixed && was_fixed).then(|| app.report.headline.clone())).filter(|h| !h.trim().is_empty());
    // profile-add-delete: a headline deleted from the profile since is not used again; the build
    // picks the best one the profile still has.
    let headline = match (headline, st.editor()) {
        (Some(h), Some(e)) => crate::profile::Profile::load(&e.cfg.paths.profile).ok().filter(|p| !p.headlines.iter().any(|x| x.trim() == h.trim())).map_or(Some(h), |_| None),
        (h, _) => h,
    };
    let (jd, brief) = if app.report.from_brief { (String::new(), Some(jd)) } else { (jd, None) };
    enqueue_run(
        st,
        RunReq {
            jd,
            job: app.job.clone(),
            url: None,
            headline,
            max_pages: None,
            brief,
            source_url: None,
            source_title: None,
            source_company: None,
            carry_source: app.report.source.clone(),
            options: (!own.is_empty()).then_some(own),
            rebuild_of: Some(app.id.clone()),
        },
    )
}

#[derive(Deserialize)]
struct EditReq {
    #[serde(default)]
    app_id: Option<String>,
    id: String,
    #[serde(default)]
    text: Option<String>,
    #[serde(default)]
    hide: Option<bool>,
    /// Drop this resume's override for the line.
    #[serde(default)]
    reset: bool,
    /// "resume" (this application only) or "everywhere" (profile.toml).
    scope: String,
    #[serde(default = "yes")]
    rebuild: bool,
    /// The text the user was looking at; a mismatch means the line moved or changed (409).
    #[serde(default)]
    expected_old: Option<String>,
}

fn conflict_unless_same(expected: &Option<String>, current: &str) -> ApiResult<()> {
    match expected {
        Some(x) if x.trim() != current.trim() => Err(ApiError(
            StatusCode::CONFLICT,
            "This line changed since the resume was built (the profile was edited). Reload and try again.".into(),
        )),
        _ => Ok(()),
    }
}

/// Queue a rebuild once the running one for this job finishes (bounded wait); at most one
/// waiting rebuild per application.
fn rebuild_when_free(st: AppState, app_id: String) {
    let Ok(e) = ed(&st) else { return };
    let pending = e.pending.clone();
    if !lock(&pending).insert(app_id.clone()) {
        return;
    }
    tokio::spawn(async move {
        struct Done(Arc<Mutex<std::collections::HashSet<String>>>, String);
        impl Drop for Done {
            fn drop(&mut self) {
                lock(&self.0).remove(&self.1);
            }
        }
        let _done = Done(pending, app_id.clone());
        for _ in 0..1200 {
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
            match queue_rebuild(&st, &app_id) {
                Ok(_) => return,
                Err(ApiError(StatusCode::CONFLICT, _)) | Err(ApiError(StatusCode::TOO_MANY_REQUESTS, _)) => continue,
                Err(_) => return,
            }
        }
    });
}
fn yes() -> bool {
    true
}

async fn edit_line(State(st): State<AppState>, Json(req): Json<EditReq>) -> ApiResult<Json<Value>> {
    let e = ed(&st)?;
    crate::profile_edit::parse_id(&req.id).map_err(|err| bad(err.to_string()))?;
    if let Some(a) = &req.app_id {
        check_id(a)?;
    }
    let app = match &req.app_id {
        Some(a) => Some(st.application(a).ok_or_else(not_found)?),
        None => None,
    };
    {
        let _w = lock(&e.write);
        match req.scope.as_str() {
            "resume" => {
                let app = app.as_ref().ok_or_else(|| bad("pick the resume this edit is for"))?;
                let mut o = e.overrides_of(app.key())?;
                let base = e.cfg.paths.load().map_err(internal)?.0;
                let profile_text = crate::profile_edit::text_of(&base, &req.id).map_err(|err| bad(err.to_string()))?;
                let effective = o.replace.get(&req.id).filter(|_| o.was.get(&req.id).is_none_or(|w| w.trim() == profile_text.trim())).cloned().unwrap_or_else(|| profile_text.clone());
                conflict_unless_same(&req.expected_old, &effective)?;
                if req.text.is_some() {
                    o.remember(&req.id, &profile_text);
                }
                if req.reset {
                    o.clear_text(&req.id);
                    o.hide(&req.id, false).ok();
                }
                if let Some(t) = &req.text {
                    o.set_text(&req.id, t).map_err(|err| bad(err.to_string()))?;
                }
                if let Some(h) = req.hide {
                    o.hide(&req.id, h).map_err(|err| bad(err.to_string()))?;
                }
                e.save_overrides(app.key(), &o)?;
            }
            "everywhere" => {
                if req.hide.is_some() {
                    return Err(bad("hiding applies to one resume; to remove a bullet everywhere, delete it in the Profile stage"));
                }
                let text = req.text.as_ref().ok_or_else(|| bad("text is required"))?;
                let current = e.doc().get_text(&req.id).map_err(|err| bad(err.to_string()))?;
                let own = app.as_ref().and_then(|a| e.overrides_of(a.key()).ok()).and_then(|o| o.replace.get(&req.id).cloned());
                // The user may be looking at the profile text or at this resume's own override.
                if own.as_deref().map(str::trim) != req.expected_old.as_deref().map(str::trim) {
                    conflict_unless_same(&req.expected_old, &current)?;
                }
                e.with_undo(|| {
                    e.doc().apply(Op::SetText { id: req.id.clone(), text: text.clone() }).map_err(|err| bad(format!("{err:#}")))?;
                    // The everywhere edit supersedes this resume's override for the line (restored by Undo).
                    if let Some(a) = &app {
                        let mut o = e.overrides_of(a.key())?;
                        if o.replace.contains_key(&req.id) {
                            o.clear_text(&req.id);
                            e.save_overrides(a.key(), &o)?;
                        }
                    }
                    Ok(())
                })?;
            }
            _ => return Err(bad("scope must be \"resume\" or \"everywhere\"")),
        }
    }
    let summary = match (&app, req.scope.as_str()) {
        (Some(a), "resume") => format!("Resume line edited for application {}: {}", a.id, req.id),
        _ => format!("Profile edit: set_text {} (everywhere)", req.id),
    };
    crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, &summary, Some(&req.id));
    let (run_id, pending) = match (&app, req.rebuild) {
        (Some(a), true) => rebuild_or_wait(&st, &a.id)?,
        _ => (None, false),
    };
    Ok(Json(json!({ "ok": true, "run_id": run_id, "rebuild_pending": pending })))
}

async fn rebuild(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    ed(&st)?;
    Ok(Json(json!({ "run_id": queue_rebuild(&st, &id)? })))
}

async fn chat_status(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    ed(&st)?;
    let st2 = st.clone();
    tokio::task::spawn_blocking(move || Json(chat_status_json(&st2))).await.map_err(internal)
}

/// Connect the chat to the user's Claude subscription through their signed-in Claude Code CLI
/// (the older Settings card; the same switch as `PUT /api/ai/provider {"provider":"claude-code"}`).
async fn chat_connect(State(st): State<AppState>) -> ApiResult<(StatusCode, Json<Value>)> {
    ed(&st)?;
    let st2 = st.clone();
    let res = tokio::task::spawn_blocking(move || st2.ai().switch(crate::ai::choice::ProviderKind::ClaudeCode, st2.store())).await.map_err(internal)?;
    use crate::api::ai_api::SwitchError;
    match res {
        Ok(()) => Ok((StatusCode::OK, Json(json!({ "ok": true, "provider": "claude-code", "plan": st.ai().plan() })))),
        Err(SwitchError::Refused(r)) if r.code == "cli_signed_out" => Ok((
            StatusCode::CONFLICT,
            Json(json!({
                "error": crate::ai::copy::AI_CLI_SIGNED_OUT,
                "code": r.code,
            })),
        )),
        Err(SwitchError::Refused(r)) if r.code == "cli_missing" => Ok((
            StatusCode::CONFLICT,
            Json(json!({
                "error": crate::ai::copy::AI_CLI_MISSING,
                "code": r.code,
            })),
        )),
        Err(SwitchError::Refused(r)) => Ok((StatusCode::CONFLICT, Json(json!({ "error": r.copy, "code": r.code })))),
        Err(SwitchError::Check(err)) => Err(ApiError(StatusCode::BAD_GATEWAY, format!("couldn't check Claude Code sign-in: {err}"))),
    }
}

/// Forget the remembered provider and pick again from what is available (the older Settings card).
async fn chat_disconnect(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    ed(&st)?;
    let st2 = st.clone();
    tokio::task::spawn_blocking(move || st2.ai().forget_choice(st2.store())).await.map_err(internal)?.map_err(internal)?;
    Ok(Json(json!({ "ok": true, "available": st.ai_provider().is_some() })))
}

#[derive(Deserialize)]
struct ChatReq {
    #[serde(default)]
    app_id: Option<String>,
    messages: Vec<ChatMsg>,
}

async fn chat(State(st): State<AppState>, Json(req): Json<ChatReq>) -> ApiResult<Json<Value>> {
    let e = ed(&st)?;
    let assistant = st.ai_provider().ok_or_else(|| {
        ApiError(StatusCode::CONFLICT, crate::ai::copy::AI_OFF.into())
    })?;
    let messages = sanitize_messages(&req.messages).map_err(|err| bad(err.to_string()))?;
    let last_question = messages.last().map(|m| m.content.clone());
    let app = match &req.app_id {
        Some(a) => {
            check_id(a)?;
            Some(st.application(a).ok_or_else(not_found)?)
        }
        None => None,
    };
    let paths = e.cfg.paths.clone();
    let result = tokio::task::spawn_blocking(move || -> anyhow::Result<Value> {
        let job = app.as_ref().map(|a| a.job.clone()).unwrap_or_else(|| "(no resume open)".into());
        // This resume's overrides are under its stable key, not its (renamable) name.
        let key = app.as_ref().map_or_else(|| job.clone(), |a| a.key().to_string());
        let (profile, lex, _) = paths.load_for(&key)?;
        let doc = app.as_ref().map(|a| a.report.document.clone()).unwrap_or_default();
        let jd = app.as_ref().and_then(|a| std::fs::read_to_string(&a.jd_file).ok()).unwrap_or_default();
        let profile_text = profile.full_plain_text();
        let system = build_system(&doc, &profile_text, &jd.chars().take(20_000).collect::<String>(), &job);
        let out = crate::ai::chat(&*assistant, &system, &messages, &LineGuard { doc: &doc, profile_text: &profile_text, lex: &lex })?;
        Ok(json!({ "reply": out.reply, "reply_unverified": out.reply_unverified, "proposals": out.proposals, "document_available": !doc.is_empty() }))
    })
    .await
    .map_err(internal)?;
    let out = result.map_err(|err| ApiError(StatusCode::BAD_GATEWAY, err.to_string()))?;
    // Save the exchange to this resume's conversation.
    if let (Some(app_id), Some(q)) = (&req.app_id, last_question) {
        let _w = lock(&e.write);
        // The reply still reaches the user if the conversation can't be saved (e.g. the resume was
        // just deleted). A conversation that can't be read is left alone, never overwritten.
        if let Ok(mut thread) = e.read_thread(app_id) {
            thread.push(json!({ "role": "user", "content": q }));
            thread.push(json!({ "role": "assistant", "content": out["reply"], "proposals": out["proposals"], "reply_unverified": out["reply_unverified"] }));
            let start = thread.len().saturating_sub(MAX_THREAD_MESSAGES);
            if let Ok(clean) = clean_thread(&thread[start..]) {
                let _ = e.write_thread(app_id, &clean);
            }
        }
    }
    Ok(Json(out))
}

async fn chat_threads(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let e = ed(&st)?;
    let counts = e.store.with(|s| s.chats().counts()).map_err(internal)?;
    Ok(Json(json!(counts)))
}

async fn thread_get(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    let e = ed(&st)?;
    Ok(Json(json!({ "messages": e.read_thread(&id).map_err(internal)? })))
}

#[derive(Deserialize)]
struct ThreadReq {
    messages: Vec<Value>,
}

async fn thread_put(State(st): State<AppState>, Path(id): Path<String>, Json(req): Json<ThreadReq>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    let e = ed(&st)?;
    st.application(&id).ok_or_else(not_found)?;
    let clean = clean_thread(&req.messages).map_err(bad)?;
    let _w = lock(&e.write);
    e.write_thread(&id, &clean).map_err(internal)?;
    Ok(Json(json!({ "ok": true, "count": clean.len() })))
}

async fn thread_delete(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    let e = ed(&st)?;
    let _w = lock(&e.write);
    e.delete_thread(&id).map_err(internal)?;
    Ok(Json(json!({ "ok": true })))
}

// ------------------------------------------------------------------ add-assistant 6.1: mission actions
//
// The assistant's `mission.*` actions (api::assistant_api, its `mission` module) write through
// these, under the same lock and with the same rebuilds as `/api/edits`.

/// Run `f` on one resume's overrides under the profile-write lock, then save them.
pub(crate) fn with_overrides<T>(st: &AppState, job: &str, f: impl FnOnce(&mut Overrides) -> ApiResult<T>) -> ApiResult<T> {
    let e = ed(st)?;
    let _w = lock(&e.write);
    let mut o = e.overrides_of(job)?;
    let out = f(&mut o)?;
    e.save_overrides(job, &o)?;
    Ok(out)
}

/// The text a resume prints for line `id` now: its override while it still applies, else the
/// profile text (as `/api/edits` works it out).
pub(crate) fn effective_line(o: &Overrides, profile: &crate::profile::Profile, id: &str) -> ApiResult<String> {
    let profile_text = crate::profile_edit::text_of(profile, id).map_err(|err| bad(err.to_string()))?;
    Ok(o.replace.get(id).filter(|_| o.was.get(id).is_none_or(|w| w.trim() == profile_text.trim())).cloned().unwrap_or(profile_text))
}

/// Set a profile line for every resume (the "everywhere" scope of `/api/edits`): refused (409)
/// unless the line still reads `expected`, as the profile or as `app`'s own override. Returns the
/// backup the write made and the profile file as written (read under the lock).
pub(crate) fn set_line_everywhere(st: &AppState, app: &crate::tracker::Application, id: &str, text: &str, expected: &str) -> ApiResult<(Option<PathBuf>, String)> {
    let e = ed(st)?;
    let _w = lock(&e.write);
    let current = e.doc().get_text(id).map_err(|err| bad(err.to_string()))?;
    let own = e.overrides_of(app.key()).ok().and_then(|o| o.replace.get(id).cloned());
    if own.as_deref().map(str::trim) != Some(expected.trim()) {
        conflict_unless_same(&Some(expected.to_string()), &current)?;
    }
    e.with_undo(|| {
        e.doc().apply(Op::SetText { id: id.to_string(), text: text.to_string() }).map_err(|err| bad(format!("{err:#}")))?;
        let mut o = e.overrides_of(app.key())?;
        if o.replace.contains_key(id) {
            o.clear_text(id);
            e.save_overrides(app.key(), &o)?;
        }
        Ok(())
    })?;
    let written = std::fs::read_to_string(&e.cfg.paths.profile).map_err(internal)?;
    Ok((e.doc().latest_backup(), written))
}

/// Rebuild a resume after a change: now, or right after its running build (at most one waiting).
/// Returns the run id when it started now.
/// Queue a rebuild now: (its run, false); when this resume is building or the queue is full, once
/// it is free: (None, true).
pub(crate) fn rebuild_or_wait(st: &AppState, app_id: &str) -> ApiResult<(Option<String>, bool)> {
    match queue_rebuild(st, app_id) {
        Ok(r) => Ok((Some(r), false)),
        // Saved; this resume is already building, so rebuild again right after it.
        Err(ApiError(StatusCode::CONFLICT, _)) | Err(ApiError(StatusCode::TOO_MANY_REQUESTS, _)) => {
            rebuild_when_free(st.clone(), app_id.to_string());
            Ok((None, true))
        }
        Err(err) => Err(err),
    }
}

pub(crate) fn rebuild_soon(st: &AppState, app_id: &str) -> ApiResult<Option<String>> {
    match queue_rebuild(st, app_id) {
        Ok(r) => Ok(Some(r)),
        Err(ApiError(StatusCode::CONFLICT, _)) | Err(ApiError(StatusCode::TOO_MANY_REQUESTS, _)) => {
            rebuild_when_free(st.clone(), app_id.to_string());
            Ok(None)
        }
        Err(err) => Err(err),
    }
}

/// Queue a rebuild of a resume with another headline (409 while it is building).
pub(crate) fn rebuild_with_headline(st: &AppState, app_id: &str, headline: &str) -> ApiResult<String> {
    ed(st)?;
    queue_rebuild_as(st, app_id, Some(headline.to_string()))
}
