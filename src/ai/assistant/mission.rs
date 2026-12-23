//! Mission actions (add-assistant tasks 6.1 and 7.1): the Resumes chat's line proposals and the
//! other per-resume changes, as assistant cards.
//!
//! - `mission.edit_line {id, line, text, scope}`: rewrite one line of a resume, on this resume only
//!   (`resume`, a per-resume override) or `everywhere` (the profile line). Guarded (D8); numbers
//!   may come only from the line itself or the user's messages ([`LINE_ONLY`]).
//! - `mission.hide_line` / `mission.show_line {id, line}`: hide an experience bullet on this resume
//!   only, or show a hidden one again.
//! - `mission.set_headline {id, headline}`: build the resume with another of the profile's own
//!   headlines (no new text, so nothing to guard).
//! - `mission.rebuild {id}`: queue a rebuild (no undo).
//! - `mission.set_notes {id, notes}`: replace the application's private notes (guarded).
//! - `mission.rename {id, job}`: the mission's display name (mission-rename); the id, files and
//!   overrides stay. Nothing is built; undo puts the old name back.
//! - `mission.set_options {id, pages?, headline?, sections?, defaults?}`: this resume's own build
//!   options (add-resume-build-options); `defaults: true` goes back to the Resume defaults. The
//!   resume rebuilds; undo puts the previous options back.
//!
//! [`prepare`] is pure: it checks the arguments against the application as it is now (its printed
//! lines, its overrides, its notes and headline) and the profile, and returns the card, the text to
//! guard and a [`MissionChange`] that carries what the target looked like (its text), so the apply
//! (in `api::assistant_api`) can refuse when it changed since.

use super::{Card, GuardItem};
use crate::build_options::{BuildOptions, Pages, Sections};
use crate::overrides::Overrides;
use crate::profile::Profile;
use crate::profile_edit::{parse_id, text_of, Target};
use crate::tracker::Application;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Longest new line (characters), as a profile bullet.
pub const LINE_CHARS: usize = 2_000;
/// Longest notes (characters).
pub const NOTES_CHARS: usize = 2_000;
/// The number pool of a line edit: it names no profile item, so a number may come only from the
/// line itself (or, with `source: message`, the user's messages), as in the Resumes chat
/// (resume-chat: numbers must belong to the same fact), never from a sibling bullet.
pub const LINE_ONLY: &str = "line-only";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    /// This resume only (a per-resume override).
    Resume,
    /// The profile line (every resume built from now on).
    Everywhere,
}

/// A checked mission action, ready to apply. `app` and `job` name the application.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum MissionChange {
    /// `before` is the line as this resume prints it now (its override, else the profile text).
    EditLine { app: String, job: String, line: String, before: String, after: String, scope: Scope },
    /// `text` is the profile bullet at `line` (a fingerprint: an edit that moved bullets is stale).
    Hide { app: String, job: String, line: String, text: String, hide: bool },
    SetHeadline { app: String, job: String, before: String, after: String },
    Rebuild { app: String, job: String },
    SetNotes { app: String, job: String, before: String, after: String },
    /// `job` is the name when the card was made, `after` the new one.
    Rename { app: String, job: String, after: String },
    /// This resume's own build options before and after (empty: it uses the defaults).
    SetOptions { app: String, job: String, before: BuildOptions, after: BuildOptions },
}

impl MissionChange {
    /// The application this change is for.
    pub fn app(&self) -> &str {
        match self {
            MissionChange::EditLine { app, .. }
            | MissionChange::Hide { app, .. }
            | MissionChange::SetHeadline { app, .. }
            | MissionChange::Rebuild { app, .. }
            | MissionChange::SetNotes { app, .. }
            | MissionChange::Rename { app, .. }
            | MissionChange::SetOptions { app, .. } => app,
        }
    }
}

/// A line as the resume prints it: the profile's `**bold**` markers removed (cards only).
fn plain(s: &str) -> String {
    s.replace("**", "")
}

/// Whether `name` is a mission action.
pub fn is_mission(name: &str) -> bool {
    name.starts_with("mission.")
}

