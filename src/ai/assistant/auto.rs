//! Auto-accept (add-assistant-auto-accept AA2-AA5): which cards the server may accept by itself.
//!
//! A pure function of a card's facts, so the rules are one table (design AA3) and can be tested
//! without a server. The server reads the setting and the facts; the client never decides.

/// Most cards one turn may auto-accept (a backstop: a turn has at most `MAX_ACTIONS`).
pub const MAX_AUTO_PER_TURN: usize = 20;
/// Most cards auto-accepted per UTC day (`RESUME_ASSISTANT_AUTO_DAILY_CAP` for tests).
/// 0 means unlimited: the user's own Claude account; the per-turn cap still stops a runaway turn.
pub const AUTO_DAILY_CAP: u32 = 0;

/// What the server knows about one prepared card when it decides.
#[derive(Clone, Debug, Default)]
pub struct Facts<'a> {
    pub name: &'a str,
    /// A send, submit, approval, mark-applied or delete (assistant-full-coverage C3): only the
    /// user's own click on the card runs it, never Auto-accept.
    pub user_gated: bool,
    pub destructive: bool,
    /// Accepted only on its own (a listing or a company).
    pub alone: bool,
    pub blocked: bool,
    /// Why it is stale, if it is.
    pub stale: Option<&'a str>,
    /// The kind of the target an open editor holds with unsaved edits ("letter", "document", …).
    pub held: Option<&'a str>,
    /// Another preferences change of this turn comes first.
    pub second_prefs: bool,
    /// The turn searched the web or read a page, or the card cites one: untrusted text was in
    /// play, so a person checks it (review round 1: prompt injection).
    pub web: bool,
    /// The turn read third-party text from the app's data (a reply, a job listing): a person
    /// checks it (assistant-full-coverage review round 1).
    pub untrusted: bool,
    /// The turn's context carried the job description's terms (ats-align D7): a card that writes
    /// text from such a turn is checked by a person, even when the turn did not use the web.
    pub jd_terms: bool,
    /// It changes the email or phone employers reach the user on.
    pub contact: bool,
    /// Its accept can't be undone (a rebuild).
    pub no_undo: bool,
    /// Cards this turn already auto-accepted.
    pub turn_used: usize,
    /// The per-turn cap in force.
    pub turn_cap: usize,
    /// Auto-accepts left today.
    pub day_left: u32,
}

/// Why a card still asks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Ask {
    Forbidden,
    /// A user-gated card (C3): the user confirms it with the card's own button.
    UserGated,
    Blocked,
    Destructive,
    NoUndo,
    Web,
    Untrusted,
    /// The turn's context had the open resume's job-description terms (ats-align D7).
    JdTerms,
    /// The profile's email or phone.
    Contact,
    Alone,
    OneAtATime,
    Stale(String),
    Held(String),
    /// The per-turn cap in force.
    TurnCap(usize),
    DailyCap,
    /// The apply itself failed (a version check, a gone item): why.
    Failed(String),
    /// Another accept or undo is writing it right now (harden-assistant H4b).
    Busy,
}

impl Ask {
    /// A short code for the reason (the panel skips reasons that already have their own note).
    pub fn kind(&self) -> &'static str {
        match self {
            Ask::Forbidden => "forbidden",
            Ask::UserGated => "user_gated",
            Ask::Blocked => "blocked",
            Ask::Destructive => "destructive",
            Ask::NoUndo => "no_undo",
            Ask::Web => "web",
            Ask::Untrusted => "untrusted",
            Ask::JdTerms => "jd_terms",
            Ask::Contact => "contact",
            Ask::Alone => "alone",
            Ask::OneAtATime => "one_at_a_time",
            Ask::Stale(_) => "stale",
            Ask::Held(_) => "held",
            Ask::TurnCap(_) => "turn_cap",
            Ask::DailyCap => "daily_cap",
            Ask::Failed(_) => "failed",
            Ask::Busy => "busy",
        }
    }

    /// The text after "Needs your OK: ".
    pub fn text(&self) -> String {
        match self {
            Ask::Forbidden => "it isn't something the assistant may do".into(),
            Ask::UserGated => "you confirm this yourself: it sends, submits, approves or deletes".into(),
            Ask::Blocked => "the fact check blocked it".into(),
            Ask::Destructive => "it removes or replaces something".into(),
            Ask::NoUndo => "it can't be undone".into(),
            Ask::Web => "Claude read the web in this answer: check it first".into(),
            Ask::Untrusted => "Claude read a reply or a job listing in this answer: check it first".into(),
            Ask::JdTerms => "this answer used the job description's terms: check it first".into(),
            Ask::Contact => "it changes how employers reach you: check it first".into(),
            Ask::Alone => "one listing or company at a time".into(),
            Ask::OneAtATime => "one preferences change at a time".into(),
            Ask::Stale(r) => r.trim().trim_end_matches('.').to_string(),
            Ask::Held(kind) => match kind.as_str() {
                "profile_item" | "profile" => "you have unsaved edits to your profile".into(),
                "application" => "you have unsaved notes for this application".into(),
                "" => "you have unsaved edits to this item".into(),
                k => format!("you have unsaved edits to this {k}"),
            },
            Ask::TurnCap(n) => format!("Auto-accept applies at most {n} change{} per turn", if *n == 1 { "" } else { "s" }),
            Ask::DailyCap => "today's Auto-accept limit is reached".into(),
            Ask::Failed(m) => format!("it couldn't be applied by itself ({})", m.trim().trim_end_matches('.')),
            Ask::Busy => "another accept or undo is changing it right now".into(),
        }
    }
}

/// Cards that write no new text (a switch, a move, a status): Auto-accept may still apply them in
/// a turn that carried the job description's terms. Every other card asks (fail closed: a new
/// action asks until it is listed here).
pub const NO_TEXT: &[&str] = &[
    "mission.hide_line",
    "mission.show_line",
    "mission.set_options",
    "application.set_status",
    "profile.move",
    "jobs.save",
    "jobs.dismiss",
    "inbox.mark_seen",
    "notifications.read_all",
    "saved_search.pause",
    "saved_search.resume",
];

/// None: the card may be auto-accepted. Some: why it still asks (design AA3; the first match wins).
pub fn ask_reason(f: &Facts) -> Option<Ask> {
    if super::is_forbidden(f.name) {
        return Some(Ask::Forbidden);
    }
    // Checked on the facts AND on the name: a card can't lose its class on the way here.
    if f.user_gated || super::is_user_gated(f.name) {
        return Some(Ask::UserGated);
    }
    if f.blocked {
        return Some(Ask::Blocked);
    }
    if f.destructive {
        return Some(Ask::Destructive);
    }
    if f.no_undo {
        return Some(Ask::NoUndo);
    }
    if f.web {
        return Some(Ask::Web);
    }
    if f.untrusted {
        return Some(Ask::Untrusted);
    }
    if f.jd_terms && !NO_TEXT.contains(&f.name) {
        return Some(Ask::JdTerms);
    }
    if f.contact {
        return Some(Ask::Contact);
    }
    if f.alone {
        return Some(Ask::Alone);
    }
    if f.second_prefs {
        return Some(Ask::OneAtATime);
    }
    if let Some(r) = f.stale {
        return Some(Ask::Stale(r.to_string()));
    }
    if let Some(k) = f.held {
        return Some(Ask::Held(k.to_string()));
    }
    if f.turn_used >= f.turn_cap {
        return Some(Ask::TurnCap(f.turn_cap));
    }
    if f.day_left == 0 {
        return Some(Ask::DailyCap);
    }
    None
}
