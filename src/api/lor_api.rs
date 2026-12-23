//! Letters-of-recommendation API: recommenders, evidence catalog, drafting, rendering, approval and
//! "send for review" through the connected Gmail (shares the outreach send lock and daily cap).

use crate::lor::{compose_letter, render_tex, LetterContext, LetterStatus, NewRecommender};
use crate::mail::Outgoing;
use crate::outreach_api::os;
use crate::server::{bad, check_id, internal, lock, not_found, ApiError, ApiResult, AppState};
use crate::store::audit::{AuditKind, AuditOutcome};
use crate::tracker::now_ms;
use axum::body::Body;
use crate::gate_versions;
use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/profile/bullets", get(bullets))
        .route("/api/letters", get(overview))
        .route("/api/recommenders", post(add_recommender))
        .route("/api/recommenders/{id}", put(update_recommender).delete(remove_recommender))
        .route("/api/letters/generate", post(generate))
        .route("/api/letters/{id}", patch(edit).delete(delete_letter))
        .route("/api/letters/{id}/render", post(render))
        .route("/api/letters/{id}/approve", post(approve))
        .route("/api/letters/{id}/send", post(send_for_review))
        .route("/letters/{id}/pdf", get(pdf))
}

fn profile(st: &AppState) -> ApiResult<crate::profile::Profile> {
    let o = os(st)?;
    Ok(o.cfg.paths.load().map_err(internal)?.0)
}

async fn bullets(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    Ok(Json(serde_json::to_value(profile(&st)?.bullet_catalog()).map_err(internal)?))
}

async fn overview(State(st): State<AppState>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    let p = profile(&st)?;
    let l = lock(&o.lor);
    let mut letters = l.letters().to_vec();
    letters.sort_by_key(|l| std::cmp::Reverse(l.updated_ms));
    Ok(Json(json!({ "recommenders": l.recommenders(), "letters": letters, "candidate_name": p.basics.name })))
}

async fn add_recommender(State(st): State<AppState>, Json(r): Json<NewRecommender>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    let p = profile(&st)?;
    let rec = lock(&o.lor).add_recommender(r, &p).map_err(|e| bad(e.to_string()))?;
    Ok(Json(serde_json::to_value(rec).map_err(internal)?))
}

async fn update_recommender(State(st): State<AppState>, Path(id): Path<String>, Json(r): Json<NewRecommender>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    let o = os(&st)?;
    let p = profile(&st)?;
    let mut l = lock(&o.lor);
    if l.recommender(&id).is_none() {
        return Err(not_found());
    }
    let rec = l.update_recommender(&id, r, &p).map_err(|e| bad(e.to_string()))?;
    Ok(Json(serde_json::to_value(rec).map_err(internal)?))
}