/// Whether a mission action may claim `source`.
///
/// A line or the notes may take facts only from the line, the profile or the user's messages: a
/// page read in the turn (a job posting, or a page with injected text) would lend them its numbers
/// and skills (review round 1).
pub fn check_source(name: &str, source: &super::Source) -> Result<(), String> {
    if source.kind == super::SourceKind::Web && matches!(name, "mission.edit_line" | "mission.set_notes") {
        return Err("a resume line or the notes can't take facts from a web page; paste the text in your message instead".into());
    }
    Ok(())
}

/// Check a mission action against the application `app` (with its `overrides`) and the profile.
pub fn prepare(name: &str, args: &Value, app: &Application, overrides: &Overrides, p: &Profile) -> Result<(Card, Vec<GuardItem>, MissionChange), String> {
    let (id, job) = (app.id.clone(), app.job.clone());
    let short = |s: &str| s.chars().take(40).collect::<String>();
    let card = |title: String, summary: &str, before: Option<String>, after: Option<String>, destructive: bool| Card { title, summary: summary.into(), before, after, destructive };
    match name {
        "mission.edit_line" => {
            let line = args["line"].as_str().ok_or("give the line's id (from applications.get)")?.trim().to_string();
            let scope = match args["scope"].as_str().unwrap_or("resume") {
                "resume" => Scope::Resume,
                "everywhere" => Scope::Everywhere,
                s => return Err(format!("scope must be resume or everywhere, not {:?}", short(s))),
            };
            // Only a line this resume prints (the chat's rule): never a headline (chosen per build).
            let printed = app.report.document.iter().find(|l| l.id == line).filter(|_| !matches!(parse_id(&line), Ok(Target::Headline(_)) | Err(_)));
            let Some(printed) = printed else { return Err(format!("line {:?} is not on this resume", short(&line))) };
            let after = args["text"].as_str().unwrap_or_default().trim().to_string();
            if after.is_empty() || after.chars().count() > LINE_CHARS || after.chars().any(char::is_control) {
                return Err(format!("a line is 1 to {LINE_CHARS} characters on one line"));
            }
            let before = printed.raw.clone();
            if after == before.trim() {
                return Err("the line already says that".into());
            }
            let title = match scope {
                Scope::Resume => format!("Edit a line on {job} (this resume only)"),
                Scope::Everywhere => "Edit a line everywhere (your profile)".to_string(),
            };
            let summary = match scope {
                Scope::Resume => format!("{}: only this resume changes; it rebuilds.", printed.section),
                Scope::Everywhere => format!("{}: the profile line changes, so every resume built from now on uses it; this resume rebuilds.", printed.section),
            };
            let items = vec![GuardItem::new(&before, &after, Some(LINE_ONLY.into()))];
            // The card shows the line as it prints (no **bold** markers); the guard and the write keep the markup.
            Ok((card(title, &summary, Some(plain(&before)), Some(plain(&after)), false), items, MissionChange::EditLine { app: id, job, line, before, after, scope }))
        }
        "mission.hide_line" | "mission.show_line" => {
            let hide = name == "mission.hide_line";
            let line = args["line"].as_str().ok_or("give the line's id (from applications.get)")?.trim().to_string();
            if !matches!(parse_id(&line), Ok(Target::Exp(..))) {
                return Err("only an experience bullet (exp/N/b/M) can be hidden on a resume".into());
            }
            let text = text_of(p, &line).map_err(|_| format!("there is no bullet {:?} in your profile", short(&line)))?;
            let hidden = overrides.hide.iter().any(|h| h == &line);
            if hide && hidden {
                return Err("that line is already hidden on this resume".into());
            }
            if hide && !app.report.document.iter().any(|l| l.id == line) {
                return Err(format!("line {:?} is not on this resume", short(&line)));
            }
            if !hide && !hidden {
                return Err("that line isn't hidden on this resume".into());
            }
            let c = if hide {
                card(format!("Hide a line on {job}"), "Only this resume: the bullet stays in your profile. It rebuilds.", Some(plain(&text)), None, false)
            } else {
                card(format!("Show a hidden line on {job}"), "This resume prints the bullet again. It rebuilds.", None, Some(plain(&text)), false)
            };
            Ok((c, vec![], MissionChange::Hide { app: id, job, line, text, hide }))
        }
        "mission.set_headline" => {
            let want = args["headline"].as_str().unwrap_or_default().trim().to_lowercase();
            let after = p.headlines.iter().find(|h| h.trim().to_lowercase() == want).cloned().ok_or("pick one of the profile's headlines (add a new one to the profile first)")?;
            let before = app.report.headline.clone();
            if before.trim() == after.trim() {
                return Err("the resume already uses that headline".into());
            }
            Ok((card(format!("Use another headline on {job}"), "One of your profile's headlines. The resume rebuilds with it.", Some(before.clone()), Some(after.clone()), false), vec![], MissionChange::SetHeadline { app: id, job, before, after }))
        }
        "mission.rebuild" => Ok((
            card(format!("Rebuild {job}"), "Builds this resume again with its job description and headline. A rebuild has no undo.", None, None, false),
            vec![],
            MissionChange::Rebuild { app: id, job },
        )),
        "mission.set_notes" => {
            let after = args["notes"].as_str().unwrap_or_default().trim().to_string();
            if after.is_empty() || after.chars().count() > NOTES_CHARS || after.chars().any(|c| c.is_control() && c != '\n') {
                return Err(format!("notes are 1 to {NOTES_CHARS} characters"));
            }
            let before = app.notes.clone();
            if before.trim() == after {
                return Err("the notes already say that".into());
            }
            // A replace that drops what the notes said needs its own accept.
            let drops = !before.trim().is_empty() && !after.contains(before.trim());
            let summary = if drops { "Replaces the notes: what they say now is dropped (Undo puts it back)." } else { "Your private notes for this application." };
            let items = vec![GuardItem::new(&before, &after, None)];
            Ok((card(format!("Update the notes on {job}"), summary, Some(before.clone()).filter(|b| !b.trim().is_empty()), Some(after.clone()), drops), items, MissionChange::SetNotes { app: id, job, before, after }))
        }
        "mission.rename" => {
            let after = crate::tracker::check_job_name(args["job"].as_str().unwrap_or_default())?;
            if after == job.trim() {
                return Err("the mission is already called that".into());
            }
            let summary = "Only the name changes: the resume, its files and its history stay.";
            Ok((card(format!("Rename {job}"), summary, Some(job.clone()), Some(after.clone()), false), vec![], MissionChange::Rename { app: id, job, after }))
        }
        _ => Err("not something the assistant can do".into()),
    }
}

