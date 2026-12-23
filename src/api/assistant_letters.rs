//! Letter and document actions over HTTP (add-assistant tasks 6.2): prepare against current data,
//! the guard where they write text, apply with a version (or text) check, undo, and the audit.
//! A child of `assistant_api`: the session, accept and undo flow there call [`prepare`],
//! [`guard`], [`precheck`], [`apply`] and [`undo`].
//!
//! Hard limits (D11): nothing here sends, submits or approves. A rewritten letter or document is
//! always a draft afterwards (a letter's approval is cleared, and an undo never restores it); a
//! recommender's email and name are never changed.

use super::{bad, err, internal, one_line, stale, AsError, AsResult};
use crate::ai::assistant::letters::{self as la, RecFields};
use crate::ai::assistant::{Card, GuardItem, RawAction, Source, SourceKind, Sources};
use crate::ai::improve::{lor_facts, JobContext, Masker};
use crate::generate::document::{self as gd, DocStatus, GeneratedDocument, PolishOutcome};
use crate::keywords::Lexicon;
use crate::lor::{compose_letter, ImproveWriteError, Letter, LetterContext, LetterStatus, NewRecommender, Recommender};
use crate::profile::Profile;
use crate::server::{lock, AppState};
use crate::store::audit::AuditKind;
use crate::tracker::now_ms;
use axum::http::StatusCode;
use serde_json::{json, Value};

/// The actions this module prepares and applies.
const NAMES: &[&str] = &["letter.update_draft", "recommender.update", "document.update_draft", "letter.create_draft"];

/// Most of a document `documents.get` shows; a longer one can't be rewritten whole.
const DOC_READ_CHARS: usize = 8_000;
/// Most of a letter `letters.get` shows (the tool output cap less its header lines).
const LETTER_READ_CHARS: usize = 11_000;

/// The note an assistant edit of an approved document leaves (as a hand edit's).
const EDITED_AFTER_APPROVAL: &str = "Edited after approval: it is a draft again. Review it and approve it before you use it.";

/// What an accept writes.
#[derive(Clone, Debug)]
pub(super) enum Change {
    /// A new body for a letter at `version`; `problem`: a contact detail it can't keep or add.
    LetterBody { id: String, version: u64, body: String, problem: Option<String> },
    Recommender { id: String, before: RecFields, after: RecFields },
    DocBody { id: String, version: u64, body: String, problem: Option<String> },
    NewLetter { recommender_id: String, app_id: Option<String>, addressee: String, body: String },
}

/// What an undo needs.
#[derive(Clone, Debug)]
pub(super) enum Undo {
    LetterBody { id: String, produced: u64, previous: String },
    Recommender { id: String, written: RecFields, previous: RecFields },
    DocBody { id: String, produced: u64, previous: Box<GeneratedDocument> },
    NewLetter { id: String, produced: u64 },
}

pub(super) fn handles(name: &str) -> bool {
    NAMES.contains(&name)
}

/// What the card's Accept would write to (the panel keeps unsaved editors safe with it).
pub(super) fn target(c: &Change) -> Value {
    match c {
        Change::LetterBody { id, .. } => json!({ "kind": "letter", "id": id }),
        Change::Recommender { id, .. } => json!({ "kind": "recommender", "id": id }),
        Change::DocBody { id, .. } => json!({ "kind": "document", "id": id }),
        Change::NewLetter { recommender_id, .. } => json!({ "kind": "recommender", "id": recommender_id }),
    }
}

/// What an accept of `c` would turn from approved back into a draft, said on the card (Auto-accept
/// may apply it, add-assistant-auto-accept AA3). None: nothing approved changes.
pub(super) fn demotes(st: &AppState, c: &Change) -> Option<String> {
    match c {
        Change::LetterBody { id, .. } => {
            let (letter, _) = letter_and_rec(st, id)?;
            (letter.status != LetterStatus::Draft).then(|| "The letter is a draft again: its approval is cleared until your recommender sees this version.".to_string())
        }
        Change::DocBody { id, .. } => {
            let d = document(st, id)?;
            (d.status == DocStatus::Approved).then(|| "The document is a draft again: approve it yourself before you use it.".to_string())
        }
        Change::Recommender { id, before, after } => {
            let header = before.title != after.title || before.org != after.org;
            let approved = crate::outreach_api::os(st).is_ok_and(|o| lock(&o.lor).letters().iter().any(|l| &l.recommender_id == id && l.status == LetterStatus::Approved));
            (header && approved).then(|| "Their approved letters are drafts again: the letterhead changed.".to_string())
        }
        Change::NewLetter { .. } => None,
    }
}