async fn remove_recommender(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<gate_versions::Expect>) -> ApiResult<StatusCode> {
    check_id(&id)?;
    let o = os(&st)?;
    let mut lor = lock(&o.lor);
    // The version a user-gated card showed (final-lows 3), checked under the same lock.
    if q.expect.is_some() {
        let r = lor.recommender(&id).ok_or_else(not_found)?;
        let n = lor.letters().iter().filter(|l| l.recommender_id == r.id).count();
        gate_versions::check(q.expect.as_deref(), &gate_versions::recommender(r, n))?;
    }
    lor.remove_recommender(&id).map_err(|_| not_found())?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
struct GenerateReq {
    recommender_id: String,
    #[serde(default)]
    app_id: Option<String>,
    #[serde(default)]
    addressee: Option<String>,
}

async fn generate(State(st): State<AppState>, Json(req): Json<GenerateReq>) -> ApiResult<Json<Value>> {
    let o = os(&st)?;
    check_id(&req.recommender_id)?;
    let p = profile(&st)?;
    let rec = lock(&o.lor).recommender(&req.recommender_id).cloned().ok_or_else(not_found)?;
    let app = match &req.app_id {
        Some(id) => {
            check_id(id)?;
            Some(st.application(id).ok_or_else(not_found)?)
        }
        None => None,
    };
    let (role, company) = crate::store::missions::draft_role_company(app.as_ref(), None, None);
    let addressee = req.addressee.filter(|a| !a.trim().is_empty()).unwrap_or_else(|| match &company {
        Some(c) => format!("Dear {c} Hiring Committee"),
        None => "Dear Hiring Committee".into(),
    });
    let evidence: Vec<String> = rec.evidence.iter().filter_map(|id| p.bullet_text(id)).collect();
    let body = compose_letter(&LetterContext {
        candidate_name: p.basics.name.clone(),
        recommender: rec.clone(),
        evidence,
        role,
        company,
        addressee: addressee.clone(),
    })
    .map_err(|e| bad(e.to_string()))?;
    let letter = lock(&o.lor)
        .create_letter(&rec.id, app.as_ref().map(|a| a.id.as_str()), &addressee, &body)
        .map_err(|e| bad(e.to_string()))?;
    Ok(Json(serde_json::to_value(letter).map_err(internal)?))
}

#[derive(Deserialize)]
struct EditReq {
    addressee: String,
    body: String,
    /// The letter's `updated_ms` when the editor opened it (harden-assistant H9): a save over a
    /// newer version (another tab, the assistant) is refused with 409 and `current_version`.
    #[serde(default)]
    version: Option<u64>,
}

async fn edit(State(st): State<AppState>, Path(id): Path<String>, Json(req): Json<EditReq>) -> Response {
    let o = match check_id(&id).and_then(|()| os(&st)) {
        Ok(o) => o,
        Err(e) => return e.into_response(),
    };
    let mut l = lock(&o.lor);
    let Some(cur) = l.letter(&id) else { return not_found().into_response() };
    if req.version.is_some_and(|v| v != cur.updated_ms) {
        let body = json!({
            "error": "This letter changed since you opened it (in another tab or with the assistant). Reload it to see that version, or overwrite it with your text.",
            "code": "stale",
            "current_version": cur.updated_ms,
        });
        return (StatusCode::CONFLICT, Json(body)).into_response();
    }
    match l.update_letter(&id, &req.addressee, &req.body) {
        Ok(letter) => match serde_json::to_value(letter) {
            Ok(v) => Json(v).into_response(),
            Err(e) => internal(e).into_response(),
        },
        Err(e) => bad(e.to_string()).into_response(),
    }
}

async fn delete_letter(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<gate_versions::Expect>) -> ApiResult<StatusCode> {
    check_id(&id)?;
    let o = os(&st)?;
    let mut lor = lock(&o.lor);
    if q.expect.is_some() {
        let l = lor.letter(&id).ok_or_else(not_found)?;
        gate_versions::check(q.expect.as_deref(), &gate_versions::letter(l))?;
    }
    lor.delete_letter(&id).map_err(|_| not_found())?;
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) fn date_today() -> String {
    // "5 December 2026" in UTC without a date crate.
    let days = (now_ms() / 86_400_000) as i64;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    const MON: [&str; 12] =
        ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    format!("{d} {} {y}", MON[(m - 1) as usize])
}

/// Render a letter to `output/letters/Jordan-LOR-<Recommender>-<Target>.pdf`.
/// Returns the letter, whether it was watermarked, and the freshly compiled PDF in its build dir.
fn render_letter(st: &AppState, id: &str, date: Option<String>, force_watermark: bool) -> ApiResult<(crate::lor::Letter, bool, PathBuf)> {
    let o = os(st)?;
    let _one_render = lock(&o.render_lock);
    let p = o.cfg.paths.load().map_err(internal)?.0;
    let (letter, rec) = {
        let l = lock(&o.lor);
        let letter = l.letter(id).cloned().ok_or_else(not_found)?;
        let rec = l.recommender(&letter.recommender_id).cloned().ok_or_else(not_found)?;
        (letter, rec)
    };
    let approved = letter.status == LetterStatus::Approved && !force_watermark;
    let target = letter.app_id.as_ref().and_then(|a| st.application(a)).map(|a| a.job).unwrap_or_else(|| "General".into());
    // The letter id keeps every letter's PDF separate (two "General" letters never share a file).
    let stem = format!(
        "{}-LOR-{}-{}-{}",
        p.basics.first_name,
        crate::engine::slugify(&rec.name),
        crate::engine::slugify(&target),
        letter.id.trim_start_matches("lor-")
    );
    let dir: PathBuf = o.cfg.paths.out.join("letters");
    let build = dir.join("build").join(&letter.id);
    std::fs::create_dir_all(&build).map_err(internal)?;
    let tex_path = build.join(format!("{stem}.tex"));
    let date = date.unwrap_or_else(date_today);
    std::fs::write(&tex_path, render_tex(&letter, &rec, &p.basics.name, &date, approved)).map_err(internal)?;
    crate::engine::compile_tex(&tex_path, &build).map_err(|e| ApiError(StatusCode::UNPROCESSABLE_ENTITY, e.to_string()))?;
    let built = build.join(format!("{stem}.pdf"));
    if force_watermark {
        // Review copies never replace the letter's served PDF.
        return Ok((letter, true, built));
    }
    let pdf = dir.join(format!("{stem}.pdf"));
    std::fs::copy(&built, &pdf).map_err(internal)?;
    lock(&o.lor).set_pdf(id, &pdf).map_err(internal)?;
    let letter = lock(&o.lor).letter(id).cloned().ok_or_else(not_found)?;
    Ok((letter, !approved, built))
}

/// Optional `{"date": "5 December 2026"}`: the viewer's local date (the server only knows UTC).
fn requested_date(body: &[u8]) -> ApiResult<Option<String>> {
    if body.is_empty() {
        return Ok(None);
    }
    let v: Value = serde_json::from_slice(body).map_err(|_| bad("invalid JSON"))?;
    match v.get("date").and_then(Value::as_str) {
        None => Ok(None),
        Some(d) if !d.trim().is_empty() && d.chars().count() <= 40 && !d.chars().any(char::is_control) => Ok(Some(d.trim().to_string())),
        Some(_) => Err(bad("date must be one short line")),
    }
}

async fn render(State(st): State<AppState>, Path(id): Path<String>, body: axum::body::Bytes) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    let date = requested_date(&body)?;
    let st2 = st.clone();
    let (letter, watermarked, _) = tokio::task::spawn_blocking(move || render_letter(&st2, &id, date, false)).await.map_err(internal)??;
    Ok(Json(json!({ "letter": letter, "watermarked": watermarked })))
}

