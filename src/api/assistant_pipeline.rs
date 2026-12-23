//! The assistant's Pipeline, Outreach and Inbox actions (add-assistant tasks 6.4, D16), kept apart
//! from the shared registry in `assistant_api` so each area's actions live in their own file.
//!
//! - `application.add_note`: append one dated note to an application's notes (never overwrites).
//! - `outreach.draft_email`: save an email DRAFT to one contact, as a normal Outreach draft. The
//!   text is the Outreach composer's, or Claude's guarded like the polish (D16). The assistant can
//!   never send: the user opens Outreach, reviews the draft and clicks Send (with its confirm).
//! - `contact.update`: a contact's name, company and role. Never the address (a different address
//!   is a different contact) and never its application.
//!
//! Read tools (D5, masked and fenced by the engine; never an address): `pipeline.overview`
//! (stages, follow-ups due, drafts, unread replies), `contacts.list`, `contacts.get`,
//! `outreach.list`, `inbox.list`, `inbox.get`. On Pipeline, Outreach and Inbox the context
//! snapshot names the read tools for the stage and the selected contact, reply or application
//! (never their data: the first round may use the web, D9).
//!
//! Every action follows D6: `prepare` validates on current data and returns the card, the text
//! the guard checks and the payload; `apply` re-checks its target and writes; `undo` restores only
//! while the written value is still there (a text check). Each write and undo is audited, never
//! with the text itself.

use super::{internal, one_line, stale, AsResult};
use crate::ai::assistant::{Card, GuardItem, RawAction};
use crate::server::AppState;
use crate::store::audit::AuditKind;
use crate::outreach::{EmailKind, EmailStatus};
use crate::server::lock;
use crate::tracker::valid_id;
use serde_json::{json, Value};

/// Longest note the assistant adds (characters).
pub const NOTE_CHARS: usize = 1_000;
/// Longest notes field (bytes), as `PATCH /api/applications/{id}` allows.
pub const NOTES_MAX: usize = 10_000;
/// Longest subject and body Claude may write (characters), as Outreach allows.
pub const SUBJECT_CHARS: usize = 200;
pub const BODY_CHARS: usize = 5_000;
/// What an applied draft card says (the user sends it, never the assistant).
pub const DRAFT_DONE: &str = "Draft saved, open Outreach to review and send";

/// A prepared action: its card, the text the guard checks, and what apply needs.
type Prepared = Result<(Card, Vec<GuardItem>, PipePayload), String>;

#[derive(Clone, Debug)]
pub(super) enum PipePayload {
    AddNote { id: String, job: String, line: String },
    /// `name`: the contact's name when prepared (the fingerprint); `claude`: Claude wrote the text.
    DraftEmail { contact_id: String, app_id: String, name: String, kind: EmailKind, subject: String, body: String, claude: bool },
    /// (name, company, role) before and after: `before` is the version check, `after` undo's.
    ContactUpdate { id: String, before: ContactFields, after: ContactFields },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ContactFields {
    name: String,
    company: String,
    role: String,
}

impl ContactFields {
    fn of(c: &crate::outreach::Contact) -> Self {
        ContactFields { name: c.name.clone(), company: c.company.clone(), role: c.role.clone() }
    }

    /// "Sam Rivera · Recruiter · Demo Labs" (empty parts left out).
    fn line(&self) -> String {
        [&self.name, &self.role, &self.company].iter().filter(|s| !s.is_empty()).map(|s| one_line(s, 120)).collect::<Vec<_>>().join(" · ")
    }
}

#[derive(Clone, Debug)]
pub(super) enum PipeApplied {
    AddNote { previous: String, written: String },
    DraftEmail { email_id: String, subject: String, body: String },
    ContactUpdate,
}

/// The area a card belongs to (the panel refreshes that area after an accept).
pub(super) fn area(name: &str) -> Option<&'static str> {
    match name {
        "application.add_note" => Some("pipeline"),
        "outreach.draft_email" | "contact.update" => Some("outreach"),
        _ => None,
    }
}

// ------------------------------------------------------------------ read tools

const DAY_MS: u64 = 86_400_000;

fn date(ms: u64) -> String {
    crate::matching::rerank::civil_date((ms / DAY_MS) as i64)
}

fn ago(now: u64, ms: u64) -> String {
    match now.saturating_sub(ms) / DAY_MS {
        0 => "today".into(),
        1 => "1 day ago".into(),
        n => format!("{n} days ago"),
    }
}

