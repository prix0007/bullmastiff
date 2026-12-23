//! The assistant's Jobs and preferences actions (add-assistant tasks 6.3), kept apart from the
//! shared registry in `assistant_api`, which only routes to [`prepare`], [`apply`] and [`undo`].
//!
//! - `preferences.set`: some job search preferences, merged over the saved ones and validated by
//!   [`Preferences::validate`] (the Settings rules). The card is a diff of the changed fields; when
//!   it sets or clears locations or work regions it says how that relates to the profile fallback
//!   (fix-d: saved preferences always win over the profile's places).
//!
//! - `jobs.dismiss` / `jobs.save`: one stored listing each, through the same feedback events and
//!   saved list as the Jobs stage's Dismiss and Save (a Save and a Dismiss replace each other).
//!   Never bulk: an action names one id, and these cards are accepted one at a time ([`ALONE`]).
//!
//! - `search.save`: a saved search (Settings → Saved searches) from the query named, or from the
//!   current search on the Jobs stage when none is named, under the saved-search rules.
//!
//! - `watchlist.add` / `watchlist.remove`: one company board (`greenhouse:<board>`, a board link,
//!   ...) per action. The watchlist text is kept as the user wrote it: an add appends one line, a
//!   remove takes out that company's lines only.
//!
//! - The `jobs.explain` read tool and the Jobs stage's context ([`explain`], [`jobs_context`]):
//!   why a listing is shown or hidden (the preference filters and eligibility, with where the user
//!   can work and where that came from), Save/Dismiss, and the stored match score's breakdown.
//!
//! Every apply checks that what it changes is still as `prepare` saw it (409 `stale` otherwise),
//! and every undo checks that what the apply wrote is still there. Audit entries name the action
//! and the fields, never values (D10).

use crate::ai::assistant::{Card, GuardItem};
use crate::learning::feedback::{self, FeedbackKind};
use crate::matching::preferences::Preferences;
use crate::server::AppState;
use crate::store::audit::AuditKind;
use serde_json::Value;

/// The actions handled here.
pub const NAMES: &[&str] = &["resume_defaults.set", "preferences.set", "jobs.dismiss", "jobs.save", "search.save", "watchlist.add", "watchlist.remove"];

/// Accepted only on their own and never by Accept all: one listing (or company) at a time.
pub const ALONE: &[&str] = &["jobs.dismiss", "jobs.save", "watchlist.add", "watchlist.remove"];

/// Whether `name` must be accepted on its own.
pub fn alone(name: &str) -> bool {
    ALONE.contains(&name)
}

/// Why these actions can't be accepted together, if they can't: a listing or company card goes on
/// its own, and two preference cards (made on the same preferences) never go together.
pub fn accept_problem(names: &[&str]) -> Option<&'static str> {
    if names.len() > 1 && names.iter().any(|n| alone(n)) {
        return Some("Accept one listing or company at a time.");
    }
    if names.iter().filter(|n| **n == "preferences.set").count() > 1 {
        return Some("Accept one preferences change at a time.");
    }
    if names.iter().filter(|n| **n == "resume_defaults.set").count() > 1 {
        return Some("Accept one Resume defaults change at a time.");
    }
    None
}

/// Whether `name` is one of these actions.
pub fn handles(name: &str) -> bool {
    NAMES.contains(&name)
}

/// What an accept will do (kept in the session; never sent by the client).
#[derive(Clone, Debug)]
pub enum Change {
    Prefs {
        /// The saved preferences as JSON when the card was made (None: nothing saved).
        before: Option<Value>,
        after: Box<Preferences>,
        fields: Vec<&'static str>,
    },
    Feedback {
        job_id: String,
        kind: FeedbackKind,
        was: JobState,
    },
    SavedSearch(crate::store::scheduler::NewSavedSearch),
    /// The watchlist text when the card was made, and the text the accept writes.
    Watch { add: bool, before: String, after: String },
    /// `resume_defaults.set` (add-resume-build-options): the saved defaults when the card was made
    /// (as stored) and the defaults the accept writes.
    ResumeDefaults { before: Option<Value>, after: crate::build_options::BuildOptions, fields: Vec<&'static str> },
}

/// A listing's Save and Dismiss state, checked again at accept and undo.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct JobState {
    pub saved: bool,
    pub dismissed: bool,
}

/// What an undo needs.
#[derive(Clone, Debug)]
pub enum Done {
    Prefs { before: Option<Value>, written: Value },
    /// `replaced`: the user's own opposite event the accept deleted, and `saved_row` the saved-list
    /// entry a dismiss took off: undo puts back exactly those (same time, same features).
    Feedback { job_id: String, kind: FeedbackKind, event: i64, replaced: Option<crate::store::jobs::FeedbackEvent>, saved_row: Option<Box<crate::jobsearch::Listing>> },
    SavedSearch { id: i64, created: crate::store::scheduler::NewSavedSearch },
    Watch { add: bool, before: String, written: String },
    ResumeDefaults { before: Option<Value>, written: Option<Value> },
}

/// Why an apply or undo failed.
#[derive(Debug)]
pub enum Fail {
    /// The data changed since: nothing was written.
    Stale(String),
    /// Refused for a reason the user can fix (e.g. the saved list is full).
    Refused(String),
    Internal(String),
}

fn internal(e: impl std::fmt::Display) -> Fail {
    Fail::Internal(format!("{e:#}"))
}

// ------------------------------------------------------------------ preferences.set

/// Every field `preferences.set` may change, with its Settings label. `rerank` is left out: the
/// Claude ranking spends the user's Claude usage, so only they turn it on (Settings → Preferences).
const PREF_FIELDS: &[(&str, &str)] = &[
    ("locations", "Locations"),
    ("work_regions", "Where you can work"),
    ("remote_ok", "Remote roles"),
    ("remote_only", "Remote only"),
    ("work_modes", "Work mode"),
    ("employment_types", "Employment type"),
    ("seniority_min", "Seniority from"),
    ("seniority_max", "Seniority to"),
    ("salary_floor", "Salary floor"),
    ("salary_required", "Only listings that state a salary"),
    ("exclude_title_words", "Exclude titles with"),
    ("exclude_companies", "Exclude companies"),
    ("must_have_keywords", "Must mention"),
    ("exclude_keywords", "Hide listings that mention"),
    ("posted_within", "Date posted"),
    ("visa_sponsorship", "I need visa sponsorship"),
    ("hide_ineligible", "Hide jobs I can't apply to"),
    ("sources", "Sources"),
    ("weights", "Ranking weights"),
];

