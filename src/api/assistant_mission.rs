//! Mission actions on prepare, accept and undo (add-assistant tasks 6.1 and 7.1). A child module
//! of `assistant_api` (it shares its errors, sessions and audit), kept in its own file.
//!
//! Every write goes through the same paths as the Resumes stage: a line edit on one resume is a
//! per-resume override (`editor_api::with_overrides`, under the profile-write lock), an edit
//! everywhere is a profile write with its backup (`editor_api::set_line_everywhere`), and each
//! change queues the rebuild `/api/edits` would. Each apply checks the target still looks as it
//! did when the card was made (the line's text, the hide state, the headline, the notes) and each
//! undo checks it still looks as the accept left it; otherwise 409 `stale` and nothing changes.
//! The audit log gets one `profile_edit` entry per accept and per undo, never text.

use super::*;
use crate::ai::assistant::mission::{self as ms, MissionChange, Scope};
use crate::server::ApiError;

/// What an undo needs.
#[derive(Clone, Debug)]
pub(super) enum MissionApplied {
    /// This resume's override for the line before the accept, and what the accept stored.
    Line { replace: Option<String>, was: Option<String>, stored: String },
    /// An edit everywhere: the backup it made and the profile file's hash after it.
    Profile { backup: PathBuf, written: u64 },
    Hide,
    Headline,
    Notes,
    Options,
    Rename,
}

fn api_err(e: ApiError) -> AsError {
    let code = match e.0 {
        StatusCode::CONFLICT => "stale",
        StatusCode::BAD_REQUEST => "bad_request",
        StatusCode::NOT_FOUND => "not_found",
        _ => "internal",
    };
    err(e.0, code, e.1)
}

fn changed_since() -> ApiError {
    ApiError(StatusCode::CONFLICT, "This line changed since the suggestion was made. Ask again.".into())
}

fn busy() -> AsError {
    err(StatusCode::CONFLICT, "busy", "This resume is building now. Try again when the build finishes.")
}

/// The card, the text to guard and the change, checked against the application as it is now.
pub(super) fn prepare(st: &AppState, p: &Profile, raw: &RawAction) -> Result<(Card, Vec<GuardItem>, MissionChange), String> {
    let id = raw.args["id"].as_str().filter(|i| valid_id(i)).ok_or("give the application's id")?;
    ms::check_source(&raw.name, &raw.source)?;
    let app = st.application(id).ok_or("there's no such application")?;
    if raw.name == "mission.set_options" {
        return ms::prepare_options(&raw.args, &app, &crate::build_options_api::resume_options(st, &app), p);
    }
    let o = st.store().with(|s| s.overrides().get(app.key())).map_err(|e| format!("this resume's edits can't be read ({e:#})"))?;
    let prepared = ms::prepare(&raw.name, &raw.args, &app, &o, p)?;
    if let MissionChange::Rename { after, .. } = &prepared.2 {
        if st.tracker().name_taken(&app.id, after) {
            return Err("another mission already has that name".into());
        }
    }
    Ok(prepared)
}

/// The Resumes chat's reply check (resume-chat: fact-checked replies, unverified replies kept and
/// marked) for a turn about an open resume: the guard's problem when the reply states a fact that
/// is neither in the profile nor on the resume, else None.
pub(super) fn reply_note(st: &AppState, item: Option<(&str, &str)>, reply: &str, p: &Profile, lex: &crate::keywords::Lexicon) -> Option<String> {
    let (kind, id) = item?;
    if !matches!(kind, "application" | "mission") || !valid_id(id) || reply.trim().is_empty() {
        return None;
    }
    let app = st.application(id)?;
    crate::assist::reply_fact_problem(reply, &app.report.document, &p.full_plain_text(), lex).map(|r| r.chars().take(500).collect())
}

/// Why an open line-edit card can't be accepted any more: the line no longer reads as it did when
/// the card was made (edited in Resumes, or by another accepted card). None while it still does.
pub(super) fn stale_reason(st: &AppState, a: &Action) -> Option<String> {
    let Payload::Mission(MissionChange::EditLine { app, line, before, .. }) = &a.payload else { return None };
    let app = st.application(app)?;
    let (p, _, _) = load(st).ok()?;
    let o = st.store().with(|x| x.overrides().get(app.key())).ok()?;
    let now = crate::editor_api::effective_line(&o, &p, line).ok();
    (now.as_deref().map(str::trim) != Some(before.trim())).then(|| "This line changed since Claude suggested this. Ask again for a new suggestion.".to_string())
}

