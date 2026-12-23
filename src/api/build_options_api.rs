//! Resume build options over HTTP (add-resume-build-options) and stale detection
//! (add-resume-rebuild).
//!
//! - `GET/PUT/DELETE /api/resume-defaults`: Settings → Resume defaults, with the profile's choices
//!   (headlines, summaries, links, the sections it has content for, its own page limit).
//! - `GET/PUT /api/applications/{id}/options`: one resume's own options; a save rebuilds it.
//! - `GET /api/applications/build-state`: per resume, whether it is stale (built from an older
//!   profile or older options) and whether it uses the defaults.
//!
//! Options are stored in the settings table: the defaults under [`DEFAULTS`], a resume's own under
//! `build_options/<application id>` (removed with the application).

use crate::build_options::{available, inputs_hash, stale_reason, BuildOptions, Pages};
use crate::profile::Profile;
use crate::server::{bad, check_id, internal, not_found, ApiError, ApiResult, AppState};
use crate::store::audit::AuditKind;
use crate::tracker::Application;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

/// The settings key of the defaults.
pub const DEFAULTS: &str = crate::build_options::DEFAULTS_KEY;
/// When the defaults last changed (ms), for builds from before inputs hashes.
const DEFAULTS_MS: &str = "resume_defaults_ms";

fn resume_key(app_id: &str) -> String {
    format!("build_options/{app_id}")
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/resume-defaults", get(get_defaults).put(put_defaults).delete(reset_defaults))
        .route("/api/applications/build-state", get(build_state))
        .route("/api/applications/{id}/options", get(get_options).put(put_options))
}

/// The saved defaults (empty: everything automatic). A value that no longer parses reads as empty.
pub(crate) fn defaults(st: &AppState) -> BuildOptions {
    crate::build_options::saved_in(st.store())
}

/// The defaults as stored (None: nothing saved), for the assistant's stale check.
pub(crate) fn defaults_raw(st: &AppState) -> anyhow::Result<Option<Value>> {
    st.store().with(|s| s.settings().get(DEFAULTS))
}

/// Replace the stored defaults with `new` (None removes them) only while they are still `expect`;
/// false when they changed since (nothing written).
pub(crate) fn swap_defaults(st: &AppState, expect: &Option<Value>, new: Option<&Value>) -> anyhow::Result<bool> {
    st.store().with(|s| {
        s.transaction(|s| {
            if &s.settings().get(DEFAULTS)? != expect {
                return Ok(false);
            }
            match new {
                Some(v) => s.settings().set(DEFAULTS, v)?,
                None => {
                    s.settings().remove(DEFAULTS)?;
                }
            }
            s.settings().set(DEFAULTS_MS, &json!(crate::tracker::now_ms()))?;
            Ok(true)
        })
    })
}

/// Save the defaults (an empty set removes them) and note when they changed.
pub(crate) fn save_defaults(st: &AppState, o: &BuildOptions) -> anyhow::Result<()> {
    st.store().with(|s| {
        s.transaction(|s| {
            if o.is_empty() {
                s.settings().remove(DEFAULTS)?;
            } else {
                s.settings().set_as(DEFAULTS, o)?;
            }
            s.settings().set(DEFAULTS_MS, &json!(crate::tracker::now_ms()))
        })
    })
}

/// One resume's own options as saved (None: never set; empty: set back to the defaults).
pub(crate) fn saved_options(st: &AppState, app_id: &str) -> Option<BuildOptions> {
    st.store().with(|s| s.settings().get_as::<BuildOptions>(&resume_key(app_id))).ok().flatten()
}

/// One resume's own options: saved ones (empty once set back to the defaults), else the page
/// limit an older build was asked for.
pub(crate) fn resume_options(st: &AppState, app: &Application) -> BuildOptions {
    saved_options(st, &app.id).unwrap_or_else(|| BuildOptions { pages: app.report.max_pages.map(Pages::Limit), ..Default::default() })
}

/// Save one resume's own options. Empty options are kept as such ("uses the defaults"), so an
/// older build's page limit is not read back as its own.
pub(crate) fn save_resume_options(st: &AppState, app_id: &str, o: &BuildOptions) -> anyhow::Result<()> {
    st.store().with(|s| s.settings().set_as(&resume_key(app_id), o))
}

/// Forget a deleted resume's options.
pub(crate) fn forget(st: &AppState, app_id: &str) {
    let _ = st.store().with(|s| s.settings().remove(&resume_key(app_id)));
}

/// The profile file the HUD builds from (None without the editor).
fn profile_path(st: &AppState) -> Option<std::path::PathBuf> {
    st.editor().map(|e| e.profile_path().to_path_buf())
}

fn load_profile(st: &AppState) -> ApiResult<Profile> {
    let p = profile_path(st).ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "the editor is not enabled".into()))?;
    Profile::load(&p).map_err(|e| bad(format!("your profile can't be read ({e:#}); fix it in Settings → Profile")))
}

/// The hash of a build's inputs as they are now: the profile file and these effective options.
/// None without a profile to read.
pub(crate) fn current_hash(st: &AppState, effective: &BuildOptions) -> Option<String> {
    let raw = std::fs::read_to_string(profile_path(st)?).ok()?;
    Some(inputs_hash(&raw, effective))
}

/// Parse and check options from a request body: unknown fields and bad values are refused, and the
/// headline, summary and links must be the profile's own.
fn parse(v: Value, p: &Profile) -> ApiResult<BuildOptions> {
    let o: BuildOptions = serde_json::from_value(v).map_err(|e| bad(format!("these build options can't be used: {}", short_err(&e.to_string()))))?;
    let o = o.normalized();
    o.validate(p).map_err(bad)?;
    Ok(o)
}