fn status_name(s: crate::tracker::Status) -> &'static str {
    match s {
        crate::tracker::Status::Generated => "built",
        other => other.as_str(),
    }
}

fn label(l: crate::sentiment::Label) -> String {
    serde_json::to_value(l).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default().replace('_', " ")
}

/// Everything the read tools look at, copied out of the locks (applications first, then Outreach).
struct View {
    now: u64,
    follow_up_days: u64,
    daily_cap: usize,
    apps: Vec<crate::tracker::Application>,
    contacts: Vec<crate::outreach::Contact>,
    emails: Vec<crate::outreach::Email>,
    replies: Vec<crate::outreach::Reply>,
    due: Vec<String>,
    sent_today: usize,
}

impl View {
    fn load(st: &AppState) -> Result<Self, String> {
        let apps = st.tracker().list().to_vec();
        let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
        let (follow_up_days, daily_cap) = {
            let s = lock(&o.settings);
            (s.follow_up_days, s.daily_cap)
        };
        let now = crate::tracker::now_ms();
        let store = lock(&o.store);
        let mut emails = store.emails().to_vec();
        emails.sort_by_key(|e| std::cmp::Reverse(e.sent_ms.unwrap_or(e.created_ms)));
        Ok(View {
            now,
            follow_up_days,
            daily_cap,
            apps,
            contacts: store.contacts().to_vec(),
            emails,
            replies: store.replies().into_iter().cloned().collect(),
            due: store.due_follow_ups(now, follow_up_days).into_iter().map(|e| e.id.clone()).collect(),
            sent_today: store.sent_in_last_day(now),
        })
    }

    fn job(&self, app_id: &str) -> String {
        self.apps.iter().find(|a| a.id == app_id).map(|a| one_line(&a.job, 80)).unwrap_or_else(|| "a removed application".into())
    }

    fn name(&self, contact_id: &str) -> String {
        self.contacts.iter().find(|c| c.id == contact_id).map(|c| one_line(&c.name, 80)).unwrap_or_else(|| "a removed contact".into())
    }