/// The free-text list fields: their entries must come from the claimed source (D8).
const TEXT_LISTS: &[&str] = &["locations", "exclude_title_words", "exclude_companies", "must_have_keywords", "exclude_keywords"];

fn label_of(field: &str) -> &'static str {
    PREF_FIELDS.iter().find(|(f, _)| *f == field).map(|(_, l)| *l).unwrap_or("Preferences")
}

/// A field's value as the card shows it.
fn show(field: &str, v: &Value) -> String {
    let g = crate::matching::eligibility::gazetteer();
    // The words Settings → Preferences uses for these values.
    let word = |x: &str| -> String {
        match (field, x) {
            ("posted_within", "any") => "Any time",
            ("posted_within", "24h") => "Past 24 hours",
            ("posted_within", "3d") => "Past 3 days",
            ("posted_within", "7d") => "Past week",
            ("posted_within", "30d") => "Past month",
            ("work_modes", "remote") => "Remote",
            ("work_modes", "hybrid") => "Hybrid",
            ("work_modes", "onsite") => "On-site",
            ("employment_types", "full_time") => "Full-time",
            ("employment_types", "contract") => "Contract",
            ("employment_types", "part_time") => "Part-time",
            ("employment_types", "internship") => "Internship",
            _ => return x.to_string(),
        }
        .to_string()
    };
    match v {
        Value::Null if field.starts_with("seniority") => "any".into(),
        Value::Null => "none".into(),
        Value::Bool(b) => if *b { "yes" } else { "no" }.into(),
        Value::Array(a) if a.is_empty() => if field == "sources" || field == "work_modes" || field == "employment_types" { "any" } else { "none" }.into(),
        Value::Array(a) => a
            .iter()
            .map(|x| {
                let s = x.as_str().map(str::to_string).unwrap_or_else(|| x.to_string());
                match (field, g.label(&s)) {
                    ("work_regions", Some(l)) => format!("{l} ({s})"),
                    _ => word(&s),
                }
            })
            .collect::<Vec<_>>()
            .join(", "),
        Value::Object(o) if field == "salary_floor" => format!("{} {}", o.get("amount").map(|a| a.to_string()).unwrap_or_default(), o.get("currency").and_then(Value::as_str).unwrap_or("")),
        Value::Object(o) => o.iter().map(|(k, x)| format!("{} {x}", k.replace('_', " "))).collect::<Vec<_>>().join(", "),
        Value::String(s) => word(s),
        other => other.to_string(),
    }
}

/// The saved preferences as stored (None: nothing saved; a partial object keeps the defaults for
/// the rest, harden-assistant H7).
fn saved_json(st: &AppState) -> Result<Option<Value>, String> {
    st.store().with(|s| s.preferences().get_raw()).map_err(|e| format!("{e:#}"))
}