/// serde's message without the "at line 1 column 9" tail.
fn short_err(e: &str) -> String {
    e.split(" at line ").next().unwrap_or(e).chars().take(200).collect()
}

/// Check options another path received (a new build, a batch), against the profile when there is one.
pub(crate) fn check(st: &AppState, o: BuildOptions) -> ApiResult<BuildOptions> {
    let o = o.normalized();
    if let Some(path) = profile_path(st) {
        if let Ok(p) = Profile::load(&path) {
            o.validate(&p).map_err(bad)?;
        }
    }
    Ok(o)
}

/// How many resumes are stale now.
fn stale_count(st: &AppState) -> usize {
    state_items(st).values().filter(|v| v["stale"] == true).count()
}

/// Per resume: stale, custom and its label.
fn state_items(st: &AppState) -> serde_json::Map<String, Value> {
    let apps: Vec<Application> = st.tracker().list().to_vec();
    let defaults = defaults(st);
    let raw = profile_path(st).and_then(|p| std::fs::read_to_string(p).ok());
    // When the inputs last changed, for builds without a hash: the profile file or the defaults.
    let profile_ms = profile_path(st).and_then(|p| std::fs::metadata(p).ok()?.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64);
    let defaults_ms = st.store().with(|s| s.settings().get(DEFAULTS_MS)).ok().flatten().and_then(|v| v.as_u64()).unwrap_or(0);
    let mut out = serde_json::Map::new();
    for a in apps {
        let own = resume_options(st, &a);
        let effective = own.over(&defaults);
        let why = raw.as_ref().and_then(|raw| stale_reason(a.report.inputs_hash.as_deref(), &inputs_hash(raw, &effective), built_ms(&a), profile_ms, defaults_ms));
        out.insert(a.id.clone(), json!({ "stale": why.is_some(), "reason": why, "custom": !own.is_empty(), "label": own.label() }));
    }
    out
}

/// When the resume's PDF was written (ms), else its last build time.
fn built_ms(a: &Application) -> Option<u64> {
    std::fs::metadata(&a.pdf).ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).or(Some(a.updated_ms))
}

async fn build_state(State(st): State<AppState>) -> Json<Value> {
    let items = tokio::task::spawn_blocking({
        let st = st.clone();
        move || state_items(&st)
    })
    .await
    .unwrap_or_default();
    let stale = items.values().filter(|v| v["stale"] == true).count();
    Json(json!({ "items": items, "stale": stale }))
}

/// The profile's choices for the Settings form.
fn profile_choices(p: &Profile) -> Value {
    json!({
        "page_default": p.layout.max_pages,
        "headlines": p.headlines,
        "summaries": p.summaries.iter().map(|s| s.text.clone()).collect::<Vec<_>>(),
        "links": p.basics.links.iter().map(|l| json!({ "label": l.label, "url": l.url })).collect::<Vec<_>>(),
        "sections": available(p),
    })
}

async fn get_defaults(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let p = load_profile(&st)?;
    Ok(Json(json!({ "options": defaults(&st), "profile": profile_choices(&p), "stale": stale_count(&st) })))
}

#[derive(Deserialize)]
struct OptionsReq {
    #[serde(default)]
    options: Value,
}

async fn put_defaults(State(st): State<AppState>, Json(req): Json<OptionsReq>) -> ApiResult<Json<Value>> {
    let p = load_profile(&st)?;
    let o = if req.options.is_null() { BuildOptions::default() } else { parse(req.options, &p)? };
    save_defaults(&st, &o).map_err(internal)?;
    let fields = o.fields();
    crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, &format!("Resume defaults saved ({})", if fields.is_empty() { "all automatic".into() } else { fields.join(", ") }), None);
    Ok(Json(json!({ "options": o, "stale": stale_count(&st) })))
}

async fn reset_defaults(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    save_defaults(&st, &BuildOptions::default()).map_err(internal)?;
    crate::privacy_api::audit_after(&st, AuditKind::ProfileEdit, "Resume defaults reset", None);
    Ok(Json(json!({ "options": BuildOptions::default(), "stale": stale_count(&st) })))
}

async fn get_options(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    let app = st.application(&id).ok_or_else(not_found)?;
    let own = resume_options(&st, &app);
    let effective = own.over(&defaults(&st));
    Ok(Json(json!({ "options": (!own.is_empty()).then_some(&own), "effective": effective, "label": own.label() })))
}

async fn put_options(State(st): State<AppState>, Path(id): Path<String>, Json(req): Json<OptionsReq>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    let app = st.application(&id).ok_or_else(not_found)?;
    let o = if req.options.is_null() { BuildOptions::default() } else { parse(req.options, &load_profile(&st)?)? };
    save_resume_options(&st, &app.id, &o).map_err(internal)?;
    let fields = o.fields();
    crate::privacy_api::audit_after(
        &st,
        AuditKind::ProfileEdit,
        &format!("Build options for application {}: {}", app.id, if fields.is_empty() { "uses the defaults".into() } else { fields.join(", ") }),
        Some(&app.id),
    );
    let (run_id, pending) = crate::editor_api::rebuild_or_wait(&st, &app.id)?;
    Ok(Json(json!({ "ok": true, "run_id": run_id, "rebuild_pending": pending, "label": o.label() })))
}