/// Whether the application a mission change names is still there.
pub(super) fn gone(st: &AppState, a: &Action) -> bool {
    matches!(&a.payload, Payload::Mission(m) if st.application(m.app()).is_none())
}

/// Apply every mission change of an accept, in order. What applied is recorded in `records` (so it
/// can't be applied twice, even when a later one fails); the runs started go into `runs`.
pub(super) fn accept(st: &AppState, picked: &[Action], records: &mut Vec<(String, Applied)>, runs: &mut Vec<String>) -> AsResult<()> {
    for a in picked {
        let Payload::Mission(m) = &a.payload else { continue };
        // The card that failed is named (harden-assistant H11): the panel says which didn't apply.
        let (applied, run) = apply(st, m).map_err(|e| AsError { extra: e.extra.clone().or_else(|| Some(("ids", serde_json::json!([a.id])))), ..e })?;
        runs.extend(run);
        // A rebuild has nothing to undo; it is still recorded as applied.
        records.push((a.id.clone(), Applied::Mission(applied)));
    }
    Ok(())
}

fn audit(st: &AppState, summary: String, app: &str) {
    crate::privacy_api::audit_after(st, AuditKind::ProfileEdit, &summary, Some(app));
}

fn rebuild(st: &AppState, app: &str) -> Option<String> {
    // The change is saved either way; a resume that can't rebuild now (its JD is gone) keeps it.
    crate::editor_api::rebuild_soon(st, app).ok().flatten()
}

fn profile_path(st: &AppState) -> AsResult<PathBuf> {
    Ok(crate::outreach_api::os(st).map_err(|_| internal("outreach is not enabled"))?.cfg.paths.profile.clone())
}

fn profile_hash(st: &AppState) -> AsResult<u64> {
    Ok(file_hash(&std::fs::read_to_string(profile_path(st)?).map_err(internal)?))
}

/// Whether the profile bullet at `line` still reads `text` (call under the profile-write lock).
fn same_bullet(profile: &std::path::Path, line: &str, text: &str) -> bool {
    Profile::load(profile).ok().and_then(|p| crate::profile_edit::text_of(&p, line).ok()).as_deref() == Some(text)
}