/// What a preferences change saves: the saved fields with only the changed ones replaced (never the
/// whole default set, so the rerank default and every untouched field keep applying).
fn prefs_to_save(before: Option<&Value>, after: &Preferences, fields: &[&'static str]) -> Value {
    let mut out = match before {
        // A saved value that no longer reads as preferences (an old field): rewrite it whole.
        Some(v @ Value::Object(m)) if serde_json::from_value::<Preferences>(v.clone()).is_ok() => m.clone(),
        Some(Value::Object(_)) => return serde_json::to_value(after).unwrap_or(Value::Null),
        // A saved value that isn't an object: rewrite it whole.
        Some(_) => return serde_json::to_value(after).unwrap_or(Value::Null),
        None => serde_json::Map::new(),
    };
    let new = serde_json::to_value(after).unwrap_or(Value::Null);
    for f in fields {
        out.insert((*f).to_string(), new[*f].clone());
    }
    Value::Object(out)
}

fn prepare_prefs(st: &AppState, args: &Value) -> Result<(Card, Vec<GuardItem>, Change), String> {
    let obj = args.as_object().ok_or("give the preferences to change as an object")?;
    if obj.is_empty() {
        return Err("nothing changes: name at least one preference".into());
    }
    for k in obj.keys() {
        if k == "rerank" {
            return Err("the Claude ranking (rerank) is switched on and off by you in Settings → Preferences".into());
        }
        if !PREF_FIELDS.iter().any(|(f, _)| f == k) {
            return Err(format!("{}: not a job preference", k.chars().take(40).collect::<String>()));
        }
    }
    let (current, _) = crate::preferences_api::current(st).map_err(|e| format!("{e:#}"))?;
    let before_saved = saved_json(st)?;
    let mut merged = match serde_json::to_value(&current) {
        Ok(Value::Object(m)) => m,
        _ => return Err("the preferences couldn't be read".into()),
    };
    for (k, v) in obj {
        merged.insert(k.clone(), v.clone());
    }
    let mut next: Preferences = serde_json::from_value(Value::Object(merged)).map_err(|e| format!("those preferences don't fit ({})", e.to_string().split(" at line ").next().unwrap_or_default().chars().take(160).collect::<String>()))?;
    next.profile_places = current.profile_places.clone();
    let next = next.validate().map_err(|e| e.to_string())?;
    let old = serde_json::to_value(&current).unwrap_or(Value::Null);
    let new = serde_json::to_value(&next).unwrap_or(Value::Null);
    let fields: Vec<&'static str> = PREF_FIELDS.iter().map(|(f, _)| *f).filter(|f| obj.contains_key(*f) && old[*f] != new[*f]).collect();
    if fields.is_empty() {
        return Err("nothing changes: your preferences already say that".into());
    }
    let lines = |v: &Value| fields.iter().map(|f| format!("{}: {}", label_of(f), show(f, &v[*f]))).collect::<Vec<_>>().join("\n");
    let labels: Vec<&str> = fields.iter().map(|f| label_of(f)).collect();
    let title = if labels.len() > 3 { format!("Change job preferences: {} and {} more", labels[..2].join(", "), labels.len() - 2) } else { format!("Change job preferences: {}", labels.join(", ")) };
    let mut summary = String::from("Applies to your results now, and to later and saved searches.");
    if fields.iter().any(|f| *f == "locations" || *f == "work_regions") {
        let (place, whose) = match (&current.profile_places.location, &current.profile_places.recent_role) {
            (Some(p), _) => (Some(p.clone()), "your profile"),
            (None, Some(p)) => (Some(p.clone()), "your most recent role"),
            _ => (None, ""),
        };
        let saved_places = !next.locations.is_empty() || !next.work_regions.is_empty();
        summary += &match (saved_places, place) {
            (true, Some(p)) => format!(" Saved locations and regions replace the place from {whose} ({p})."),
            (true, None) => String::new(),
            (false, Some(p)) => format!(" With no saved locations or regions, where you can work comes from {whose} ({p})."),
            (false, None) => String::new(),
        };
        let u = crate::matching::eligibility::UserRegions::resolve(&next);
        let g = crate::matching::eligibility::gazetteer();
        if u.codes.is_empty() {
            summary += " No place is known, so no job is hidden for where it can be done.";
        } else {
            let codes = u.codes.iter().map(|c| g.label(c).map(|l| format!("{l} ({c})")).unwrap_or_else(|| c.clone())).collect::<Vec<_>>().join(", ");
            summary += &format!(" Where you can work becomes {codes}");
            summary += if next.hide_ineligible { "; listings you can't apply to from there are hidden." } else { "." };
        }
    }
    let mut items: Vec<GuardItem> = vec![];
    for f in TEXT_LISTS.iter().filter(|f| fields.contains(f)) {
        let was: Vec<&str> = old[*f].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        for x in new[*f].as_array().into_iter().flatten().filter_map(Value::as_str).filter(|x| !was.iter().any(|w| w.eq_ignore_ascii_case(x))) {
            items.push(GuardItem::field(f, x));
        }
    }
    if fields.contains(&"work_regions") {
        let g = crate::matching::eligibility::gazetteer();
        for code in next.work_regions.iter().filter(|c| !current.work_regions.contains(c)) {
            items.push(GuardItem::field("work_regions", g.label(code).unwrap_or(code)));
        }
    }
    // The salary floor is checked by [`guard`] (harden-assistant H6): the amount may be written
    // "150k", "₹15 LPA", "1.5 crore"…, which the generic number check can't read.
    let card = Card { title, summary, before: Some(lines(&old)), after: Some(lines(&new)), destructive: false };
    Ok((card, items, Change::Prefs { before: before_saved, after: Box::new(next), fields }))
}

/// This module's own guard (harden-assistant H6), after the generic one: a new salary floor must be
/// an amount the source states ("150k", "$150K", "€150,000", "₹15 LPA", "15 lakh", "1.5 crore"),
/// in the floor's currency or none. Only the user's messages or a page read can state one.
pub fn guard(c: &Change, source: &crate::ai::assistant::Source, sources: &crate::ai::assistant::Sources) -> Option<String> {
    use crate::ai::assistant::SourceKind;
    let Change::Prefs { after, fields, .. } = c else { return None };
    if !fields.contains(&"salary_floor") {
        return None;
    }
    let floor = after.salary_floor.as_ref()?;
    let text = match source.kind {
        SourceKind::Message => sources.messages.clone(),
        SourceKind::Web => sources.pages.iter().filter(|(u, _)| source.url.as_deref().is_some_and(|x| x.trim_end_matches('/').eq_ignore_ascii_case(u.trim_end_matches('/')))).map(|(_, t)| t.as_str()).collect::<Vec<_>>().join("\n"),
        SourceKind::Profile => String::new(),
    };
    (!crate::ai::assistant::money::floor_stated(&text, floor.amount, &floor.currency)).then(|| {
        format!("the salary floor ({} {}) isn't an amount you stated; say it in your message (150k, $150K, ₹15 LPA, 1.5 crore…)", floor.amount, floor.currency)
    })
}

// ------------------------------------------------------------------ jobs.dismiss / jobs.save

fn job_state(s: &crate::store::Store, id: &str) -> anyhow::Result<JobState> {
    let jobs = s.jobs();
    Ok(JobState {
        saved: s.shortlist().contains(id)? || jobs.find_feedback(Some(id), None, FeedbackKind::Save)?.is_some(),
        dismissed: jobs.find_feedback(Some(id), None, FeedbackKind::Dismiss)?.is_some(),
    })
}

/// One listing's id: a single string, never a list (never bulk).
fn one_id(args: &Value) -> Result<String, String> {
    if args.get("ids").is_some() {
        return Err("one listing at a time: give one id".into());
    }
    let id = args["id"].as_str().ok_or("one listing at a time: give one listing's id")?.trim();
    if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
        return Err("invalid listing id".into());
    }
    Ok(id.to_string())
}

fn prepare_feedback(st: &AppState, kind: FeedbackKind, args: &Value) -> Result<(Card, Vec<GuardItem>, Change), String> {
    let id = one_id(args)?;
    let (job, was) = st
        .store()
        .with(|s| Ok((s.jobs().get(&id)?, job_state(s, &id)?)))
        .map_err(|e: anyhow::Error| format!("{e:#}"))?;
    let job = job.ok_or("there's no such listing (search again and use one from the results)")?;
    let what = format!("{} at {}", job.title.trim(), job.company.trim());
    let (title, summary) = match kind {
        FeedbackKind::Dismiss => {
            if was.dismissed {
                return Err(format!("{what} is already dismissed"));
            }
            let mut sum = "Hides it from your results and teaches the ranking. Undo on this card brings it back.".to_string();
            if was.saved {
                sum += " Saved: it leaves your saved list too.";
            }
            (format!("Dismiss: {what}"), sum)
        }
        _ => {
            if was.saved {
                return Err(format!("{what} is already saved"));
            }
            let mut sum = "Puts it on your saved list and teaches the ranking.".to_string();
            if was.dismissed {
                sum += " It was dismissed: it comes back to your results.";
            }
            (format!("Save: {what}"), sum)
        }
    };
    let card = Card { title, summary, before: None, after: None, destructive: false };
    Ok((card, vec![], Change::Feedback { job_id: id, kind, was }))
}

