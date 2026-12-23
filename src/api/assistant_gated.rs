//! User-gated cards over HTTP (assistant-full-coverage C3).
//!
//! A send, submit, approval, mark-applied or delete of ONE item. Claude proposes it with only the
//! item's id (`ai::assistant::gated::screen`); everything the card shows is built here from the
//! stored data: what happens ("Send this email to Avery Example at Demo Labs"), the intent (success,
//! or danger for a delete), the full payload (recipients, subject, body and attachment; the form's
//! fields; the text; what a delete removes) and its version.
//!
//! Nothing here sends, submits, approves or deletes. The card's own confirm button runs it in the
//! HUD:
//! 1. `POST /api/assistant/gate {session, id}`: the card is prepared again on current data; a
//!    version that moved is refused (409 `stale`) and the card says it changed;
//! 2. the HUD calls the UI's own endpoint with the UI's confirmation and the card's version
//!    (`/api/emails/{id}/send {confirm, expect}`, `/api/apply/sessions/{sid}/submit {review_rev,
//!    confirm}`, `/api/letters/{id}/approve {confirm, version}`, the DELETE routes);
//! 3. `POST /api/assistant/gate-done {session, id}`: the server checks the effect is on the data
//!    (the email sent, the letter approved, the contact gone, the session past review) and only
//!    then marks the card applied and audits it. A gated card has no Undo.
//!
//! Auto-accept never applies one (`auto::Ask::UserGated`), `POST /api/assistant/accept` refuses
//! one, Accept all never includes one and Undo all skips them.

use super::one_line;
use crate::ai::assistant::gated::{gate_kind, screen, Intent};
use crate::ai::assistant::{Card, RawAction};
use crate::outreach::EmailStatus;
use crate::server::{lock, AppState};
use serde_json::{json, Value};

/// A prepared gated card: what the HUD needs to run it and what the server checks again.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Gate {
    pub kind: &'static str,
    pub intent: Intent,
    pub id: String,
    /// What the endpoint checks: a digest, a `updated_ms` or a `review_rev`.
    pub version: Value,
    /// "Send this email to Avery Example at Demo Labs".
    pub confirm: String,
    /// The button's word: Send, Submit, Approve, Mark applied, Delete.
    pub button: &'static str,
    /// `{fields: [{label, value}], body}`.
    pub preview: Value,
    /// An auto-apply session's id (submit, mark applied).
    pub sid: Option<String>,
    /// A letter send's date line.
    pub date: Option<String>,
    pub web_note: Option<String>,
    /// For gate-done: a letter's `sent_for_review_ms` before.
    pub before_ms: Option<u64>,
}

impl Gate {
    pub(super) fn json(&self) -> Value {
        json!({
            "kind": self.kind,
            "intent": self.intent.as_str(),
            "id": self.id,
            "version": self.version,
            "confirm": self.confirm,
            "button": self.button,
            "preview": self.preview,
            "sid": self.sid,
            "date": self.date,
            "web_note": self.web_note,
        })
    }

    /// The audit line: what was confirmed, without names or text.
    fn audit_line(&self) -> &'static str {
        match self.kind {
            "send_email" => "Assistant card confirmed by you: Send an email",
            "send_letter" => "Assistant card confirmed by you: Send a letter for review",
            "approve_letter" => "Assistant card confirmed by you: Approve a letter",
            "approve_document" => "Assistant card confirmed by you: Approve a document",
            "submit_application" => "Assistant card confirmed by you: Submit an application",
            "mark_applied" => "Assistant card confirmed by you: Mark an application applied",
            "confirm_move" => "Assistant card confirmed by you: Move a mission from Gmail",
            "assign_email" => "Assistant card confirmed by you: Add a Gmail email to a mission",
            _ => "Assistant card confirmed by you: Delete one item",
        }
    }
}

fn field(label: &str, value: impl Into<String>) -> Value {
    json!({ "label": label, "value": value.into() })
}

fn preview(fields: Vec<Value>, body: Option<String>) -> Value {
    json!({ "fields": fields, "body": body })
}