    fn kind(k: EmailKind) -> &'static str {
        match k {
            EmailKind::Initial => "initial email",
            EmailKind::FollowUp => "follow-up",
        }
    }

    /// One line per contact: who, where, for which application, and how the conversation stands.
    fn contact_line(&self, c: &crate::outreach::Contact) -> String {
        let company = self.apps.iter().find(|a| a.id == c.app_id).and_then(|a| a.report.source.as_ref().and_then(|s| s.company.clone())).unwrap_or_default();
        let at = if !c.company.is_empty() { c.company.clone() } else { company };
        let sent: Vec<&crate::outreach::Email> = self.emails.iter().filter(|e| e.contact_id == c.id && e.status == EmailStatus::Sent).collect();
        let drafts = self.emails.iter().filter(|e| e.contact_id == c.id && e.status != EmailStatus::Sent).count();
        let replies: Vec<&crate::outreach::Reply> = self.replies.iter().filter(|r| r.contact_id == c.id).collect();
        let mut s = format!("{}: {}, {}", c.id, one_line(&c.name, 80), if c.role.is_empty() { "contact" } else { &c.role });
        if !at.is_empty() {
            s += &format!(" at {}", one_line(&at, 80));
        }
        s += &format!(" — for {} (application {})", self.job(&c.app_id), c.app_id);
        s += &format!("; emails: {} sent", sent.len());
        if let Some(t) = sent.first().and_then(|e| e.sent_ms) {
            s += &format!(" (last {} {}, {})", Self::kind(sent[0].kind), date(t), ago(self.now, t));
        }
        if drafts > 0 {
            s += &format!(", {drafts} not sent");
        }
        s += &format!("; replies: {}", replies.len());
        if let Some(r) = replies.first() {
            s += &format!(" (last {}, {})", date(r.received_ms), label(r.sentiment.label));
        }
        if self.due.iter().any(|d| self.emails.iter().any(|e| &e.id == d && e.contact_id == c.id)) {
            s += "; FOLLOW-UP DUE";
        }
        s
    }

    fn email_line(&self, e: &crate::outreach::Email) -> String {
        let when = match e.sent_ms {
            Some(t) => format!("sent {} ({})", date(t), ago(self.now, t)),
            None => format!("{} since {}", if e.status == EmailStatus::Failed { "failed" } else { "draft" }, date(e.created_ms)),
        };
        format!("{}: {} to {} for {}: \"{}\", {when}", e.id, Self::kind(e.kind), self.name(&e.contact_id), self.job(&e.app_id), one_line(&e.subject, 160))
    }

    fn reply_line(&self, r: &crate::outreach::Reply, snippet: usize) -> String {
        format!(
            "{}: from {} for {}, {} ({}), {}, {}: \"{}\" — {}",
            r.id,
            self.name(&r.contact_id),
            self.job(&r.app_id),
            date(r.received_ms),
            ago(self.now, r.received_ms),
            label(r.sentiment.label),
            if r.seen { "read" } else { "unread" },
            one_line(&r.subject, 160),
            one_line(&r.snippet, snippet)
        )
    }

    fn overview(&self) -> String {
        let mut s = format!("Today: {}. A follow-up is due {} days after an email that got no reply.\n", date(self.now), self.follow_up_days);
        s += "Applications by stage:\n";
        let mut apps: Vec<&crate::tracker::Application> = self.apps.iter().filter(|a| a.status != crate::tracker::Status::Archived).collect();
        apps.sort_by_key(|a| (a.status as u8, std::cmp::Reverse(a.updated_ms)));
        for a in apps.iter().take(40) {
            s += &format!("- {}: {} [{}], last change {}", status_name(a.status), one_line(&a.job, 80), a.id, ago(self.now, a.updated_ms));
            if let Some(n) = a.notes.lines().rev().find(|l| !l.trim().is_empty()) {
                s += &format!("; latest note: {}", one_line(n, 120));
            }
            s += "\n";
        }
        if apps.is_empty() {
            s += "- none\n";
        }
        s += "Follow-ups due:\n";
        let due: Vec<&crate::outreach::Email> = self.emails.iter().filter(|e| self.due.contains(&e.id)).collect();
        for e in &due {
            let role = self.contacts.iter().find(|c| c.id == e.contact_id).map(|c| c.role.clone()).filter(|r| !r.is_empty()).unwrap_or_else(|| "contact".into());
            let t = e.sent_ms.unwrap_or(e.created_ms);
            s += &format!("- {} ({role}) for {}: first email sent {} ({}), no reply since. Contact {}.\n", self.name(&e.contact_id), self.job(&e.app_id), date(t), ago(self.now, t), e.contact_id);
        }
        if due.is_empty() {
            s += "- none\n";
        }
        let drafts: Vec<&crate::outreach::Email> = self.emails.iter().filter(|e| e.status != EmailStatus::Sent).collect();
        if !drafts.is_empty() {
            s += "Drafts not sent (the user sends them in Outreach):\n";
            for e in drafts.iter().take(20) {
                s += &format!("- {}\n", self.email_line(e));
            }
        }
        let unread: Vec<&crate::outreach::Reply> = self.replies.iter().filter(|r| !r.seen).collect();
        s += "Unread replies:\n";
        for r in unread.iter().take(20) {
            s += &format!("- {}\n", self.reply_line(r, 160));
        }
        if unread.is_empty() {
            s += "- none\n";
        }
        let waiting: Vec<&crate::outreach::Email> = self
            .emails
            .iter()
            .filter(|e| e.status == EmailStatus::Sent && e.kind == EmailKind::Initial && !self.due.contains(&e.id))
            .filter(|e| !self.replies.iter().any(|r| r.contact_id == e.contact_id && r.received_ms >= e.sent_ms.unwrap_or(0)))
            .collect();
        if !waiting.is_empty() {
            s += "Waiting for a reply (not due yet):\n";
            for e in waiting.iter().take(20) {
                let t = e.sent_ms.unwrap_or(e.created_ms);
                s += &format!("- {} for {}: sent {} ({})\n", self.name(&e.contact_id), self.job(&e.app_id), date(t), ago(self.now, t));
            }
        }
        s += &format!("Sent in the last 24 hours: {} of {}.\n", self.sent_today, self.daily_cap);
        s
    }
}