fn kind_word(kind: FeedbackKind) -> &'static str {
    if kind == FeedbackKind::Dismiss {
        "dismissed"
    } else {
        "saved"
    }
}

/// Why a save can't happen (rolls the transaction back).
#[derive(Debug)]
struct Full;
impl std::fmt::Display for Full {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "your saved list is full ({}); remove some first", crate::feedback_api::MAX_SAVED)
    }
}
impl std::error::Error for Full {}

fn apply_feedback(st: &AppState, job_id: &str, kind: FeedbackKind, was: JobState) -> Result<Done, Fail> {
    let res = st.store().with(|s| {
        s.transaction(|s| {
            if job_state(s, job_id)? != was {
                return Ok(None);
            }
            let Some(job) = s.jobs().get(job_id)? else { return Ok(None) };
            let other = if kind == FeedbackKind::Dismiss { FeedbackKind::Save } else { FeedbackKind::Dismiss };
            let replaced = s.jobs().find_feedback(Some(job_id), None, other)?;
            let saved_row = if kind == FeedbackKind::Dismiss { s.shortlist().list()?.into_iter().find(|l| l.id == job_id).map(Box::new) } else { None };
            let r = feedback::record(s, Some(job_id), None, kind, crate::tracker::now_ms())?;
            if kind == FeedbackKind::Dismiss {
                s.shortlist().remove(job_id)?;
            } else if !s.shortlist().contains(job_id)? {
                if s.shortlist().count()? >= crate::feedback_api::MAX_SAVED {
                    anyhow::bail!(Full);
                }
                s.shortlist().add(&crate::feedback_api::saved_listing(&job, s.jobs().latest_match(job_id)?.as_ref()))?;
            }
            Ok(Some((r.id, replaced, saved_row)))
        })
    });
    let (event, replaced, saved_row) = match res {
        Ok(Some(e)) => e,
        Ok(None) => return Err(Fail::Stale("That listing changed since (saved, dismissed or gone). Ask again.".into())),
        Err(e) if e.is::<Full>() => return Err(Fail::Refused(e.to_string())),
        Err(e) => return Err(internal(e)),
    };
    audit(st, &format!("Assistant: {} a listing", kind_word(kind)), Some(job_id));
    Ok(Done::Feedback { job_id: job_id.to_string(), kind, event, replaced, saved_row })
}

fn undo_feedback(st: &AppState, job_id: &str, kind: FeedbackKind, event: i64, replaced: Option<&crate::store::jobs::FeedbackEvent>, saved_row: Option<&crate::jobsearch::Listing>) -> Result<(), Fail> {
    let ok = st
        .store()
        .with(|s| {
            s.transaction(|s| {
                let ours = s.jobs().feedback_by_id(event)?.is_some_and(|e| e.kind == kind && e.job_id.as_deref() == Some(job_id));
                let now = job_state(s, job_id)?;
                let expected = if kind == FeedbackKind::Dismiss { JobState { saved: false, dismissed: true } } else { JobState { saved: true, dismissed: false } };
                if !ours || now != expected {
                    return Ok(false);
                }
                feedback::undo(s, event)?;
                if kind == FeedbackKind::Save {
                    s.shortlist().remove(job_id)?;
                }
                // Put back exactly what the accept replaced: the user's own event (its time and
                // features) and the saved-list entry; never an event the user didn't make.
                if let Some(e) = replaced {
                    s.jobs().record_feedback(&crate::store::jobs::NewFeedback { job_id: e.job_id.clone(), app_id: e.app_id.clone(), kind: e.kind, features: e.features.clone(), at_ms: e.at_ms })?;
                }
                if let Some(l) = saved_row {
                    s.shortlist().add(l)?;
                }
                Ok(true)
            })
        })
        .map_err(internal)?;
    if !ok {
        return Err(Fail::Stale("That listing changed since. Use Save or Dismiss in Jobs.".into()));
    }
    audit(st, &format!("Assistant: undo of a listing {}", if kind == FeedbackKind::Dismiss { "dismiss" } else { "save" }), Some(job_id));
    Ok(())
}

// ------------------------------------------------------------------ search.save

fn search_label(q: &crate::store::scheduler::SavedQuery) -> String {
    let mut s = q.q.clone();
    if let Some(l) = q.location.as_deref().filter(|l| !l.is_empty()) {
        s += &format!(" in {l}");
    }
    if q.remote_only {
        s += ", remote only";
    }
    s
}

fn prepare_search(st: &AppState, args: &Value) -> Result<(Card, Vec<GuardItem>, Change), String> {
    use crate::scheduler::saved::{self, MAX_SAVED};
    st.scheduler().ok_or("saved searches are not enabled")?;
    let mut obj = args.as_object().cloned().ok_or("give the search as an object")?;
    let current = !obj.contains_key("q");
    if current {
        let q = st.jobsearch().and_then(|j| j.last_query()).ok_or("there's no current search to save: search first in Jobs, or name the query")?;
        obj.insert("q".into(), Value::String(q.q.clone()));
        if !obj.contains_key("location") {
            obj.insert("location".into(), q.location.clone().map(Value::String).unwrap_or(Value::Null));
        }
        if !obj.contains_key("remote_only") {
            obj.insert("remote_only".into(), Value::Bool(q.remote_only));
        }
    }
    let body = serde_json::to_vec(&Value::Object(obj)).map_err(|e| e.to_string())?;
    let new = saved::parse(&body, true).map_err(|e| e.message)?.into_new();
    let key = new.query.key();
    let (dup, n) = st.store().with(|s| Ok((s.scheduler().find_by_key(&key)?.is_some(), s.scheduler().count()?))).map_err(|e: anyhow::Error| format!("{e:#}"))?;
    if dup {
        return Err(format!("“{}” is already saved", search_label(&new.query)));
    }
    if n >= MAX_SAVED {
        return Err(format!("you keep at most {MAX_SAVED} saved searches; delete one first (Settings → Saved searches)"));
    }
    let after = format!(
        "Search: {}\nLocation: {}\nRemote only: {}\nRuns every {} hours\nNotifies at a match score of {} or more",
        new.query.q,
        new.query.location.as_deref().unwrap_or("any"),
        if new.query.remote_only { "yes" } else { "no" },
        new.interval_hours,
        new.min_score
    );
    let mut summary = String::from("Runs on its own and tells you in the app when new listings match. It never applies anywhere.");
    if current {
        summary = format!("From your current search. {summary}");
    }
    // What the model wrote is guarded; the current search's own query is the user's.
    let mut items = vec![];
    if !current {
        items.push(GuardItem::field("q", &new.query.q));
    }
    if let (Some(l), Some(Value::String(_))) = (&new.query.location, args.get("location")) {
        items.push(GuardItem::field("location", l));
    }
    let card = Card { title: format!("Save search: {}", search_label(&new.query)), summary, before: None, after: Some(after), destructive: false };
    Ok((card, items, Change::SavedSearch(new)))
}