/// Prepare a gated proposal on current data: its card and gate. `hosts`: the sites read in the
/// answer (named on the card).
pub(super) fn prepare(st: &AppState, raw: &RawAction, hosts: &[String], untrusted: bool) -> Result<(Card, Gate), String> {
    let s = screen(&raw.name, &raw.args, hosts)?;
    let mut g = build(st, &raw.name, &s.id)?;
    // A reply or a job listing read in this answer is third-party text too (review round 1).
    const READ: &str = "Claude read a reply or a job listing in this answer: check the preview, it is exactly what will happen.";
    g.web_note = match (s.web_note, untrusted) {
        (Some(w), true) => Some(format!("{w} It also read a reply or a job listing.")),
        (Some(w), false) => Some(w),
        (None, true) => Some(READ.into()),
        (None, false) => None,
    };
    let summary = format!("Only your click on {} does this, through the app's own checks. There is no Undo.", g.button);
    let card = Card { title: g.confirm.clone(), summary, before: None, after: None, destructive: g.intent == Intent::Danger };
    Ok((card, g))
}

/// The gate for `name` on `id` as the data is now.
fn build(st: &AppState, name: &str, id: &str) -> Result<Gate, String> {
    let (kind, intent) = gate_kind(name).ok_or("not something the assistant can offer")?;
    let mut g = Gate { kind, intent, id: id.to_string(), version: Value::Null, confirm: String::new(), button: "Delete", preview: Value::Null, sid: None, date: None, web_note: None, before_ms: None };
    let os = || crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string());
    match kind {
        "send_email" | "delete_draft" => {
            let o = os()?;
            let (e, c) = {
                let store = lock(&o.store);
                let e = store.email(id).cloned().ok_or("there's no such email")?;
                let c = store.contact(&e.contact_id).cloned().ok_or("that email's contact is gone")?;
                (e, c)
            };
            if e.status == EmailStatus::Sent {
                return Err("that email was sent already".into());
            }
            let app = st.application(&e.app_id);
            let company = if !c.company.is_empty() { Some(c.company.clone()) } else { app.as_ref().and_then(|a| a.report.source.as_ref().and_then(|s| s.company.clone())) };
            let to = format!("{} <{}>", c.name, c.email);
            if kind == "send_email" {
                g.confirm = match &company {
                    Some(co) => format!("Send this email to {} at {}", one_line(&c.name, 80), one_line(co, 80)),
                    None => format!("Send this email to {}", one_line(&c.name, 80)),
                };
                g.button = "Send email";
                let attach = if e.attach_pdf { format!("Your resume for {} (PDF)", app.as_ref().map(|a| one_line(&a.job, 80)).unwrap_or_else(|| "this application".into())) } else { "None".into() };
                let mut fields = vec![field("To", to), field("From", "Your Gmail")];
                fields.push(field("Subject", e.subject.clone()));
                fields.push(field("Attachment", attach));
                if e.in_reply_to.is_some() {
                    fields.push(field("Thread", "A reply in your earlier conversation"));
                }
                fields.push(field("Content", "Your Outreach draft, as it is now"));
                g.preview = preview(fields, Some(e.body.clone()));
                // The attached resume's content is part of what is sent (final-lows): a rebuild
                // since the card makes it stale.
                let pdf = if e.attach_pdf {
                    let path = st.pdf_path(&e.app_id).map_err(|_| "that email attaches the resume, but its PDF isn't built: rebuild it in Resumes first")?;
                    Some(std::fs::read(path).map_err(|_| "that email attaches the resume, but its PDF can't be read: rebuild it in Resumes first")?)
                } else {
                    None
                };
                g.version = json!(crate::outreach::send_digest(&e, &c, pdf.as_deref()));
            } else {
                g.confirm = format!("Delete the draft to {}", one_line(&c.name, 80));
                g.button = "Delete draft";
                g.preview = preview(vec![field("To", to), field("Subject", e.subject.clone())], Some(e.body.clone()));
                g.version = json!(crate::gate_versions::draft(&e));
            }
        }
        "send_letter" | "approve_letter" | "delete_letter" => {
            let o = os()?;
            let (l, r) = {
                let lor = lock(&o.lor);
                let l = lor.letter(id).cloned().ok_or("there's no such letter")?;
                let r = lor.recommender(&l.recommender_id).cloned().ok_or("that letter's recommender is gone")?;
                (l, r)
            };
            g.version = json!(l.updated_ms);
            g.before_ms = l.approved_ms;
            let status = format!("{:?}", l.status).replace("SentForReview", "Sent for review");
            match kind {
                "send_letter" => {
                    if !lock(&o.settings).has_secret {
                        return Err("Gmail isn't connected; a letter is sent from your Gmail".into());
                    }
                    let candidate = o.cfg.paths.load().map(|x| x.0.basics.name).unwrap_or_default();
                    g.confirm = format!("Send letter to {} for review", one_line(&r.name, 80));
                    g.button = "Send letter";
                    g.date = Some(crate::lor_api::date_today());
                    g.before_ms = l.sent_for_review_ms;
                    // What the route checks under its send lock: the text and who it goes to.
                    g.version = json!(crate::lor::Lor::send_digest(&l, &r));
                    g.preview = preview(
                        vec![field("To", format!("{} <{}>", r.name, r.email)), field("Subject", format!("Draft recommendation letter for {candidate}: for your review")), field("Attachment", "The letter (PDF, marked DRAFT)")],
                        Some(l.body.clone()),
                    );
                }
                "approve_letter" => {
                    if l.status == crate::lor::LetterStatus::Approved {
                        return Err("that letter is approved already".into());
                    }
                    g.confirm = format!("Approve letter for {}", one_line(&r.name, 80));
                    g.button = "Approve letter";
                    g.preview = preview(vec![field("Recommender", format!("{}, {} at {}", r.name, r.title, r.org)), field("Addressed", l.addressee.clone()), field("Now", status), field("Confirms", "Your recommender reviewed and approved this exact text")], Some(l.body.clone()));
                }
                _ => {
                    g.confirm = format!("Delete the letter from {}", one_line(&r.name, 80));
                    g.button = "Delete letter";
                    g.preview = preview(vec![field("Recommender", r.name.clone()), field("Addressed", l.addressee.clone()), field("Status", status)], Some(l.body.chars().take(800).collect()));
                }
            }
        }
        "approve_document" => {
            let d = crate::generate_api::document(st, id).ok_or("there's no such document")?;
            if d.status == crate::generate::document::DocStatus::Approved {
                return Err("that document is approved already".into());
            }
            g.confirm = format!("Approve {} for {}", d.kind.label().to_lowercase(), one_line(&d.job, 80));
            g.button = "Approve document";
            g.version = json!(d.updated_ms);
            g.before_ms = d.approved_ms;
            g.preview = preview(vec![field("Document", d.kind.label()), field("For", d.job.clone()), field("Confirms", "You reviewed this exact text")], Some(d.body.clone()));
        }
        "submit_application" | "mark_applied" => {
            let app = st.application(id).ok_or("there's no such application")?;
            let a = st.apply().ok_or("Auto-apply isn't on in this app: there's no auto-apply form to submit")?;
            let snap = a.current().filter(|s| s.app_id == id).ok_or_else(|| format!("there's no auto-apply session for {}: start auto-apply first", one_line(&app.job, 80)))?;
            g.sid = Some(snap.session_id.clone());
            let company = if snap.company.is_empty() { app.job.clone() } else { snap.company.clone() };
            if kind == "submit_application" {
                use crate::apply::state::St;
                if !matches!(snap.state, St::Review | St::NeedsInput) || !snap.can_submit {
                    return Err(format!("the auto-apply form for {} can't be submitted now ({}); finish it on its card in Resumes", one_line(&company, 80), snap.submit_label));
                }
                g.confirm = format!("Submit application to {}", one_line(&company, 80));
                g.button = "Submit application";
                g.version = json!(snap.review_rev);
                let mut fields: Vec<Value> = snap.fields.iter().map(|f| field(&f.label, f.value.clone())).collect();
                fields.insert(0, field("Site", snap.target_host.clone()));
                fields.push(field("Resume", snap.documents.resume.file.clone()));
                g.preview = preview(fields, None);
            } else {
                if !snap.result.as_ref().is_some_and(|r| r.needs_mark_applied && !r.applied) {
                    return Err(format!("auto-apply for {} isn't waiting for you to mark it applied", one_line(&company, 80)));
                }
                g.confirm = format!("Mark {} as applied", one_line(&app.job, 80));
                g.button = "Mark applied";
                g.version = json!(format!("{:?}", snap.state));
                g.preview = preview(vec![field("Application", app.job.clone()), field("At", company), field("Confirms", "You sent it in the browser yourself")], None);
            }
        }
        "delete_application" => {
            let a = st.application(id).ok_or("there's no such resume")?;
            g.confirm = format!("Delete role {}", one_line(&a.job, 80));
            g.button = "Delete resume";
            g.version = json!(crate::gate_versions::application(&a));
            g.preview = preview(vec![field("Resume", a.job.clone()), field("Status", a.status.as_str()), field("Removes", "The resume, its PDF link, notes and tracking")], None);
        }
        "delete_contact" => {
            let o = os()?;
            let c = lock(&o.store).contact(id).cloned().ok_or("there's no such contact")?;
            let job = st.application(&c.app_id).map(|a| a.job).unwrap_or_default();
            g.confirm = format!("Delete contact {}", one_line(&c.name, 80));
            g.button = "Delete contact";
            g.version = json!(crate::gate_versions::contact(&c));
            g.preview = preview(vec![field("Contact", format!("{} <{}>", c.name, c.email)), field("Role", c.role.clone()), field("For", job)], None);
        }
        "delete_recommender" => {
            let o = os()?;
            let (r, n) = {
                let lor = lock(&o.lor);
                let r = lor.recommender(id).cloned().ok_or("there's no such recommender")?;
                let n = lor.letters().iter().filter(|l| l.recommender_id == r.id).count();
                (r, n)
            };
            g.confirm = format!("Delete recommender {}", one_line(&r.name, 80));
            g.button = "Delete recommender";
            g.version = json!(crate::gate_versions::recommender(&r, n));
            g.preview = preview(vec![field("Recommender", format!("{} <{}>", r.name, r.email)), field("Letters deleted with them", n.to_string())], None);
        }
        "confirm_move" => {
            let n: i64 = id.strip_prefix("gm-").unwrap_or(id).parse().map_err(|_| "give the email's item id from tracking.list")?;
            let r = st.store().with(|db| db.app_mail().get(n)).map_err(|e| format!("{e:#}"))?.ok_or("there's no such application email")?;
            if r.state != "suggested" {
                return Err("that email has no move waiting (see tracking.list)".into());
            }
            let to = r.to_status.as_deref().and_then(|s| s.parse::<crate::tracker::Status>().ok()).ok_or("that email has no move waiting")?;
            let app = r.app_id.as_deref().and_then(|a| st.application(a)).ok_or("that email's mission is gone")?;
            if !crate::mail::tracking::may_confirm(to, app.status) {
                return Err(format!("{} is {} now; moves only go forward", one_line(&app.job, 80), app.status.as_str()));
            }
            g.intent = if to == crate::tracker::Status::Rejected { Intent::Danger } else { Intent::Success };
            g.confirm = format!("Move {} to {}", one_line(&app.job, 80), to.as_str());
            g.button = if to == crate::tracker::Status::Rejected { "Move to rejected" } else if to == crate::tracker::Status::Offer { "Move to offer" } else { "Move" };
            g.version = json!(r.updated_ms);
            let mut fields = vec![field("Mission", app.job.clone()), field("Now", app.status.as_str()), field("Moves to", to.as_str()), field("Email", r.subject.clone()), field("From", r.from_domain.clone()), field("Received", crate::mail::tracking::ymd(r.received_ms))];
            if !r.cues.is_empty() {
                fields.push(field("Evidence", r.cues.join(", ")));
            }
            g.preview = preview(fields, (!r.snippet.is_empty()).then(|| r.snippet.clone()));
        }
        "assign_email" => {
            let n: i64 = id.strip_prefix("gm-").unwrap_or(id).parse().map_err(|_| "give the email's item id from tracking.list")?;
            let r = st.store().with(|db| db.app_mail().get(n)).map_err(|e| format!("{e:#}"))?.ok_or("there's no such application email")?;
            if r.state != "unmatched" {
                return Err("that email no longer needs you (see tracking.list)".into());
            }
            let app_id = r.ai_app_id.clone().filter(|_| r.ai_state.as_deref() == Some("suggested")).ok_or("that email has no suggested mission; ask the user which mission it is")?;
            let app = st.application(&app_id).filter(|a| a.status != crate::tracker::Status::Archived).ok_or("that email's suggested mission is gone or archived")?;
            let kind = crate::mail::tracking::MailKind::parse(&r.kind).unwrap_or(crate::mail::tracking::MailKind::Other);
            let what = match kind {
                crate::mail::tracking::MailKind::Ack => "a confirmation",
                crate::mail::tracking::MailKind::Interview => "an interview",
                crate::mail::tracking::MailKind::Assessment => "a next step",
                crate::mail::tracking::MailKind::Rejection => "a rejection",
                crate::mail::tracking::MailKind::Offer => "an offer",
                crate::mail::tracking::MailKind::Other => "just info",
            };
            g.confirm = format!("Add this email to {} as {what}", one_line(&app.job, 80));
            g.button = "Add";
            g.version = json!(r.updated_ms);
            g.sid = Some(app.id.clone());
            g.date = Some(kind.as_str().to_string());
            let mut fields = vec![field("Email", r.subject.clone()), field("From", r.from_domain.clone()), field("Received", crate::mail::tracking::ymd(r.received_ms)), field("Mission", app.job.clone()), field("As", what)];
            if !r.ai_reason.is_empty() {
                fields.push(field("Claude", r.ai_reason.clone()));
            }
            g.preview = preview(fields, (!r.snippet.is_empty()).then(|| r.snippet.clone()));
        }
        "delete_saved_search" => {
            let sid: i64 = id.parse().map_err(|_| "give the saved search's id")?;
            let s = st.store().with(|db| db.scheduler().get(sid)).map_err(|e| format!("{e:#}"))?.ok_or("there's no such saved search")?;
            g.confirm = format!("Delete saved search \"{}\"", one_line(&s.query.q, 80));
            g.button = "Delete saved search";
            g.version = json!(crate::gate_versions::saved_search(&s));
            g.preview = preview(vec![field("Search", s.query.q.clone()), field("Location", s.query.location.clone().unwrap_or_else(|| "Anywhere".into())), field("Runs", format!("every {} h, notifies at {}+", s.interval_hours, s.min_score))], None);
        }
        _ => return Err("not something the assistant can offer".into()),
    }
    Ok(g)
}