#[derive(Deserialize)]
struct ConfirmReq {
    #[serde(default)]
    confirm: bool,
    #[serde(default)]
    date: Option<String>,
    /// For approval: the `updated_ms` of the text the user is approving.
    #[serde(default)]
    version: Option<u64>,
    /// For a send: the digest of what the user reviewed (`Lor::send_digest`); an assistant's
    /// user-gated card sends it, checked under the send lock (assistant-full-coverage).
    #[serde(default)]
    expect: Option<String>,
}

async fn approve(State(st): State<AppState>, Path(id): Path<String>, Json(req): Json<ConfirmReq>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    if !req.confirm {
        return Err(bad("confirm that the recommender reviewed and approved this exact text"));
    }
    let version = req.version.ok_or_else(|| bad("approval must name the version of the text being approved"))?;
    let o = os(&st)?;
    let mut l = lock(&o.lor);
    let current = l.letter(&id).ok_or_else(not_found)?.updated_ms;
    if current != version {
        return Err(ApiError(StatusCode::CONFLICT, "the letter changed since you looked at it; review the latest text, then approve".into()));
    }
    l.approve(&id, now_ms()).map_err(internal)?;
    crate::privacy_api::audit_after(&st, AuditKind::Approval, "Letter approved by its recommender", Some(&id));
    Ok(Json(serde_json::to_value(l.letter(&id).cloned().unwrap()).map_err(internal)?))
}