fn masker(p: &Profile) -> Masker {
    Masker::new([p.basics.email.as_str(), p.basics.phone.as_str()])
}

/// The job behind an application: its title, company and a description excerpt.
fn job_of(st: &AppState, app_id: &str) -> Option<JobContext> {
    let app = st.application(app_id)?;
    let (title, company) = crate::store::missions::draft_role_company(Some(&app), None, None);
    let (title, company) = (title.unwrap_or_else(|| "this role".into()), company.unwrap_or_default());
    let excerpt: String = std::fs::read_to_string(&app.jd_file).unwrap_or_default().chars().take(crate::ai::improve::JD_EXCERPT_CHARS).collect();
    Some(JobContext { title, company, excerpt })
}

fn letter_and_rec(st: &AppState, id: &str) -> Option<(Letter, Recommender)> {
    let o = crate::outreach_api::os(st).ok()?;
    let l = lock(&o.lor);
    let letter = l.letter(id).cloned()?;
    let rec = l.recommender(&letter.recommender_id).cloned()?;
    Some((letter, rec))
}

fn recommender(st: &AppState, id: &str) -> Option<Recommender> {
    let o = crate::outreach_api::os(st).ok()?;
    let r = lock(&o.lor).recommender(id).cloned();
    r
}

fn document(st: &AppState, id: &str) -> Option<GeneratedDocument> {
    st.store().with(|s| s.documents().get(id)).ok().flatten()
}

fn fields_of(r: &Recommender) -> RecFields {
    RecFields { title: r.title.clone(), org: r.org.clone(), relationship: r.relationship.clone(), notes: r.notes.clone() }
}

/// `letters.get`'s view of a letter (masked by the engine). The contact numbers Claude sees
/// (`[email-1]`, …) follow this text, so a rewrite is filled back from it (harden-assistant H8).
pub(super) fn letter_view(x: &Letter) -> String {
    format!("id: {}\nstatus: {:?}\naddressee: {}\n\n{}", x.id, x.status, x.addressee, x.body)
}

/// `documents.get`: one document's kind, job, status and text (masked by the engine).
pub(super) fn read_document(st: &AppState, args: &Value) -> Result<String, String> {
    let id = la::id_arg(args, "id", "document")?;
    let d = document(st, &id).ok_or("there's no such document")?;
    Ok(document_view(&d))
}

/// `documents.get`'s view of a document (see [`letter_view`]).
fn document_view(d: &GeneratedDocument) -> String {
    format!(
        "id: {}\nkind: {}\nfor: {}\nstatus: {}\n\n{}",
        d.id,
        d.kind.label(),
        one_line(&d.job, 120),
        if d.status == DocStatus::Approved { "approved" } else { "draft" },
        d.body.chars().take(DOC_READ_CHARS).collect::<String>()
    ) + if d.body.chars().count() > DOC_READ_CHARS { "\n[cut here: the rest is not shown]" } else { "" }
}

// ------------------------------------------------------------------ prepare