/// The gate as the data is now, refused when what the card showed changed.
pub(super) fn current(st: &AppState, name: &str, g: &Gate) -> Result<Gate, String> {
    let now = build(st, name, &g.id).map_err(|e| format!("This can't be done now: {e}. Nothing happened; ask again."))?;
    if now.version != g.version || now.sid != g.sid || now.preview != g.preview {
        return Err(changed(g.kind));
    }
    Ok(Gate { web_note: g.web_note.clone(), ..now })
}

fn changed(kind: &str) -> String {
    match kind {
        "send_email" => "This email changed since the card was made. Nothing was sent; ask again.".into(),
        "send_letter" => "This letter changed since the card was made. Nothing was sent; ask again.".into(),
        "submit_application" => "The application form changed since the card was made. Nothing was submitted; ask again.".into(),
        k if k.starts_with("approve") => "This text changed since the card was made. Nothing was approved; ask again.".into(),
        _ => "This item changed since the card was made. Nothing happened; ask again.".into(),
    }
}

/// Whether the endpoint's effect is on the data (gate-done).
pub(super) fn happened(st: &AppState, g: &Gate) -> bool {
    let o = crate::outreach_api::os(st).ok();
    match g.kind {
        "send_email" => o.is_some_and(|o| lock(&o.store).email(&g.id).is_some_and(|e| e.status == EmailStatus::Sent)),
        "delete_draft" => o.is_some_and(|o| lock(&o.store).email(&g.id).is_none()),
        "send_letter" => o.is_some_and(|o| lock(&o.lor).letter(&g.id).is_some_and(|l| l.sent_for_review_ms.is_some() && l.sent_for_review_ms != g.before_ms)),
        // The approval this click made: approved now, and not at the same moment as before.
        "approve_letter" => o.is_some_and(|o| lock(&o.lor).letter(&g.id).is_some_and(|l| l.status == crate::lor::LetterStatus::Approved && l.approved_ms != g.before_ms)),
        "delete_letter" => o.is_some_and(|o| lock(&o.lor).letter(&g.id).is_none()),
        "delete_recommender" => o.is_some_and(|o| lock(&o.lor).recommender(&g.id).is_none()),
        "delete_contact" => o.is_some_and(|o| lock(&o.store).contact(&g.id).is_none()),
        "approve_document" => crate::generate_api::document(st, &g.id).is_some_and(|d| d.status == crate::generate::document::DocStatus::Approved && d.approved_ms != g.before_ms),
        "delete_application" => st.application(&g.id).is_none(),
        "submit_application" => {
            use crate::apply::state::St;
            match (st.apply(), &g.sid) {
                (Some(a), Some(sid)) => a.get(sid).is_ok_and(|s| matches!(s.state, St::Submitting | St::Submitted) || s.handoff.as_ref().is_some_and(|h| h.submit_clicked)),
                _ => false,
            }
        }
        // This session's own Mark as Applied, not a status changed elsewhere.
        "mark_applied" => match (st.apply(), &g.sid) {
            (Some(a), Some(sid)) => a.get(sid).is_ok_and(|s| s.result.as_ref().is_some_and(|r| r.applied)),
            _ => false,
        },
        "delete_saved_search" => g.id.parse::<i64>().ok().is_some_and(|id| st.store().with(|db| db.scheduler().get(id)).ok().flatten().is_none()),
        "assign_email" => g.id.strip_prefix("gm-").unwrap_or(&g.id).parse::<i64>().ok().is_some_and(|n| st.store().with(|db| db.app_mail().get(n)).ok().flatten().is_some_and(|r| r.state != "unmatched" && r.app_id.is_some() && r.app_id == g.sid)),
        "confirm_move" => g.id.strip_prefix("gm-").unwrap_or(&g.id).parse::<i64>().ok().is_some_and(|n| st.store().with(|db| db.app_mail().get(n)).ok().flatten().is_some_and(|r| r.state == "confirmed")),
        _ => false,
    }
}