/// Apply one change: what undo needs (None for a rebuild) and the run it started.
fn apply(st: &AppState, ch: &MissionChange) -> AsResult<(Option<MissionApplied>, Option<String>)> {
    let app = st.application(ch.app()).ok_or_else(|| stale("That resume is gone. Nothing was changed."))?;
    let job = one_line(&app.job, 80);
    match ch {
        MissionChange::EditLine { line, before, after, scope: Scope::Resume, .. } => {
            let (p, _, _) = load(st)?;
            let rec = crate::editor_api::with_overrides(st, app.key(), |o| {
                if crate::editor_api::effective_line(o, &p, line)?.trim() != before.trim() {
                    return Err(changed_since());
                }
                let prev = (o.replace.get(line).cloned(), o.was.get(line).cloned());
                let profile_text = crate::profile_edit::text_of(&p, line).map_err(|e| ApiError(StatusCode::CONFLICT, e.to_string()))?;
                o.remember(line, &profile_text);
                o.set_text(line, after).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))?;
                Ok(MissionApplied::Line { replace: prev.0, was: prev.1, stored: o.replace.get(line).cloned().unwrap_or_default() })
            })
            .map_err(api_err)?;
            audit(st, format!("Assistant: edited a line on {job} (this resume)"), &app.id);
            Ok((Some(rec), rebuild(st, &app.id)))
        }
        MissionChange::EditLine { line, before, after, scope: Scope::Everywhere, .. } => {
            let (backup, raw) = crate::editor_api::set_line_everywhere(st, &app, line, after, before).map_err(|e| if e.0 == StatusCode::CONFLICT { api_err(changed_since()) } else { api_err(e) })?;
            let backup = backup.ok_or_else(|| internal("the profile backup is missing"))?;
            // Hashed as written, under the lock (review round 1): a later write never passes for it.
            let written = file_hash(&raw);
            audit(st, format!("Assistant: edited a line on {job} (everywhere)"), &app.id);
            Ok((Some(MissionApplied::Profile { backup, written }), rebuild(st, &app.id)))
        }
        MissionChange::Hide { line, text, hide, .. } => {
            let path = profile_path(st)?;
            crate::editor_api::with_overrides(st, app.key(), |o| {
                // Under the profile-write lock: a profile edit can't move the bullet in between.
                if !same_bullet(&path, line, text) || o.hide.contains(line) == *hide {
                    return Err(changed_since());
                }
                o.hide(line, *hide).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))
            })
            .map_err(api_err)?;
            audit(st, format!("Assistant: {} a line on {job}", if *hide { "hid" } else { "showed" }), &app.id);
            Ok((Some(MissionApplied::Hide), rebuild(st, &app.id)))
        }
        MissionChange::SetHeadline { before, after, .. } => {
            if app.report.headline.trim() != before.trim() {
                return Err(stale("This resume's headline changed since. Ask again."));
            }
            let run = crate::editor_api::rebuild_with_headline(st, &app.id, after).map_err(|e| if e.0 == StatusCode::CONFLICT || e.0 == StatusCode::TOO_MANY_REQUESTS { busy() } else { api_err(e) })?;
            audit(st, format!("Assistant: changed the headline of {job}"), &app.id);
            Ok((Some(MissionApplied::Headline), Some(run)))
        }
        MissionChange::Rebuild { .. } => {
            let run = crate::editor_api::rebuild_soon(st, &app.id).map_err(api_err)?;
            audit(st, format!("Assistant: queued a rebuild of {job}"), &app.id);
            Ok((None, run))
        }
        MissionChange::SetOptions { before, after, .. } => {
            if &crate::build_options_api::resume_options(st, &app) != before {
                return Err(stale("This resume's build options changed since. Ask again."));
            }
            crate::build_options_api::save_resume_options(st, &app.id, after).map_err(internal)?;
            audit(st, format!("Assistant: changed the build options of {job}"), &app.id);
            Ok((Some(MissionApplied::Options), rebuild(st, &app.id)))
        }
        MissionChange::SetNotes { before, after, .. } => {
            {
                let mut t = st.tracker();
                if t.get(&app.id).map(|a| a.notes.trim().to_string()).as_deref() != Some(before.trim()) {
                    return Err(stale("These notes changed since. Ask again."));
                }
                t.set_notes(&app.id, after).map_err(internal)?;
            }
            audit(st, format!("Assistant: updated the notes of {job}"), &app.id);
            Ok((Some(MissionApplied::Notes), None))
        }
        MissionChange::Rename { job: was, after, .. } => {
            {
                let mut t = st.tracker();
                if t.get(&app.id).map(|a| a.job.trim().to_string()).as_deref() != Some(was.trim()) {
                    return Err(stale("This mission was renamed since. Ask again."));
                }
                if t.name_taken(&app.id, after) {
                    return Err(stale("Another mission has that name now. Ask again."));
                }
                t.rename(&app.id, after).map_err(internal)?;
            }
            audit(st, format!("Assistant: renamed {job}"), &app.id);
            Ok((Some(MissionApplied::Rename), None))
        }
    }
}