async fn send_for_review(State(st): State<AppState>, Path(id): Path<String>, Json(req): Json<ConfirmReq>) -> ApiResult<Json<Value>> {
    check_id(&id)?;
    if !req.confirm {
        return Err(bad("sending needs an explicit confirmation"));
    }
    if let Some(d) = &req.date {
        if d.trim().is_empty() || d.chars().count() > 40 || d.chars().any(char::is_control) {
            return Err(bad("date must be one short line"));
        }
    }
    let o = os(&st)?;
    // An assistant's user-gated card names the version it showed (assistant-full-coverage C3).
    if let Some(v) = req.version {
        if lock(&o.lor).letter(&id).ok_or_else(not_found)?.updated_ms != v {
            return Err(ApiError(StatusCode::CONFLICT, "the letter changed since you looked at it; nothing was sent. Review the latest text, then send".into()));
        }
    }
    let account = o.account()?;
    let _one_send = o.sending.lock().await;
    if let Some(x) = &req.expect {
        let l = lock(&o.lor);
        let letter = l.letter(&id).ok_or_else(not_found)?;
        let rec = l.recommender(&letter.recommender_id).ok_or_else(not_found)?;
        if *x != crate::lor::Lor::send_digest(letter, rec) {
            return Err(ApiError(StatusCode::CONFLICT, "the letter or its recommender changed since you reviewed it; nothing was sent. Review it again, then send".into()));
        }
    }
    let cap = lock(&o.settings).daily_cap;
    lock(&o.store).check_cap(now_ms(), cap).map_err(|e| ApiError(StatusCode::TOO_MANY_REQUESTS, e.to_string()))?;
    let st2 = st.clone();
    let id2 = id.clone();
    // The recommender always gets a watermarked review copy, compiled just now for this send.
    let (letter, _, pdf) = tokio::task::spawn_blocking(move || render_letter(&st2, &id2, req.date, true)).await.map_err(internal)??;
    let rec = lock(&o.lor).recommender(&letter.recommender_id).cloned().ok_or_else(not_found)?;
    let candidate = o.cfg.paths.load().map_err(internal)?.0.basics.name;
    let bytes = tokio::fs::read(&pdf).await.map_err(internal)?;
    let first = rec.name.split_whitespace().next().unwrap_or(&rec.name).to_string();
    let out = Outgoing {
        to_name: rec.name.clone(),
        to_email: rec.email.clone(),
        subject: format!("Draft recommendation letter for {candidate}: for your review"),
        body: format!(
            "Hi {first},\n\nThank you again for agreeing to write a recommendation. To save you time, I've attached a draft based on work you saw first-hand. \
Please edit anything you like (it should be in your words), then send me the final signed version or let me know you approve the text as written.\n\n\
The full text is below as well:\n\n{}\n\nThanks so much,\n{candidate}",
            letter.body
        ),
        attachment: Some((pdf.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "letter.pdf".into()), bytes)),
        in_reply_to: None,
    };
    // Recorded before the send: if the audit log can't be written, nothing is sent.
    let audit_id = crate::privacy_api::audit_begin(&st, AuditKind::Send, "Letter draft sent to its recommender for review", Some(&id))?;
    let mailer = o.cfg.mailer.clone();
    let sent = tokio::task::spawn_blocking(move || mailer.send(&account, &out)).await.map_err(internal);
    let outcome = if matches!(sent, Ok(Ok(_))) { AuditOutcome::Ok } else { AuditOutcome::Failed };
    crate::privacy_api::audit_finish(&st, audit_id, outcome);
    sent?.map_err(|e| ApiError(StatusCode::BAD_GATEWAY, e.to_string()))?;
    let now = now_ms();
    if let Err(e) = lock(&o.store).note_external_send(now) {
        eprintln!("warning: letter sent but not counted toward the daily cap: {e}");
    }
    lock(&o.lor).mark_sent_for_review(&id, now).map_err(internal)?;
    Ok(Json(serde_json::to_value(lock(&o.lor).letter(&id).cloned().unwrap()).map_err(internal)?))
}

async fn pdf(State(st): State<AppState>, Path(id): Path<String>) -> ApiResult<Response> {
    check_id(&id)?;
    let o = os(&st)?;
    let path = lock(&o.lor).letter(&id).and_then(|l| l.pdf.clone()).ok_or_else(not_found)?;
    let root = o.cfg.paths.out.join("letters").canonicalize().map_err(|_| not_found())?;
    let canon = path.canonicalize().map_err(|_| not_found())?;
    if !canon.starts_with(&root) || !canon.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf")) {
        return Err(not_found());
    }
    let bytes = tokio::fs::read(&canon).await.map_err(|_| not_found())?;
    let mut h = HeaderMap::new();
    h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/pdf"));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    let name: String = canon.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default().chars().filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c)).collect();
    h.insert(header::CONTENT_DISPOSITION, HeaderValue::from_str(&format!("inline; filename=\"{name}\"")).map_err(internal)?);
    Ok((h, Body::from(bytes)).into_response())
}