/// What an applied gated card says.
pub(super) fn done_text(g: &Gate) -> &'static str {
    match g.kind {
        "send_email" | "send_letter" => "Sent by your click.",
        "approve_letter" | "approve_document" => "Approved by your click.",
        "submit_application" => "Submitted by your click: follow it on its auto-apply card.",
        "mark_applied" => "Marked applied by your click.",
        "confirm_move" => "Moved by your click.",
        "assign_email" => "Added by your click.",
        _ => "Deleted by your click.",
    }
}

/// The status word of an applied gated card.
pub(super) fn status_word(g: &Gate) -> &'static str {
    match g.kind {
        "send_email" | "send_letter" => "Sent",
        "approve_letter" | "approve_document" => "Approved",
        "submit_application" => "Submitted",
        "mark_applied" => "Marked applied",
        "confirm_move" => "Moved",
        "assign_email" => "Added",
        _ => "Deleted",
    }
}

/// Where Go to item leads (an applied delete is "removed").
pub(super) fn goto(g: &Gate, applied: bool) -> Value {
    let deleted = applied && g.intent == Intent::Danger;
    let mut v = match g.kind {
        "send_email" | "delete_draft" => json!({ "kind": "email", "id": g.id }),
        "send_letter" | "approve_letter" | "delete_letter" => json!({ "kind": "letter", "id": g.id }),
        "approve_document" => json!({ "kind": "document", "id": g.id }),
        "submit_application" | "mark_applied" | "delete_application" => json!({ "kind": "mission", "id": g.id }),
        "delete_contact" => json!({ "kind": "contact", "id": g.id }),
        "delete_recommender" => json!({ "kind": "recommender", "id": g.id }),
        "delete_saved_search" => json!({ "kind": "saved_search", "id": g.id }),
        _ => return Value::Null,
    };
    if deleted {
        v["removed"] = json!(true);
    }
    v
}

pub(super) fn audit(st: &AppState, g: &Gate, session: &str) {
    crate::privacy_api::audit_after(st, crate::store::audit::AuditKind::ProfileEdit, g.audit_line(), Some(session));
}

/// The area a gated card belongs to (the stages that reload after it).
pub(super) fn area(name: &str) -> Option<&'static str> {
    Some(match name {
        "outreach.send_email" | "outreach.delete_draft" | "contact.delete" => "outreach",
        "letter.send_for_review" | "letter.approve" | "letter.delete" | "recommender.delete" => "letters",
        "document.approve" => "documents",
        "apply.submit" | "apply.mark_applied" | "application.delete" => "missions",
        "saved_search.delete" => "jobs",
        "tracking.confirm_move" | "tracking.assign" => "missions",
        _ => return None,
    })
}