/// Run a read tool of this module, or None when the name isn't one of them.
pub(super) fn read_tool(st: &AppState, name: &str, args: &Value) -> Option<Result<String, String>> {
    let id = || args["id"].as_str().filter(|i| valid_id(i)).map(str::to_string).ok_or_else(|| "give an id".to_string());
    let run = |f: &dyn Fn(&View) -> Result<String, String>| View::load(st).and_then(|v| f(&v));
    Some(match name {
        "pipeline.overview" => run(&|v| Ok(v.overview())),
        "contacts.list" => run(&|v| {
            let lines: Vec<String> = v.contacts.iter().map(|c| v.contact_line(c)).collect();
            Ok(if lines.is_empty() { "No contacts yet.".into() } else { lines.join("\n") })
        }),
        "contacts.get" => id().and_then(|id| {
            run(&|v| {
                let c = v.contacts.iter().find(|c| c.id == id).ok_or("there's no such contact")?;
                let mut s = format!("{}\nEmails:\n", v.contact_line(c));
                for e in v.emails.iter().filter(|e| e.contact_id == c.id).take(10) {
                    s += &format!("- {}\n  {}\n", v.email_line(e), one_line(&e.body, 600));
                }
                s += "Replies:\n";
                for r in v.replies.iter().filter(|r| r.contact_id == c.id).take(10) {
                    s += &format!("- {}\n", v.reply_line(r, 500));
                }
                Ok(s)
            })
        }),
        "outreach.list" => run(&|v| {
            let mut s = format!("Sent in the last 24 hours: {} of {}.\n", v.sent_today, v.daily_cap);
            for e in v.emails.iter().take(40) {
                s += &format!("{}\n", v.email_line(e));
            }
            if v.emails.is_empty() {
                s += "No emails yet.\n";
            }
            Ok(s)
        }),
        "inbox.list" => run(&|v| {
            let lines: Vec<String> = v.replies.iter().take(30).map(|r| v.reply_line(r, 300)).collect();
            Ok(if lines.is_empty() { "No replies yet.".into() } else { lines.join("\n") })
        }),
        // track-applications-from-gmail: the listed application emails, third-party text masked.
        "tracking.list" => crate::tracking_api::items(st).map_err(|_| "Gmail tracking is not available".to_string()).map(|(rows, unread)| {
            let apps: std::collections::HashMap<String, String> = st.tracker().list().iter().map(|a| (a.id.clone(), a.job.clone())).collect();
            let mut s = format!("{unread} unread.\n");
            for r in rows.iter().take(40) {
                let job = r.app_id.as_ref().and_then(|a| apps.get(a)).map_or("no mission".to_string(), |j| one_line(j, 80));
                let moved = match (r.from_status.as_deref(), r.to_status.as_deref()) {
                    (Some(f), Some(t)) => format!(" {f} -> {t}"),
                    _ => String::new(),
                };
                // gmail-ack-flow: an email that needs the user, with Claude's question and pick.
                let ask = if r.state == "unmatched" {
                    let pick = r.ai_app_id.as_ref().filter(|_| r.ai_state.as_deref() == Some("suggested")).and_then(|a| apps.get(a)).map(|j| format!(", suggested mission {}", one_line(j, 80))).unwrap_or_default();
                    let why = if r.ai_reason.is_empty() { String::new() } else { format!(", Claude: \"{}\"", one_line(&crate::mail::tracking::mask_contacts(&r.ai_reason), 160)) };
                    format!(" needs you{pick}{why};")
                } else {
                    String::new()
                };
                s += &format!(
                    "- gm-{}: {} [{}{}] {} (mission {}):{ask} \"{}\" from {} on {}; cues: {}\n",
                    r.id,
                    r.kind,
                    r.state,
                    moved,
                    if r.by_claude { "labelled by Claude" } else { "" },
                    job,
                    one_line(&crate::mail::tracking::mask_contacts(&r.subject), 160),
                    r.from_domain,
                    crate::mail::tracking::ymd(r.received_ms),
                    r.cues.iter().take(5).map(|c| one_line(c, 60)).collect::<Vec<_>>().join(", ")
                );
            }
            if rows.is_empty() {
                s += "No application emails yet.\n";
            }
            s
        }),
        "inbox.get" => id().and_then(|id| {
            run(&|v| {
                let r = v.replies.iter().find(|r| r.id == id).ok_or("there's no such reply")?;
                let mut s = format!("{}\nSentiment cues: {}\n", v.reply_line(r, 500), r.sentiment.cues.iter().take(6).map(|c| one_line(c, 60)).collect::<Vec<_>>().join(", "));
                let answered = v.emails.iter().filter(|e| e.contact_id == r.contact_id && e.sent_ms.is_some_and(|t| t <= r.received_ms)).max_by_key(|e| e.sent_ms);
                if let Some(e) = answered {
                    s += &format!("It answers: {}\n{}\n", v.email_line(e), one_line(&e.body, 1500));
                }
                Ok(s)
            })
        }),
        _ => return None,
    })
}