/// Undo one applied change: the run it started.
pub(super) fn undo(st: &AppState, ch: &MissionChange, done: &MissionApplied) -> AsResult<Option<String>> {
    let app = st.application(ch.app()).ok_or_else(|| stale("That resume is gone."))?;
    let job = one_line(&app.job, 80);
    let moved = || ApiError(StatusCode::CONFLICT, "This changed again since. Edit it in Resumes instead.".into());
    match (ch, done) {
        (MissionChange::EditLine { line, .. }, MissionApplied::Line { replace, was, stored }) => {
            crate::editor_api::with_overrides(st, app.key(), |o| {
                if o.replace.get(line) != Some(stored) {
                    return Err(moved());
                }
                match replace {
                    Some(r) => o.replace.insert(line.clone(), r.clone()),
                    None => o.replace.remove(line),
                };
                match was {
                    Some(w) => o.was.insert(line.clone(), w.clone()),
                    None => o.was.remove(line),
                };
                Ok(())
            })
            .map_err(api_err)?;
            audit(st, format!("Assistant: undo of a line edit on {job}"), &app.id);
            Ok(rebuild(st, &app.id))
        }
        (MissionChange::EditLine { .. }, MissionApplied::Profile { backup, written }) => {
            if profile_hash(st)? != *written {
                return Err(stale("Your profile changed since. Use Undo last change in Settings → Profile, or edit it by hand."));
            }
            crate::editor_api::undo_backup(st, backup).map_err(|e| if e.0 == StatusCode::CONFLICT { stale("Your profile changed since. Use Undo last change in Settings → Profile.") } else { internal(e.1) })?;
            audit(st, format!("Assistant: undo of a line edit on {job} (everywhere)"), &app.id);
            Ok(rebuild(st, &app.id))
        }
        (MissionChange::Hide { line, hide, text, .. }, MissionApplied::Hide) => {
            let path = profile_path(st)?;
            crate::editor_api::with_overrides(st, app.key(), |o| {
                // The same bullet still sits at this id (review round 1): never undo onto another.
                if !same_bullet(&path, line, text) || o.hide.contains(line) != *hide {
                    return Err(moved());
                }
                o.hide(line, !*hide).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e.to_string()))
            })
            .map_err(api_err)?;
            audit(st, format!("Assistant: undo of {} a line on {job}", if *hide { "hiding" } else { "showing" }), &app.id);
            Ok(rebuild(st, &app.id))
        }
        (MissionChange::SetHeadline { before, after, .. }, MissionApplied::Headline) => {
            // Built with the new headline, or still building with it: build again with the old one.
            let now = app.report.headline.trim().to_string();
            if now != after.trim() && now != before.trim() {
                return Err(stale("This resume's headline changed again since. Pick it in Resumes instead."));
            }
            let run = crate::editor_api::rebuild_with_headline(st, &app.id, before).map_err(|e| if e.0 == StatusCode::CONFLICT || e.0 == StatusCode::TOO_MANY_REQUESTS { busy() } else { api_err(e) })?;
            audit(st, format!("Assistant: undo of a headline change on {job}"), &app.id);
            Ok(Some(run))
        }
        (MissionChange::SetNotes { before, after, .. }, MissionApplied::Notes) => {
            {
                let mut t = st.tracker();
                if t.get(&app.id).map(|a| a.notes.trim().to_string()).as_deref() != Some(after.trim()) {
                    return Err(stale("These notes changed again since. Edit them in Resumes instead."));
                }
                t.set_notes(&app.id, before).map_err(internal)?;
            }
            audit(st, format!("Assistant: undo of a notes change on {job}"), &app.id);
            Ok(None)
        }
        (MissionChange::Rename { job: was, after, .. }, MissionApplied::Rename) => {
            {
                let mut t = st.tracker();
                if t.get(&app.id).map(|a| a.job.trim().to_string()).as_deref() != Some(after.trim()) {
                    return Err(stale("This mission was renamed again since. Rename it in Resumes instead."));
                }
                if t.name_taken(&app.id, was) {
                    return Err(stale("Another mission has the old name now. Rename it in Resumes instead."));
                }
                t.rename(&app.id, was).map_err(internal)?;
            }
            audit(st, format!("Assistant: undo of a rename of {job}"), &app.id);
            Ok(None)
        }
        (MissionChange::SetOptions { before, after, .. }, MissionApplied::Options) => {
            if &crate::build_options_api::resume_options(st, &app) != after {
                return Err(stale("This resume's build options changed again since. Change them in Resumes → Build options."));
            }
            crate::build_options_api::save_resume_options(st, &app.id, before).map_err(internal)?;
            audit(st, format!("Assistant: undo of a build options change on {job}"), &app.id);
            Ok(rebuild(st, &app.id))
        }
        _ => Err(err(StatusCode::CONFLICT, "nothing_to_undo", "That suggestion can't be undone.")),
    }
}