fn apply_search(st: &AppState, new: &crate::store::scheduler::NewSavedSearch) -> Result<Done, Fail> {
    let sch = st.scheduler().ok_or_else(|| Fail::Refused("saved searches are not enabled".into()))?;
    let key = new.query.key();
    let now = sch.clock().now_ms();
    let res = st
        .store()
        .with(|s| {
            s.transaction(|s| {
                let repo = s.scheduler();
                if repo.find_by_key(&key)?.is_some() {
                    return Ok(Err(Fail::Stale("That search was saved since. Nothing was added.".into())));
                }
                if repo.count()? >= crate::scheduler::saved::MAX_SAVED {
                    return Ok(Err(Fail::Refused(format!("you keep at most {} saved searches; delete one first", crate::scheduler::saved::MAX_SAVED))));
                }
                Ok(Ok(repo.create(new, now)?))
            })
        })
        .map_err(internal)?;
    let id = res?;
    audit(st, "Assistant: saved a search", Some(&id.to_string()));
    Ok(Done::SavedSearch { id, created: new.clone() })
}

fn undo_search(st: &AppState, id: i64, created: &crate::store::scheduler::NewSavedSearch) -> Result<(), Fail> {
    let sch = st.scheduler().ok_or_else(|| Fail::Refused("saved searches are not enabled".into()))?;
    // Only the search exactly as the accept made it: a later edit (interval, score, paused) is the
    // user's, and Undo never deletes it. Checked and deleted in one transaction.
    let gone = st
        .store()
        .with(|s| {
            s.transaction(|s| {
                let same = s.scheduler().get(id)?.is_some_and(|x| {
                    x.query.key() == created.query.key() && x.query == created.query && x.interval_hours == created.interval_hours && x.min_score == created.min_score && x.enabled == created.enabled
                });
                Ok(same && s.scheduler().delete(id)?)
            })
        })
        .map_err(internal)?;
    if !gone {
        return Err(Fail::Stale("That saved search changed since. Manage it in Settings → Saved searches.".into()));
    }
    sch.cancel(id);
    audit(st, "Assistant: undo of a saved search", Some(&id.to_string()));
    Ok(())
}

// ------------------------------------------------------------------ watchlist.add / watchlist.remove

/// The one board an action names, or why it doesn't name exactly one.
fn one_board(args: &Value) -> Result<crate::jobsearch::Board, String> {
    if args.get("companies").is_some() {
        return Err("one company at a time: give one company".into());
    }
    let c = args["company"].as_str().ok_or("one company at a time: give one company board")?.trim();
    // Several boards ("lever:a lever:b", two links, a list) are refused as such; anything else that
    // doesn't parse gets the format.
    let boards = c.split(|ch: char| ch.is_whitespace() || ",;".contains(ch)).filter(|w| w.contains(':') || w.contains('/')).count();
    if c.contains(['\n', '\r']) || boards > 1 {
        return Err("one company at a time: give one company board".into());
    }
    let w = crate::jobsearch::parse_watchlist(c);
    match (w.boards.as_slice(), w.invalid.is_empty()) {
        ([b], true) => Ok(b.clone()),
        _ => Err(format!(
            "{:?} is not a company board: use greenhouse:<board>, lever:<board>, ashby:<board> (or -eu) or the board's link",
            c.chars().take(60).collect::<String>()
        )),
    }
}

/// Whether one watchlist line names `b`.
fn line_names(line: &str, b: &crate::jobsearch::Board) -> bool {
    crate::jobsearch::parse_watchlist(line).boards.first() == Some(b)
}