/// What the context snapshot adds on Pipeline, Outreach and Inbox: which read tools answer
/// about the stage and the selected item. Never the data itself: the first round may search the
/// web, so no app data sits next to it (D9); the model reads the details in a later round.
pub(super) fn snapshot_hints(stage: Option<&str>, item: Option<(&str, &str)>) -> String {
    let mut s = String::new();
    match item {
        Some(("contact", id)) => s += &format!("Details: contacts.get {{\"id\": \"{}\"}} (their emails and replies).\n", id),
        Some(("reply", id)) => s += &format!("Details: inbox.get {{\"id\": \"{}\"}} (the reply and the email it answers).\n", id),
        Some(("application" | "mission", id)) if matches!(stage, Some("pipeline" | "outreach" | "inbox")) => {
            s += &format!("Details: applications.get {{\"id\": \"{id}\"}}; its contacts: contacts.list.\n")
        }
        _ => {}
    }
    if matches!(stage, Some("pipeline" | "outreach" | "inbox")) {
        s += "For follow-ups due, drafts and replies call pipeline.overview; for people (contact ids for outreach actions) call contacts.list.\n";
    }
    s
}

/// The read tool that details a selected item of this module's kinds.
pub(super) fn detail_tool(kind: &str) -> Option<&'static str> {
    match kind {
        "contact" => Some("contacts.get"),
        "reply" => Some("inbox.get"),
        _ => None,
    }
}

fn text_arg(args: &Value, key: &str, max: usize, multiline: bool) -> Result<String, String> {
    let t = args[key].as_str().map(str::trim).unwrap_or_default();
    if t.is_empty() || t.chars().count() > max {
        return Err(format!("{key} must be 1 to {max} characters"));
    }
    if t.chars().any(|c| c.is_control() && !(multiline && (c == '\n' || c == '\t'))) {
        return Err(format!("{key} has control characters"));
    }
    Ok(t.to_string())
}

fn app_id(args: &Value) -> Result<String, String> {
    args["id"].as_str().filter(|i| valid_id(i)).map(str::to_string).ok_or_else(|| "give the application's id".to_string())
}

fn today() -> String {
    crate::matching::rerank::civil_date((crate::tracker::now_ms() / 86_400_000) as i64)
}

/// Prepare an action of this module, or None when the name isn't one of them.
pub(super) fn prepare(st: &AppState, raw: &RawAction) -> Option<Prepared> {
    match raw.name.as_str() {
        "application.add_note" => Some(prepare_note(st, &raw.args)),
        "outreach.draft_email" => Some(prepare_draft(st, &raw.args)),
        "contact.update" => Some(prepare_contact(st, &raw.args)),
        _ => None,
    }
}

fn prepare_note(st: &AppState, args: &Value) -> Prepared {
    let id = app_id(args)?;
    let text = text_arg(args, "text", NOTE_CHARS, true)?;
    let a = st.application(&id).ok_or("there's no such application")?;
    let line = format!("[{}] {text}", today());
    if a.notes.len() + line.len() + 1 > NOTES_MAX {
        return Err("that application's notes are full; tidy them in Resumes first".into());
    }
    if a.notes.contains(&text) {
        return Err("that note is already there".into());
    }
    let card = Card {
        title: format!("Add a note to {}", one_line(&a.job, 80)),
        summary: "Adds a dated line below the application's notes.".into(),
        before: None,
        after: Some(line.clone()),
        destructive: false,
    };
    // The job title and the notes already there may supply names and numbers; new ones must come
    // from the claimed source.
    let items = vec![GuardItem::new(&format!("{}\n{}", a.job, a.notes), &text, None)];
    Ok((card, items, PipePayload::AddNote { id, job: a.job, line }))
}

/// Only these argument keys: an unknown one (`send`, `to`, ...) drops the proposal.
fn only_keys(args: &Value, keys: &[&str]) -> Result<(), String> {
    match args.as_object().and_then(|o| o.keys().find(|k| !keys.contains(&k.as_str()))) {
        Some(k) => Err(format!("{:?} is not something the assistant can set", k.chars().take(20).collect::<String>())),
        None => Ok(()),
    }
}

fn contact_id(args: &Value) -> Result<String, String> {
    args["contact_id"].as_str().filter(|i| valid_id(i)).map(str::to_string).ok_or_else(|| "give the contact's id".to_string())
}

fn draft_kind(args: &Value) -> Result<EmailKind, String> {
    match args["kind"].as_str().unwrap_or("initial") {
        "initial" | "first" => Ok(EmailKind::Initial),
        "follow_up" | "follow-up" | "followup" => Ok(EmailKind::FollowUp),
        k => Err(format!("unknown email kind {:?}", k.chars().take(20).collect::<String>())),
    }
}