/// Build options changed by an action's arguments (`pages`, `headline`, `summary`, `sections`,
/// `hidden_links`; `defaults: true` clears them all first), shared by `mission.set_options` and
/// `resume_defaults.set`. A `null` clears that one field (automatic again).
pub fn options_from_args(args: &Value, before: &BuildOptions, p: &Profile) -> Result<BuildOptions, String> {
    let mut o = if args["defaults"] == Value::Bool(true) || args["reset"] == Value::Bool(true) { BuildOptions::default() } else { before.clone() };
    let field = |k: &str| args.get(k);
    if let Some(v) = field("pages") {
        o.pages = if v.is_null() { None } else { Some(serde_json::from_value::<Pages>(v.clone()).map_err(|e| e.to_string())?) };
    }
    for (k, slot) in [("headline", &mut o.headline), ("summary", &mut o.summary)] {
        if let Some(v) = field(k) {
            *slot = match v {
                Value::Null => None,
                Value::String(s) => Some(s.clone()),
                _ => return Err(format!("{k} is text")),
            };
        }
    }
    if let Some(v) = field("sections") {
        o.sections = if v.is_null() { None } else { Some(serde_json::from_value::<Sections>(v.clone()).map_err(|e| format!("sections: {e}"))?) };
    }
    if let Some(v) = field("hidden_links") {
        o.hidden_links = if v.is_null() { None } else { Some(serde_json::from_value::<Vec<String>>(v.clone()).map_err(|e| format!("hidden_links: {e}"))?) };
    }
    // A headline or summary named loosely is matched to the profile's own text.
    if let Some(h) = &o.headline {
        let want = h.trim().to_lowercase();
        o.headline = Some(p.headlines.iter().find(|x| x.trim().to_lowercase() == want).cloned().ok_or("pick one of the profile's headlines")?);
    }
    let o = o.normalized();
    o.validate(p)?;
    Ok(o)
}