/// Check an action against current data: the card, the fields the generic guard checks, and
/// the change. Err is a short reason it was left out.
pub(super) fn prepare(st: &AppState, p: &Profile, raw: &RawAction, contacts: &[(&'static str, String)]) -> Result<(Card, Vec<GuardItem>, Change), String> {
    // The turn's numbering when it has one (every block Claude saw), else the tool's own view.
    let restore = |seen: &str, old: &str, new: &str| if contacts.is_empty() { la::restore_contacts(&masker(p), seen, old, new) } else { la::restore_with(&masker(p), contacts, old, new) };
    let args = &raw.args;
    match raw.name.as_str() {
        "letter.update_draft" => {
            let id = la::id_arg(args, "id", "letter")?;
            let new = la::body_arg(args, la::LETTER_CHARS)?;
            let (letter, rec) = letter_and_rec(st, &id).ok_or("there's no such letter")?;
            if letter.body.chars().count() > LETTER_READ_CHARS {
                return Err("the letter is too long for Claude to read whole; edit it by hand".into());
            }
            let (body, problem) = match restore(&letter_view(&letter), &letter.body, &new) {
                Ok(b) => (b, None),
                Err(e) => (new, Some(e)),
            };
            if body == letter.body.trim_end() {
                return Err("it doesn't change the letter".into());
            }
            let after_note = if letter.status == LetterStatus::Draft {
                "It stays a draft."
            } else {
                "The letter becomes a draft again: its approval is cleared until your recommender sees this version."
            };
            let card = Card {
                title: format!("Rewrite the letter from {}", one_line(&rec.name, 80)),
                summary: format!("{} {after_note}", la::change_summary(&letter.body, &body)),
                before: Some(letter.body.clone()),
                after: Some(body.clone()),
                destructive: false,
            };
            Ok((card, vec![], Change::LetterBody { id, version: letter.updated_ms, body, problem }))
        }
        "recommender.update" => {
            let id = la::id_arg(args, "id", "recommender")?;
            let rec = recommender(st, &id).ok_or("there's no such recommender")?;
            let before = fields_of(&rec);
            let after = la::rec_patch(&before, args)?;
            let mut items = vec![];
            let (mut was, mut now) = (vec![], vec![]);
            for ((key, label, b), (_, _, a)) in before.entries().into_iter().zip(after.entries()) {
                if a == b {
                    continue;
                }
                items.push(if key == "notes" { GuardItem::new(b, a, None) } else { GuardItem::field(key, a) });
                was.push(format!("{label}: {}", if b.is_empty() { "(none)" } else { b }));
                now.push(format!("{label}: {}", if a.is_empty() { "(none)" } else { a }));
            }
            let header = before.title != after.title || before.org != after.org;
            let approved = crate::outreach_api::os(st).is_ok_and(|o| lock(&o.lor).letters().iter().any(|l| l.recommender_id == id && l.status == LetterStatus::Approved));
            let card = Card {
                title: format!("Update recommender: {}", one_line(&rec.name, 80)),
                summary: if header && approved {
                    "Their approved letters become drafts again: the letterhead changes. The email stays as it is.".into()
                } else {
                    "The email stays as it is.".into()
                },
                before: Some(was.join("\n")),
                after: Some(now.join("\n")),
                destructive: false,
            };
            Ok((card, items, Change::Recommender { id, before, after }))
        }
        "document.update_draft" => {
            let id = la::id_arg(args, "id", "document")?;
            let new = la::body_arg(args, gd::MAX_BODY_CHARS)?;
            let d = document(st, &id).ok_or("there's no such document")?;
            if d.body.chars().count() > DOC_READ_CHARS {
                return Err("the document is too long for Claude to read whole; edit it by hand".into());
            }
            let (body, problem) = match restore(&document_view(&d), &d.body, &new) {
                Ok(b) => (b, None),
                Err(e) => (new, Some(e)),
            };
            if body == d.body.trim_end() {
                return Err("it doesn't change the document".into());
            }
            let card = Card {
                title: format!("Edit the {} for {}", d.kind.label().to_lowercase(), one_line(&d.job, 80)),
                summary: format!(
                    "{} {}",
                    la::change_summary(&d.body, &body),
                    if d.status == DocStatus::Approved { "It becomes a draft again: review it and approve it yourself." } else { "It stays a draft until you approve it." }
                ),
                before: Some(d.body.clone()),
                after: Some(body.clone()),
                destructive: false,
            };
            Ok((card, vec![], Change::DocBody { id, version: d.updated_ms, body, problem }))
        }
        "letter.create_draft" => {
            let rec_id = la::id_arg(args, "recommender_id", "recommender")?;
            let rec = recommender(st, &rec_id).ok_or("there's no such recommender")?;
            let app = match args["app_id"].as_str().filter(|s| !s.trim().is_empty()) {
                Some(a) => Some(st.application(&la::id_arg(args, "app_id", "application")?).ok_or_else(|| format!("there's no application {:?}", a.chars().take(40).collect::<String>()))?),
                None => None,
            };
            let claimed = args["addressee"].as_str().map(str::trim).filter(|s| !s.is_empty());
            if let Some(a) = claimed {
                if a.chars().count() > la::ADDRESSEE_CHARS || a.chars().any(char::is_control) {
                    return Err(format!("the addressee must be one line of at most {} characters", la::ADDRESSEE_CHARS));
                }
            }
            let (addressee, body) = compose(p, &rec, app.as_ref(), claimed)?;
            let items = claimed.map(|a| vec![GuardItem::field("addressee", a)]).unwrap_or_default();
            let card = Card {
                title: match &app {
                    Some(a) => format!("Draft a letter from {} for {}", one_line(&rec.name, 60), one_line(&a.job, 60)),
                    None => format!("Draft a letter from {}", one_line(&rec.name, 80)),
                },
                summary: "A new draft written from what they witnessed and their notes. Nothing is sent: review it in Letters, then send it for review yourself.".into(),
                before: None,
                after: Some(body.clone()),
                destructive: false,
            };
            Ok((card, items, Change::NewLetter { recommender_id: rec_id, app_id: app.map(|a| a.id), addressee, body }))
        }
        _ => Err("not something the assistant can do".into()),
    }
}

/// The deterministic draft (as Letters' Draft letter): the addressee and the body.
fn compose(p: &Profile, rec: &Recommender, app: Option<&crate::tracker::Application>, claimed: Option<&str>) -> Result<(String, String), String> {
    let (role, company) = crate::store::missions::draft_role_company(app, None, None);
    let addressee = claimed.map(str::to_string).unwrap_or_else(|| match &company {
        Some(c) => format!("Dear {c} Hiring Committee"),
        None => "Dear Hiring Committee".into(),
    });
    let evidence: Vec<String> = rec.evidence.iter().filter_map(|id| p.bullet_text(id)).collect();
    let body = compose_letter(&LetterContext { candidate_name: p.basics.name.clone(), recommender: rec.clone(), evidence, role, company, addressee: addressee.clone() }).map_err(|e| e.to_string())?;
    Ok((addressee, body))
}

// ------------------------------------------------------------------ the guard (D8)

/// This module's own guard, on current data (at the answer and again at accept): the letter
/// guard for a letter's body, the central document guard for a document's. The generic guard
/// checks the fields `prepare` returned. None means ok.
pub(super) fn guard(st: &AppState, p: &Profile, lex: &Lexicon, c: &Change, source: &Source, sources: &Sources) -> Option<String> {
    if source.kind == SourceKind::Web {
        let url = source.url.clone().unwrap_or_default();
        let k = |s: &str| s.trim().trim_end_matches('/').to_ascii_lowercase();
        if url.trim().is_empty() || !sources.pages.iter().any(|(u, _)| k(u) == k(&url)) {
            return Some("cites a page that wasn't read".into());
        }
    }
    match c {
        Change::LetterBody { problem: Some(r), .. } | Change::DocBody { problem: Some(r), .. } => Some(r.clone()),
        Change::LetterBody { id, body, .. } => {
            let (letter, rec) = letter_and_rec(st, id)?;
            let job = letter.app_id.as_deref().and_then(|a| job_of(st, a));
            let facts = lor_facts(p, &rec, &letter.addressee, job.as_ref());
            la::letter_problem(&letter.body, body, &facts, &masker(p), lex)
        }
        Change::DocBody { id, body, .. } => {
            let d = document(st, id)?;
            let mut draft = gd::Draft { kind: d.kind, body: body.clone(), covered: d.covered.clone(), gaps: d.missing.clone(), notes: vec![], items: d.items.clone() };
            gd::check_facts(d.kind, &mut draft, None, PolishOutcome::NotRequested, false, p, lex, &d.inputs).err()
        }
        // Notes back every letter's numbers (lor_facts): only the user's own words may add one.
        Change::Recommender { before, after, .. } => {
            let added = la::new_numbers(&before.notes, &after.notes);
            (source.kind != SourceKind::Message && !added.is_empty()).then(|| format!("adds numbers to the notes ({}); only your message can add them, since notes back every letter", added.join(", ")))
        }
        Change::NewLetter { .. } => None,
    }
}

// ------------------------------------------------------------------ accept and undo (D10)

fn gone(what: &str) -> AsError {
    stale(format!("That {what} is gone. Nothing was changed."))
}

/// Before anything in an accept is written: the target is still as the card showed it.
pub(super) fn precheck(st: &AppState, c: &Change) -> AsResult<()> {
    match c {
        Change::LetterBody { id, version, .. } => match letter_and_rec(st, id) {
            None => Err(gone("letter")),
            Some((l, _)) if l.updated_ms != *version => Err(stale("This letter changed since Claude answered. Nothing was changed; ask again.")),
            Some(_) => Ok(()),
        },
        Change::Recommender { id, before, .. } => match recommender(st, id) {
            None => Err(gone("recommender")),
            Some(r) if fields_of(&r) != *before => Err(stale("This recommender changed since Claude answered. Nothing was changed; ask again.")),
            Some(_) => Ok(()),
        },
        Change::DocBody { id, version, .. } => match document(st, id) {
            None => Err(gone("document")),
            Some(d) if d.updated_ms != *version => Err(stale("This document changed since Claude answered. Nothing was changed; ask again.")),
            Some(_) => Ok(()),
        },
        Change::NewLetter { recommender_id, .. } => recommender(st, recommender_id).map(|_| ()).ok_or_else(|| gone("recommender")),
    }
}

fn audit(st: &AppState, summary: &str, target: &str) {
    crate::privacy_api::audit_after(st, AuditKind::ProfileEdit, summary, Some(target));
}

fn lor_err(e: ImproveWriteError, stale_msg: &str) -> AsError {
    match e {
        ImproveWriteError::Stale => stale(stale_msg.to_string()),
        ImproveWriteError::NotFound => gone("letter"),
        ImproveWriteError::Invalid(m) => bad(m),
        ImproveWriteError::Store(e) => internal(format!("{e:#}")),
    }
}

/// Write one document only if it is still at `version` (in one transaction).
fn write_doc(st: &AppState, d: &GeneratedDocument, version: u64, moved: &str) -> AsResult<()> {
    let out = st
        .store()
        .with(|s| {
            s.transaction(|s| {
                let repo = s.documents();
                Ok(match repo.get(&d.id)? {
                    None => Some(false),
                    Some(cur) if cur.updated_ms != version => None,
                    Some(_) => Some(repo.update(d)?),
                })
            })
        })
        .map_err(internal)?;
    match out {
        Some(true) => Ok(()),
        Some(false) => Err(gone("document")),
        None => Err(stale(moved.to_string())),
    }
}

fn new_recommender(r: &Recommender, f: &RecFields) -> NewRecommender {
    NewRecommender {
        name: r.name.clone(),
        title: f.title.clone(),
        org: f.org.clone(),
        email: r.email.clone(),
        relationship: f.relationship.clone(),
        known_since: r.known_since.clone(),
        notes: f.notes.clone(),
        evidence: r.evidence.clone(),
    }
}

/// Apply one accepted change; what an undo needs comes back. Audited (never the text).
pub(super) fn apply(st: &AppState, p: &Profile, c: &Change) -> AsResult<Undo> {
    let o = crate::outreach_api::os(st).map_err(|_| err(StatusCode::NOT_FOUND, "not_found", "letters are not enabled"))?;
    match c {
        Change::LetterBody { id, version, body, .. } => {
            let mut l = lock(&o.lor);
            let previous = l.letter(id).map(|x| x.body.clone()).ok_or_else(|| gone("letter"))?;
            let applied = l.apply_improvement(id, *version, body).map_err(|e| lor_err(e, "This letter changed since Claude answered. Nothing was changed; ask again."))?;
            drop(l);
            audit(st, "Assistant: rewrote a letter draft", id);
            Ok(Undo::LetterBody { id: id.clone(), produced: applied.letter.updated_ms, previous })
        }
        Change::Recommender { id, before, after } => {
            let mut l = lock(&o.lor);
            let rec = l.recommender(id).cloned().ok_or_else(|| gone("recommender"))?;
            if fields_of(&rec) != *before {
                return Err(stale("This recommender changed since Claude answered. Nothing was changed; ask again."));
            }
            let written = l.update_recommender(id, new_recommender(&rec, after), p).map_err(|e| bad(e.to_string()))?;
            drop(l);
            audit(st, "Assistant: updated a recommender", id);
            Ok(Undo::Recommender { id: id.clone(), written: fields_of(&written), previous: before.clone() })
        }
        Change::DocBody { id, version, body, .. } => {
            let cur = document(st, id).ok_or_else(|| gone("document"))?;
            let mut d = cur.clone();
            if d.status == DocStatus::Approved && !d.notes.iter().any(|n| n == EDITED_AFTER_APPROVAL) {
                d.notes.push(EDITED_AFTER_APPROVAL.into());
            }
            d.body = body.clone();
            // Never approved here: an edit is always a draft the user approves.
            d.status = DocStatus::Draft;
            d.approved_ms = None;
            d.updated_ms = now_ms().max(d.updated_ms + 1);
            d.edited_ms = Some(d.updated_ms);
            d.guard.ok = true;
            d.guard.problem = None;
            write_doc(st, &d, *version, "This document changed since Claude answered. Nothing was changed; ask again.")?;
            audit(st, &format!("Assistant: edited a {} draft", d.kind.label().to_lowercase()), id);
            Ok(Undo::DocBody { id: id.clone(), produced: d.updated_ms, previous: Box::new(cur) })
        }
        Change::NewLetter { recommender_id, app_id, addressee, body } => {
            // The draft the card showed must still be what the recommender's data composes now.
            let app = app_id.as_deref().map(|a| st.application(a).ok_or_else(|| gone("application"))).transpose()?;
            let mut l = lock(&o.lor);
            let rec = l.recommender(recommender_id).cloned().ok_or_else(|| gone("recommender"))?;
            if compose(p, &rec, app.as_ref(), Some(addressee)).ok().map(|x| x.1).as_deref() != Some(body.as_str()) {
                return Err(stale("This recommender changed since Claude answered. Nothing was created; ask again."));
            }
            let letter = l.create_letter(recommender_id, app_id.as_deref(), addressee, body).map_err(|e| bad(e.to_string()))?;
            drop(l);
            audit(st, "Assistant: drafted a letter", &letter.id);
            Ok(Undo::NewLetter { id: letter.id, produced: letter.updated_ms })
        }
    }
}

/// Undo an accepted change while its target is still as the accept left it. An approval is
/// never restored.
pub(super) fn undo(st: &AppState, p: &Profile, u: &Undo) -> AsResult<()> {
    let o = crate::outreach_api::os(st).map_err(|_| err(StatusCode::NOT_FOUND, "not_found", "letters are not enabled"))?;
    match u {
        Undo::LetterBody { id, produced, previous } => {
            lock(&o.lor).undo_improvement(id, *produced, previous).map_err(|e| lor_err(e, "The letter changed after this suggestion. Undo it by editing the letter."))?;
            audit(st, "Assistant: undo of a letter rewrite", id);
        }
        Undo::Recommender { id, written, previous } => {
            let mut l = lock(&o.lor);
            let rec = l.recommender(id).cloned().ok_or_else(|| gone("recommender"))?;
            if fields_of(&rec) != *written {
                return Err(stale("This recommender changed after this suggestion. Edit it in Letters."));
            }
            l.update_recommender(id, new_recommender(&rec, previous), p).map_err(|e| bad(e.to_string()))?;
            drop(l);
            audit(st, "Assistant: undo of a recommender update", id);
        }
        Undo::DocBody { id, produced, previous } => {
            let cur = document(st, id).ok_or_else(|| gone("document"))?;
            let mut d = (**previous).clone();
            d.status = DocStatus::Draft;
            d.approved_ms = None;
            d.updated_ms = now_ms().max(cur.updated_ms + 1);
            write_doc(st, &d, *produced, "This document changed after this suggestion. Edit it by hand.")?;
            audit(st, "Assistant: undo of a document edit", id);
        }
        Undo::NewLetter { id, produced } => {
            let mut l = lock(&o.lor);
            match l.letter(id) {
                None => return Err(gone("letter")),
                Some(x) if x.updated_ms != *produced || x.status != LetterStatus::Draft => {
                    return Err(stale("That letter changed since it was drafted. Delete it in Letters if you don't want it."));
                }
                Some(_) => {}
            }
            l.delete_letter(id).map_err(internal)?;
            drop(l);
            audit(st, "Assistant: undo of a drafted letter", id);
        }
    }
    Ok(())
}