fn prepare_draft(st: &AppState, args: &Value) -> Prepared {
    only_keys(args, &["contact_id", "kind", "subject", "body"])?;
    let cid = contact_id(args)?;
    let kind = draft_kind(args)?;
    let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
    let (contact, original) = {
        let store = lock(&o.store);
        let c = store.contact(&cid).cloned().ok_or("there's no such contact")?;
        let original = store
            .emails()
            .iter()
            .filter(|e| e.contact_id == c.id && e.status == EmailStatus::Sent)
            .max_by_key(|e| e.sent_ms)
            .map(|e| e.subject.clone());
        (c, original)
    };
    let app = st.application(&contact.app_id).ok_or("that contact's application is gone")?;
    // The Outreach composer's draft, from the profile and the job: the baseline every word
    // Claude writes is checked against (as the polish is).
    let facts = crate::outreach_api::email_facts(&o.cfg.paths, &app, &contact.name, kind == EmailKind::Initial).map_err(|e| format!("couldn't compose the draft ({e:#})"))?;
    let (subject0, body0) = match kind {
        EmailKind::Initial => crate::compose::draft_initial(&facts),
        EmailKind::FollowUp => crate::compose::draft_follow_up(&facts, original.as_deref().unwrap_or(&facts.role)),
    };
    let (subject, body, claude) = match (args.get("subject").filter(|v| !v.is_null()), args.get("body").filter(|v| !v.is_null())) {
        (None, None) => (subject0.clone(), body0.clone(), false),
        (Some(_), Some(_)) => (text_arg(args, "subject", SUBJECT_CHARS, false)?, text_arg(args, "body", BODY_CHARS, true)?, true),
        _ => return Err("give both a subject and a body, or neither".into()),
    };
    let baseline = format!(
        "{subject0}\n{body0}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
        facts.contact_name,
        contact.role,
        facts.role,
        facts.company.as_deref().unwrap_or_default(),
        facts.sender_name,
        facts.sender_title,
        facts.sender_company,
        facts.top_skills.join(", "),
        facts.sender_links.join("\n"),
    );
    let what = if kind == EmailKind::FollowUp { "a follow-up" } else { "an email" };
    let card = Card {
        title: format!("Draft {what} to {}", one_line(&contact.name, 80)),
        summary: format!("Saves a draft in Outreach for {}. You review it there and click Send yourself: the assistant can't send.", one_line(&app.job, 80)),
        before: None,
        after: Some(format!("Subject: {subject}\n\n{body}")),
        destructive: false,
    };
    let items = vec![GuardItem::new(&baseline, &format!("{subject}\n{body}"), None)];
    Ok((card, items, PipePayload::DraftEmail { contact_id: cid, app_id: app.id, name: contact.name, kind, subject, body, claude }))
}

fn prepare_contact(st: &AppState, args: &Value) -> Prepared {
    if args.get("email").is_some() || args.get("address").is_some() {
        return Err("a contact's address can't be changed here; remove the contact and add the new address yourself".into());
    }
    only_keys(args, &["id", "name", "company", "role"])?;
    let id = args["id"].as_str().filter(|i| valid_id(i)).map(str::to_string).ok_or("give the contact's id")?;
    let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
    let c = lock(&o.store).contact(&id).cloned().ok_or("there's no such contact")?;
    let before = ContactFields::of(&c);
    let field = |key: &str, old: &str, required: bool| -> Result<String, String> {
        match args.get(key).filter(|v| !v.is_null()) {
            None => Ok(old.to_string()),
            Some(v) => {
                let t = v.as_str().ok_or(format!("{key} must be text"))?.trim().to_string();
                if (required && t.is_empty()) || t.chars().count() > 120 || t.chars().any(char::is_control) || t.contains('@') {
                    return Err(format!("{key} must be {} to 120 characters, without an address", if required { 1 } else { 0 }));
                }
                Ok(t)
            }
        }
    };
    let after = ContactFields { name: field("name", &c.name, true)?, company: field("company", &c.company, false)?, role: field("role", &c.role, false)? };
    if after == before {
        return Err("nothing about that contact changes".into());
    }
    // The application's job and company may supply names too (the contact works there).
    let job = st.application(&c.app_id).map(|a| format!("{}\n{}", a.job, a.report.source.as_ref().and_then(|s| s.company.clone()).unwrap_or_default())).unwrap_or_default();
    let items: Vec<GuardItem> = [("name", &before.name, &after.name), ("company", &before.company, &after.company), ("role", &before.role, &after.role)]
        .into_iter()
        .filter(|(_, old, new)| old != new && !new.is_empty())
        .map(|(key, old, new)| GuardItem { before: format!("{old}\n{job}"), after: format!("and {new}"), pool: None, key: key.into() })
        .collect();
    let card = Card {
        title: format!("Update contact: {}", one_line(&c.name, 80)),
        summary: "Changes the contact in Outreach. Their address stays as it is.".into(),
        before: Some(before.line()),
        after: Some(after.line()),
        destructive: false,
    };
    Ok((card, items, PipePayload::ContactUpdate { id, before, after }))
}