/// `mission.set_options`: the card and the change, from this resume's options as they are now.
pub fn prepare_options(args: &Value, app: &Application, before: &BuildOptions, p: &Profile) -> Result<(Card, Vec<GuardItem>, MissionChange), String> {
    let after = options_from_args(args, before, p)?;
    if &after == before {
        return Err("this resume already uses those options".into());
    }
    let card = Card {
        title: format!("Build options for {}", app.job),
        summary: "Only this resume: it rebuilds with these options. Pages are fitted by leaving out lower-relevance bullets, never by shortening text.".into(),
        before: Some(before.label()),
        after: Some(after.label()),
        destructive: false,
    };
    Ok((card, vec![], MissionChange::SetOptions { app: app.id.clone(), job: app.job.clone(), before: before.clone(), after }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tailor::DocLine;
    use serde_json::json;

    fn profile() -> Profile {
        let raw = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/apply/profile.toml")).unwrap();
        toml::from_str(&raw).unwrap()
    }

    fn app(p: &Profile) -> Application {
        let mut a: Application = serde_json::from_value(json!({
            "id": "demo-labs-analyst", "job": "Demo Labs Analyst", "slug": "demo-labs-analyst", "status": "generated",
            "notes": "Recruiter: Demo Person", "created_ms": 1, "updated_ms": 1, "builds": 1,
            "jd_file": "jobs/demo.txt", "pdf": "out/demo.pdf", "tex": "out/demo.tex",
            "report": { "match_pct": 80.0, "claim_pct": 0.0, "verified_pct": null, "headline": p.headlines[0], "total_terms": 0,
                "matched": [], "cut": [], "gaps": [], "unknown": [], "trimmed": [], "lost_in_pdf": [], "pages": 1 }
        }))
        .unwrap();
        a.report.document = p.experience[0]
            .bullets
            .iter()
            .enumerate()
            .take(2)
            .map(|(i, b)| DocLine { id: format!("exp/0/b/{i}"), section: "Data Analyst · Example Analytics".into(), text: b.text.replace("**", ""), raw: b.text.clone(), overridden: false })
            .collect();
        a
    }

    fn prep(name: &str, args: Value) -> Result<(Card, Vec<GuardItem>, MissionChange), String> {
        let p = profile();
        prepare(name, &args, &app(&p), &Overrides::default(), &p)
    }

    #[test]
    fn edit_line_cards_say_where_the_change_lands() {
        let p = profile();
        let top = p.experience[0].bullets[0].text.clone();
        let (card, items, ch) = prep("mission.edit_line", json!({ "id": "demo-labs-analyst", "line": "exp/0/b/0", "text": "Shipped a weekly sales dashboard used by 4 regional teams" })).unwrap();
        assert_eq!(card.title, "Edit a line on Demo Labs Analyst (this resume only)");
        assert_eq!(card.before.as_deref(), Some(top.replace("**", "").as_str()), "the card shows the line as printed");
        assert!(!card.destructive);
        assert_eq!(items, vec![GuardItem::new(&top, "Shipped a weekly sales dashboard used by 4 regional teams", Some(LINE_ONLY.into()))]);
        assert!(matches!(ch, MissionChange::EditLine { scope: Scope::Resume, .. }));
        let (card, _, ch) = prep("mission.edit_line", json!({ "id": "x", "line": "exp/0/b/0", "text": "Shipped it", "scope": "everywhere" })).unwrap();
        assert_eq!(card.title, "Edit a line everywhere (your profile)");
        assert!(matches!(ch, MissionChange::EditLine { scope: Scope::Everywhere, .. }));
    }

    #[test]
    fn edit_line_is_checked() {
        let bad = |args: Value| prep("mission.edit_line", args).unwrap_err();
        assert!(bad(json!({ "line": "exp/0/b/3", "text": "x" })).contains("not on this resume"));
        assert!(bad(json!({ "line": "headline/0", "text": "x" })).contains("not on this resume"));
        assert!(bad(json!({ "line": "exp/0/b/0", "text": "  " })).contains("1 to 2000"));
        assert!(bad(json!({ "line": "exp/0/b/0", "text": "a\u{7}b" })).contains("1 to 2000"));
        assert!(bad(json!({ "line": "exp/0/b/0", "text": "x".repeat(2001) })).contains("1 to 2000"));
        assert!(bad(json!({ "line": "exp/0/b/0", "text": "x", "scope": "all" })).contains("scope"));
        let p = profile();
        assert!(bad(json!({ "line": "exp/0/b/0", "text": p.experience[0].bullets[0].text })).contains("already"));
    }

    #[test]
    fn hide_and_show_one_bullet() {
        let p = profile();
        let (card, items, ch) = prep("mission.hide_line", json!({ "line": "exp/0/b/1" })).unwrap();
        assert_eq!(card.title, "Hide a line on Demo Labs Analyst");
        assert_eq!(card.before.as_deref(), Some(p.experience[0].bullets[1].text.replace("**", "").as_str()));
        assert!(items.is_empty());
        assert!(matches!(ch, MissionChange::Hide { hide: true, .. }));
        assert!(prep("mission.hide_line", json!({ "line": "summary/0" })).unwrap_err().contains("experience bullet"));
        assert!(prep("mission.show_line", json!({ "line": "exp/0/b/1" })).unwrap_err().contains("isn't hidden"));
        let mut o = Overrides::default();
        o.hide("exp/0/b/3", true).unwrap();
        let (card, _, ch) = prepare("mission.show_line", &json!({ "line": "exp/0/b/3" }), &app(&p), &o, &p).unwrap();
        assert_eq!(card.title, "Show a hidden line on Demo Labs Analyst");
        assert!(matches!(ch, MissionChange::Hide { hide: false, .. }));
        assert!(prepare("mission.hide_line", &json!({ "line": "exp/0/b/3" }), &app(&p), &o, &p).unwrap_err().contains("already hidden"));
    }

    #[test]
    fn a_headline_is_one_of_the_profiles_own() {
        let p = profile();
        let (card, items, ch) = prep("mission.set_headline", json!({ "headline": p.headlines[1].to_lowercase() })).unwrap();
        assert_eq!(card.title, "Use another headline on Demo Labs Analyst");
        assert_eq!(card.after.as_deref(), Some(p.headlines[1].as_str()));
        assert!(items.is_empty(), "nothing new to guard");
        assert_eq!(ch, MissionChange::SetHeadline { app: "demo-labs-analyst".into(), job: "Demo Labs Analyst".into(), before: p.headlines[0].clone(), after: p.headlines[1].clone() });
        assert!(prep("mission.set_headline", json!({ "headline": "Chief Data Officer" })).unwrap_err().contains("profile's headlines"));
        assert!(prep("mission.set_headline", json!({ "headline": p.headlines[0] })).unwrap_err().contains("already"));
    }

    #[test]
    fn rebuild_has_nothing_to_guard_or_undo() {
        let (card, items, ch) = prep("mission.rebuild", json!({})).unwrap();
        assert_eq!(card.title, "Rebuild Demo Labs Analyst");
        assert!(items.is_empty());
        assert_eq!(ch, MissionChange::Rebuild { app: "demo-labs-analyst".into(), job: "Demo Labs Analyst".into() });
    }

    #[test]
    fn notes_are_guarded_and_a_replace_that_drops_them_stands_alone() {
        let (card, items, _) = prep("mission.set_notes", json!({ "notes": "Recruiter: Demo Person. Call back Friday" })).unwrap();
        assert_eq!(card.title, "Update the notes on Demo Labs Analyst");
        assert!(!card.destructive, "the old notes are kept");
        assert_eq!(items.len(), 1);
        let (card, _, _) = prep("mission.set_notes", json!({ "notes": "Call back Friday" })).unwrap();
        assert!(card.destructive, "replacing the notes drops what was there");
        assert!(prep("mission.set_notes", json!({ "notes": "" })).unwrap_err().contains("1 to 2000"));
        assert!(prep("mission.set_notes", json!({ "notes": "Recruiter: Demo Person" })).unwrap_err().contains("already"));
    }

    /// resume-chat "Numbers must belong to the same fact": a line edit may only use the numbers of
    /// the line itself (or the user's messages), never one from a sibling bullet.
    #[test]
    fn a_line_edit_never_borrows_a_number_from_another_bullet() {
        let p = profile();
        let lex = crate::keywords::Lexicon::load(std::path::Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/lexicon.txt")), &p.all_skill_items()).unwrap();
        let src = crate::ai::assistant::Sources::default();
        let from_profile = crate::ai::assistant::Source { kind: crate::ai::assistant::SourceKind::Profile, url: None };
        // "4" belongs to exp/0/b/0 ("used by 4 regional teams"), not to exp/0/b/1.
        let (_, items, _) = prep("mission.edit_line", json!({ "line": "exp/0/b/1", "text": "Cleaned and merged 3 legacy customer lists for 4 regional teams" })).unwrap();
        assert!(crate::ai::assistant::guard(&items, &from_profile, &src, &p, &lex).is_some(), "a borrowed number is blocked");
        let (_, items, _) = prep("mission.edit_line", json!({ "line": "exp/0/b/1", "text": "Merged 3 legacy customer lists into one reviewed PostgreSQL table" })).unwrap();
        assert_eq!(crate::ai::assistant::guard(&items, &from_profile, &src, &p, &lex), None, "the line's own number is fine");
    }

    /// Review round 1 (HIGH): a page read in the turn (a job posting, an injected page) is never a
    /// source for a resume line or the notes: its numbers and skills would pass the guard.
    #[test]
    fn a_web_page_is_never_the_source_of_a_line_or_notes() {
        use crate::ai::assistant::{Source, SourceKind};
        let web = Source { kind: SourceKind::Web, url: Some("https://jobs.example.com/demo".into()) };
        let msg = Source { kind: SourceKind::Message, url: None };
        assert!(check_source("mission.edit_line", &web).unwrap_err().contains("paste"));
        assert!(check_source("mission.set_notes", &web).is_err());
        assert!(check_source("mission.edit_line", &msg).is_ok());
        assert!(check_source("mission.rebuild", &web).is_ok(), "nothing to guard");
    }

    #[test]
    fn a_rename_shows_both_names_and_is_checked() {
        let (card, items, ch) = prep("mission.rename", json!({ "job": "  Globex Data Analyst " })).unwrap();
        assert_eq!(card.title, "Rename Demo Labs Analyst");
        assert_eq!(card.before.as_deref(), Some("Demo Labs Analyst"));
        assert_eq!(card.after.as_deref(), Some("Globex Data Analyst"));
        assert!(!card.destructive);
        assert!(items.is_empty(), "a name is not a resume fact");
        assert_eq!(ch, MissionChange::Rename { app: "demo-labs-analyst".into(), job: "Demo Labs Analyst".into(), after: "Globex Data Analyst".into() });
        for bad in ["", "   ", "!!!", "a\u{7}b"] {
            assert!(prep("mission.rename", json!({ "job": bad })).unwrap_err().contains("1 to 120"), "{bad:?}");
        }
        assert!(prep("mission.rename", json!({ "job": "x".repeat(121) })).unwrap_err().contains("1 to 120"));
        assert!(prep("mission.rename", json!({})).unwrap_err().contains("1 to 120"));
        assert!(prep("mission.rename", json!({ "job": "Demo Labs Analyst" })).unwrap_err().contains("already"));
        assert!(check_source("mission.rename", &crate::ai::assistant::Source { kind: crate::ai::assistant::SourceKind::Message, url: None }).is_ok());
    }

    #[test]
    fn unknown_mission_actions_are_refused() {
        assert!(prep("mission.delete", json!({})).is_err());
    }
}