/// "demo-labs" as "Demo Labs": the guard checks a company the way it checks any name.
fn as_name(board: &str) -> String {
    board
        .split(['-', '_', '.'])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn watchlist_text(st: &AppState) -> Result<String, String> {
    st.store().with(|s| s.watchlist().get()).map_err(|e| format!("{e:#}"))
}

fn prepare_watch(st: &AppState, add: bool, args: &Value) -> Result<(Card, Vec<GuardItem>, Change), String> {
    let board = one_board(args)?;
    let label = board.label();
    let before = watchlist_text(st)?;
    let watched = before.lines().any(|l| line_names(l, &board));
    if add {
        if watched {
            return Err(format!("{label} is already on your watchlist"));
        }
        let mut after = before.clone();
        if !after.is_empty() && !after.ends_with('\n') {
            after.push('\n');
        }
        after += &format!("{label}\n");
        let had = crate::jobsearch::parse_watchlist(&before).boards.len();
        if crate::jobsearch::parse_watchlist(&after).boards.len() <= had || after.len() > crate::jobsearch_api::MAX_WATCHLIST_BYTES {
            return Err("your watchlist is full; remove a company first (Settings → Job sources)".into());
        }
        let card = Card {
            title: format!("Watch company: {label}"),
            summary: "Searches also read this company's job board.".into(),
            before: None,
            after: Some(label.clone()),
            destructive: false,
        };
        let items = vec![GuardItem::field("company", &as_name(board.name()))];
        return Ok((card, items, Change::Watch { add, before, after }));
    }
    if !watched {
        return Err(format!("{label} is not on your watchlist"));
    }
    let gone: Vec<&str> = before.lines().filter(|l| line_names(l, &board)).collect();
    let mut after: String = before.lines().filter(|l| !line_names(l, &board)).map(|l| format!("{l}\n")).collect();
    if !before.ends_with('\n') && after.ends_with('\n') {
        after.pop();
    }
    let card = Card {
        title: format!("Stop watching: {label}"),
        summary: "Searches no longer read this company's job board. Undo puts the line back.".into(),
        before: Some(gone.join("\n")),
        after: None,
        destructive: true,
    };
    Ok((card, vec![], Change::Watch { add, before, after }))
}

fn set_watchlist_if(st: &AppState, expect: &str, text: &str) -> Result<bool, Fail> {
    st.store()
        .with(|s| {
            s.transaction(|s| {
                if s.watchlist().get()? != expect {
                    return Ok(false);
                }
                s.watchlist().set(text)?;
                Ok(true)
            })
        })
        .map_err(internal)
}

// ------------------------------------------------------------------ "why am I seeing this", "why is this hidden"

/// "US, Canada (from your profile location (Springfield, Illinois))".
fn regions_line(p: &Preferences) -> String {
    use crate::matching::eligibility::{gazetteer, RegionBasis, UserRegions};
    let u = UserRegions::resolve(p);
    let g = gazetteer();
    let codes = u.codes.iter().map(|c| g.label(c).map(|l| format!("{l} ({c})")).unwrap_or_else(|| c.clone())).collect::<Vec<_>>().join(", ");
    let place = u.place.clone().unwrap_or_default();
    let basis = match u.basis {
        RegionBasis::WorkRegions => "from your saved \"Where you can work\"".to_string(),
        RegionBasis::Locations => "from your saved locations".to_string(),
        RegionBasis::ProfileLocation => format!("from your profile location ({place}); saved locations or regions would replace it"),
        RegionBasis::RecentRole => format!("from your most recent role's location ({place}); saved locations or regions would replace it"),
        RegionBasis::Unknown => return "Where you can work: not known (nothing names a place), so no job is hidden for where it can be done.".into(),
    };
    format!("Where you can work: {codes} ({basis}).")
}

/// A listing by id: from the last search's pool, else rebuilt from the store (harden-assistant H5:
/// Go to item shows a listing that isn't in the current results).
pub(crate) fn listing_for(st: &AppState, id: &str) -> Result<crate::jobsearch::Listing, String> {
    if let Some(l) = st.jobsearch().and_then(|j| j.last_pool()).and_then(|(_, pool)| pool.into_iter().find(|l| l.id == id)) {
        return Ok(l);
    }
    st.store()
        .with(|s| {
            let jobs = s.jobs();
            Ok(match jobs.get(id)? {
                Some(j) => Some(crate::feedback_api::saved_listing(&j, jobs.latest_match(id)?.as_ref())),
                None => None,
            })
        })
        .map_err(|e: anyhow::Error| format!("{e:#}"))?
        .ok_or_else(|| "there's no such listing".to_string())
}

/// Why one listing is shown or hidden, and how it ranks (the `jobs.explain` read tool).
pub fn explain(st: &AppState, id: Option<&str>) -> Result<String, String> {
    let Some(id) = id else { return Ok(jobs_context(st)) };
    let id = one_id(&serde_json::json!({ "id": id }))?;
    let l = listing_for(st, &id)?;
    let (prefs, _) = crate::preferences_api::current(st).map_err(|e| format!("{e:#}"))?;
    let (state, m) = st.store().with(|s| Ok((job_state(s, &id)?, s.jobs().latest_match(&id)?))).map_err(|e: anyhow::Error| format!("{e:#}"))?;
    let v = crate::matching::filter::check(&l, &prefs);
    let mut s = format!("Listing {}: {} at {} ({}{})\n", l.id, l.title, l.company, l.location, if l.remote { ", remote" } else { "" });
    if state.dismissed {
        s += "You dismissed it: it is out of your results (Show dismissed in Jobs lists it; Save brings it back).\n";
    }
    if state.saved {
        s += "It is on your saved list.\n";
    }
    if v.pass {
        s += "Shown: it passes your saved preferences.\n";
    } else {
        s += "Hidden by your saved preferences:\n";
        for r in &v.reasons {
            s += &format!("- {}: {}\n", r.filter.label(), r.message);
        }
    }
    for n in v.notes.iter().take(6) {
        s += &format!("Note: {n}\n");
    }
    if let Some(e) = v.eligibility {
        s += &format!("Eligibility: {}\n", match e {
            crate::matching::eligibility::Verdict::Ok => "you can work where it is open",
            crate::matching::eligibility::Verdict::Check => "unclear; check the listing",
            crate::matching::eligibility::Verdict::Excluded => "open only to places you can't work in",
        });
    }
    s += &regions_line(&prefs);
    s += "\n";
    let ex = m.as_ref().and_then(|m| serde_json::from_value::<crate::matching::explain::Explanation>(m.explanation.clone()).ok()).filter(|e| !e.features.is_empty() || e.score > 0.0);
    match (m, ex) {
        (Some(m), Some(e)) => {
            s += &format!("Match score: {:.0}/100 ({})\n", m.score, if e.ranking == crate::matching::explain::Ranking::Learned { "learned from your Save and Dismiss choices" } else { "your preference weights" });
            let top: Vec<String> = e.top.iter().map(|t| crate::matching::explain::label(t).to_string()).collect();
            if !top.is_empty() {
                s += &format!("Top reasons: {}\n", top.join(", "));
            }
            let parts: Vec<String> = e.features.iter().take(8).map(|f| format!("{} {:.2} x {:.2} = {:.1} points", f.label, f.value, f.weight, f.points)).collect();
            if !parts.is_empty() {
                s += &format!("Features: {}\n", parts.join("; "));
            }
            for (name, list) in [("Matched skills", &e.matched), ("Missing must-haves", &e.gaps), ("Other missing skills", &e.missing), ("Penalties", &e.penalties), ("Not checked", &e.notes)] {
                if !list.is_empty() {
                    s += &format!("{name}: {}\n", list.iter().take(12).cloned().collect::<Vec<_>>().join(", "));
                }
            }
        }
        _ => s += "No match score stored for it yet (a search scores the listings it shows).\n",
    }
    s += "(Checked against your saved preferences; a search's quick filters can hide more.)";
    Ok(s)
}

/// What the Jobs stage adds to the assistant's context: where the user can work and, for the
/// last search, how many listings are shown and which are hidden by the preferences and why.
pub fn jobs_context(st: &AppState) -> String {
    let Ok((prefs, saved)) = crate::preferences_api::current(st) else { return String::new() };
    let mut s = format!("{}\nPreferences: {}.\n", regions_line(&prefs), if saved { "saved" } else { "the defaults (nothing saved)" });
    if let Some((q, pool)) = st.jobsearch().and_then(|j| j.last_pool()) {
        let dismissed: Vec<String> = st.store().with(|s| s.jobs().feedback()).unwrap_or_default().into_iter().filter(|e| e.kind == FeedbackKind::Dismiss).filter_map(|e| e.job_id).collect();
        let split = crate::matching::filter::apply(pool, &prefs);
        let shown = split.kept.iter().filter(|l| !dismissed.contains(&l.id)).count();
        let gone = split.kept.len() - shown;
        s += &format!("Last search: \"{}\": {shown} shown, {} hidden by the preferences, {gone} dismissed.\n", q.q, split.filtered.len());
        for f in split.filtered.iter().take(15) {
            let why = f.reasons.iter().map(|r| r.message.clone()).collect::<Vec<_>>().join("; ");
            s += &format!("hidden {}: {} at {} ({why})\n", f.listing.id, f.listing.title, f.listing.company);
        }
    }
    s
}

// ------------------------------------------------------------------ resume_defaults.set

/// One line per changed field, for the card's before and after.
fn defaults_lines(o: &crate::build_options::BuildOptions, fields: &[&'static str]) -> String {
    let s = o.sections();
    let off: Vec<&str> = [("Summary", s.summary), ("Skills", s.skills), ("Experience", s.experience), ("Projects", s.projects), ("Education", s.education), ("Certifications", s.certifications)].iter().filter(|x| !x.1).map(|x| x.0).collect();
    fields
        .iter()
        .map(|f| match *f {
            "page limit" => format!("Page limit: {}", o.pages.map_or("your profile's (automatic)".into(), |p| p.label())),
            "headline" => format!("Headline: {}", o.headline.as_deref().unwrap_or("picked for each job")),
            "summary" => format!("Summary: {}", o.summary.as_deref().map_or("picked for each job".into(), |t| t.chars().take(80).collect::<String>())),
            "sections" => format!("Sections left out: {}", if off.is_empty() { "none".into() } else { off.join(", ") }),
            _ => format!("Contact links left out: {}", o.hidden_links.as_ref().filter(|l| !l.is_empty()).map_or("none".into(), |l| l.join(", "))),
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn prepare_defaults(st: &AppState, args: &Value) -> Result<(Card, Vec<GuardItem>, Change), String> {
    let path = st.editor().map(|e| e.profile_path().to_path_buf()).ok_or("the profile is not available")?;
    let p = crate::profile::Profile::load(&path).map_err(|e| format!("your profile can't be read ({e:#})"))?;
    let before_raw = crate::build_options_api::defaults_raw(st).map_err(|e| format!("the Resume defaults can't be read ({e:#})"))?;
    let before = crate::build_options_api::defaults(st);
    let after = crate::ai::assistant::mission::options_from_args(args, &before, &p)?;
    if after == before {
        return Err("the Resume defaults already say that".into());
    }
    let mut fields: Vec<&'static str> = vec![];
    for (name, changed) in [
        ("page limit", after.pages != before.pages),
        ("headline", after.headline != before.headline),
        ("summary", after.summary != before.summary),
        ("sections", after.sections() != before.sections()),
        ("contact links", after.hidden_links != before.hidden_links),
    ] {
        if changed {
            fields.push(name);
        }
    }
    let card = Card {
        title: "Change your resume defaults".into(),
        summary: "Settings → Resume defaults: every resume without its own options builds this way from now on. Resumes built before are marked “Profile changed” so you can rebuild them.".into(),
        before: Some(defaults_lines(&before, &fields)),
        after: Some(defaults_lines(&after, &fields)),
        destructive: false,
    };
    Ok((card, vec![], Change::ResumeDefaults { before: before_raw, after, fields }))
}

// ------------------------------------------------------------------ the registry's entry points

/// Check an action on current data and build its card (nothing is written).
pub fn prepare(st: &AppState, name: &str, args: &Value) -> Result<(Card, Vec<GuardItem>, Change), String> {
    match name {
        "resume_defaults.set" => prepare_defaults(st, args),
        "preferences.set" => prepare_prefs(st, args),
        "jobs.dismiss" => prepare_feedback(st, FeedbackKind::Dismiss, args),
        "jobs.save" => prepare_feedback(st, FeedbackKind::Save, args),
        "search.save" => prepare_search(st, args),
        "watchlist.add" => prepare_watch(st, true, args),
        "watchlist.remove" => prepare_watch(st, false, args),
        _ => Err("not something the assistant can do".into()),
    }
}

fn audit(st: &AppState, summary: &str, target: Option<&str>) {
    crate::privacy_api::audit_after(st, AuditKind::ProfileEdit, summary, target);
}

/// Apply an accepted action, if what it changes is still as it was.
pub fn apply(st: &AppState, c: &Change) -> Result<Done, Fail> {
    match c {
        Change::Prefs { before, after, fields } => {
            let written = st
                .store()
                .with(|s| {
                    s.transaction(|s| {
                        let now = s.preferences().get_raw()?;
                        if &now != before {
                            return Ok(None);
                        }
                        let written = prefs_to_save(before.as_ref(), after, fields);
                        s.preferences().set_raw(&written)?;
                        Ok(Some(written))
                    })
                })
                .map_err(internal)?
                .ok_or_else(|| Fail::Stale("Your preferences changed since. Ask again.".into()))?;
            let names: Vec<&str> = fields.iter().map(|f| label_of(f)).collect();
            audit(st, &format!("Assistant: changed job preferences ({})", names.join(", ")), None);
            Ok(Done::Prefs { before: before.clone(), written })
        }
        Change::ResumeDefaults { before, after, fields } => {
            let written = (!after.is_empty()).then(|| serde_json::to_value(after)).transpose().map_err(internal)?;
            if !crate::build_options_api::swap_defaults(st, before, written.as_ref()).map_err(internal)? {
                return Err(Fail::Stale("Your Resume defaults changed since. Ask again.".into()));
            }
            audit(st, &format!("Assistant: changed the resume defaults ({})", fields.join(", ")), None);
            Ok(Done::ResumeDefaults { before: before.clone(), written })
        }
        Change::Feedback { job_id, kind, was } => apply_feedback(st, job_id, *kind, *was),
        Change::SavedSearch(new) => apply_search(st, new),
        Change::Watch { add, before, after } => {
            if !set_watchlist_if(st, before, after)? {
                return Err(Fail::Stale("Your watchlist changed since. Ask again.".into()));
            }
            audit(st, if *add { "Assistant: added a company to the watchlist" } else { "Assistant: removed a company from the watchlist" }, None);
            Ok(Done::Watch { add: *add, before: before.clone(), written: after.clone() })
        }
    }
}

/// Undo an applied action, if what it wrote is still there.
pub fn undo(st: &AppState, d: &Done) -> Result<(), Fail> {
    match d {
        Done::Prefs { before, written } => {
            let ok = st
                .store()
                .with(|s| {
                    s.transaction(|s| {
                        let now = s.preferences().get_raw()?;
                        if now.as_ref() != Some(written) {
                            return Ok(false);
                        }
                        match before {
                            Some(b) => s.preferences().set_raw(b)?,
                            None => {
                                s.preferences().clear()?;
                            }
                        }
                        Ok(true)
                    })
                })
                .map_err(internal)?;
            if !ok {
                return Err(Fail::Stale("Your preferences changed since. Change them in Settings → Preferences.".into()));
            }
            audit(st, "Assistant: undo of a job preferences change", None);
            Ok(())
        }
        Done::ResumeDefaults { before, written } => {
            if !crate::build_options_api::swap_defaults(st, written, before.as_ref()).map_err(internal)? {
                return Err(Fail::Stale("Your Resume defaults changed since. Change them in Settings → Resume defaults.".into()));
            }
            audit(st, "Assistant: undo of a resume defaults change", None);
            Ok(())
        }
        Done::Feedback { job_id, kind, event, replaced, saved_row } => undo_feedback(st, job_id, *kind, *event, replaced.as_ref(), saved_row.as_deref()),
        Done::SavedSearch { id, created } => undo_search(st, *id, created),
        Done::Watch { add, before, written } => {
            if !set_watchlist_if(st, written, before)? {
                return Err(Fail::Stale("Your watchlist changed since. Edit it in Settings → Job sources.".into()));
            }
            audit(st, &format!("Assistant: undo of a watchlist {}", if *add { "add" } else { "remove" }), None);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_preference_but_the_rerank_can_be_set_and_has_a_label() {
        let v = serde_json::to_value(Preferences::default()).unwrap();
        let keys: Vec<&String> = v.as_object().unwrap().keys().collect();
        for k in &keys {
            assert!(k.as_str() == "rerank" || PREF_FIELDS.iter().any(|(f, _)| f == k), "{k} has no label");
        }
        for (f, _) in PREF_FIELDS {
            assert!(keys.iter().any(|k| k == f), "{f} is not a preference");
        }
        assert!(!PREF_FIELDS.iter().any(|(f, _)| *f == "rerank"));
    }

    #[test]
    fn one_board_per_watchlist_action() {
        assert_eq!(one_board(&json!({ "company": "greenhouse:demo-labs" })).unwrap().label(), "greenhouse:demo-labs");
        assert_eq!(one_board(&json!({ "company": "https://jobs.ashbyhq.com/demo-labs" })).unwrap().label(), "ashby:demo-labs");
        for bad in [json!({ "company": "lever:a lever:b" }), json!({ "company": "lever:a,lever:b" }), json!({ "company": "lever:a\nlever:b" }), json!({ "companies": ["lever:a"] }), json!({})] {
            assert!(one_board(&bad).unwrap_err().contains("one company at a time"), "{bad}");
        }
        assert!(one_board(&json!({ "company": "Demo Labs" })).unwrap_err().contains("greenhouse:<board>"));
        let b = one_board(&json!({ "company": "lever:example-co" })).unwrap();
        assert!(line_names("  lever:example-co   # note", &b));
        assert!(!line_names("# lever:example-co", &b));
        assert_eq!(as_name("demo-labs"), "Demo Labs");
    }

    #[test]
    fn labels_and_values_match_settings_preferences() {
        assert_eq!(label_of("remote_ok"), "Remote roles");
        assert_eq!(label_of("work_modes"), "Work mode");
        assert_eq!(label_of("employment_types"), "Employment type");
        assert_eq!(label_of("visa_sponsorship"), "I need visa sponsorship");
        assert_eq!(show("posted_within", &json!("7d")), "Past week");
        assert_eq!(show("posted_within", &json!("any")), "Any time");
        assert_eq!(show("seniority_min", &Value::Null), "any");
        assert_eq!(show("work_modes", &json!(["onsite", "hybrid"])), "On-site, Hybrid");
        assert_eq!(show("employment_types", &json!(["full_time"])), "Full-time");
    }

    #[test]
    fn values_read_like_the_settings() {
        assert_eq!(show("locations", &json!([])), "none");
        assert_eq!(show("work_modes", &json!([])), "any");
        assert_eq!(show("remote_only", &json!(true)), "yes");
        assert_eq!(show("salary_floor", &json!({ "amount": 90000, "currency": "EUR" })), "90000 EUR");
        assert_eq!(show("salary_floor", &Value::Null), "none");
        assert!(show("work_regions", &json!(["DE"])).contains("(DE)"));
    }
}