/// Refuse the whole accept before anything is written when a target is gone.
pub(super) fn precheck(st: &AppState, p: &PipePayload) -> Result<(), String> {
    match p {
        PipePayload::AddNote { id, job, .. } => match st.application(id) {
            Some(a) if &a.job == job => Ok(()),
            _ => Err("That application is gone. Nothing was changed.".into()),
        },
        PipePayload::DraftEmail { contact_id, app_id, name, .. } => {
            let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
            let same = lock(&o.store).contact(contact_id).is_some_and(|c| &c.app_id == app_id && &c.name == name);
            if !same || st.application(app_id).is_none() {
                return Err("That contact changed or is gone. Nothing was changed.".into());
            }
            Ok(())
        }
        PipePayload::ContactUpdate { id, before, .. } => {
            let o = crate::outreach_api::os(st).map_err(|_| "Outreach is not enabled".to_string())?;
            if lock(&o.store).contact(id).map(ContactFields::of).as_ref() != Some(before) {
                return Err("That contact changed or is gone since. Nothing was changed; ask again.".into());
            }
            Ok(())
        }
    }
}

fn audit(st: &AppState, summary: &str, target: &str) {
    crate::privacy_api::audit_after(st, AuditKind::ProfileEdit, summary, Some(target));
}

pub(super) fn apply(st: &AppState, p: &PipePayload) -> AsResult<PipeApplied> {
    match p {
        PipePayload::AddNote { id, job, line } => {
            let (previous, written) = {
                let mut t = st.tracker();
                let a = t.get(id).filter(|a| &a.job == job).ok_or_else(|| stale("That application is gone. Nothing was changed."))?;
                let previous = a.notes.clone();
                // Appended, never overwritten: a note typed meanwhile is kept.
                let written = if previous.trim().is_empty() { line.clone() } else { format!("{}\n{line}", previous.trim_end()) };
                if written.len() > NOTES_MAX {
                    return Err(stale("That application's notes are full. Nothing was changed."));
                }
                t.set_notes(id, &written).map_err(internal)?;
                (previous, written)
            };
            audit(st, &format!("Assistant: added a note to {}", one_line(job, 80)), id);
            Ok(PipeApplied::AddNote { previous, written })
        }
        PipePayload::DraftEmail { contact_id, app_id, name, kind, subject, body, claude } => {
            precheck(st, p).map_err(stale)?;
            let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
            // Only ever a draft: the same store call as Outreach's own "Draft", never a send.
            let e = {
                let mut store = lock(&o.store);
                if !store.contact(contact_id).is_some_and(|c| &c.app_id == app_id && &c.name == name) {
                    return Err(stale("That contact changed or is gone. Nothing was changed."));
                }
                let e = store.create_draft(app_id, contact_id, *kind, subject, body, *kind == EmailKind::Initial).map_err(|e| stale(e.to_string()))?;
                if *claude {
                    match store.update_draft_with(&e.id, &e.subject, &e.body, Some(true)) {
                        Ok(e) => e,
                        Err(err) => {
                            // Nothing half-made stays behind without an undo.
                            let _ = store.delete_draft(&e.id);
                            return Err(internal(err));
                        }
                    }
                } else {
                    e
                }
            };
            audit(st, "Assistant: drafted an email (not sent)", &e.id);
            Ok(PipeApplied::DraftEmail { email_id: e.id, subject: e.subject, body: e.body })
        }
        PipePayload::ContactUpdate { id, before, after } => {
            let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
            {
                let mut store = lock(&o.store);
                // The version check: the contact is still exactly as the card showed it.
                if store.contact(id).map(ContactFields::of).as_ref() != Some(before) {
                    return Err(stale("That contact changed or is gone since. Nothing was changed; ask again."));
                }
                store.update_contact(id, &after.name, &after.company, &after.role).map_err(|e| stale(e.to_string()))?;
            }
            audit(st, "Assistant: updated a contact", id);
            Ok(PipeApplied::ContactUpdate)
        }
    }
}

pub(super) fn undo(st: &AppState, p: &PipePayload, a: &PipeApplied) -> AsResult<()> {
    match (p, a) {
        (PipePayload::AddNote { id, job, .. }, PipeApplied::AddNote { previous, written }) => {
            {
                let mut t = st.tracker();
                if t.get(id).map(|x| x.notes.as_str()) != Some(written.as_str()) {
                    return Err(stale("The notes changed since. Edit them in Resumes."));
                }
                t.set_notes(id, previous).map_err(internal)?;
            }
            audit(st, &format!("Assistant: removed a note from {}", one_line(job, 80)), id);
            Ok(())
        }
        (PipePayload::DraftEmail { .. }, PipeApplied::DraftEmail { email_id, subject, body }) => {
            let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
            {
                // Outreach holds this while a send is on its way (the draft is still a draft until
                // the mail server answers): never delete what is being sent.
                let _no_send = o.sending.try_lock().map_err(|_| stale("That email is being sent right now; it can't be undone."))?;
                let mut store = lock(&o.store);
                let e = store.email(email_id).cloned().ok_or_else(|| stale("The draft is gone already."))?;
                if e.status == EmailStatus::Sent {
                    return Err(stale("That email was sent; a sent email can't be taken back."));
                }
                if e.status == EmailStatus::Failed {
                    return Err(stale("A send of that email was tried; it stays in Outreach. Delete it there if you don't want it."));
                }
                if &e.subject != subject || &e.body != body {
                    return Err(stale("You edited the draft since. Delete it in Outreach if you don't want it."));
                }
                store.delete_draft(email_id).map_err(|e| stale(e.to_string()))?;
            }
            audit(st, "Assistant: deleted the draft it made", email_id);
            Ok(())
        }
        (PipePayload::ContactUpdate { id, before, after }, PipeApplied::ContactUpdate) => {
            let o = crate::outreach_api::os(st).map_err(|e| internal(e.1))?;
            {
                let mut store = lock(&o.store);
                if store.contact(id).map(ContactFields::of).as_ref() != Some(after) {
                    return Err(stale("That contact changed or is gone since. To change it back, delete it in Outreach and add it again."));
                }
                store.update_contact(id, &before.name, &before.company, &before.role).map_err(|e| stale(e.to_string()))?;
            }
            audit(st, "Assistant: undid a contact update", id);
            Ok(())
        }
        _ => Err(super::err(axum::http::StatusCode::CONFLICT, "nothing_to_undo", "That suggestion wasn't applied.")),
    }
}

/// What an applied card shows besides its status: a draft links to itself in Outreach.
pub(super) fn applied_json(_p: &PipePayload, a: &PipeApplied, v: &mut Value) {
    if let PipeApplied::DraftEmail { email_id, .. } = a {
        v["done"] = json!(DRAFT_DONE);
        v["link"] = json!(format!("#/outreach/email/{email_id}"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn text_arguments_are_bounded_and_clean() {
        assert_eq!(text_arg(&json!({ "text": "  Call went well  " }), "text", 20, false).unwrap(), "Call went well");
        assert!(text_arg(&json!({ "text": "" }), "text", 20, false).is_err());
        assert!(text_arg(&json!({}), "text", 20, false).is_err());
        assert!(text_arg(&json!({ "text": "x".repeat(21) }), "text", 20, false).is_err());
        assert!(text_arg(&json!({ "text": "a\u{7}b" }), "text", 20, true).is_err());
        assert!(text_arg(&json!({ "text": "a\nb" }), "text", 20, false).is_err());
        assert_eq!(text_arg(&json!({ "text": "a\nb" }), "text", 20, true).unwrap(), "a\nb");
    }

    #[test]
    fn stored_ids_are_never_read_as_phones() {
        // One id approach (D5): the model sees and sends the stored id; the masker exempts its shape.
        for id in ["c-1796678999013-1", "e-1796678999013-12", "r-1700000000000-3"] {
            assert!(!crate::ai::improve::has_contact(id), "{id}");
            assert!(valid_id(id), "{id}");
        }
    }

    #[test]
    fn every_action_here_has_an_area_and_a_registry_entry() {
        for name in ["application.add_note", "outreach.draft_email", "contact.update"] {
            assert!(area(name).is_some(), "{name}");
            assert!(crate::ai::assistant::action_def(name).is_some(), "{name}");
            assert!(!crate::ai::assistant::is_forbidden(name), "{name}");
        }
    }
}
