//! Application emails from Gmail (track-applications-from-gmail, gmail-agent-pipeline): the
//! settings, the header fields, the phrase cues kept as evidence in the decision log (they never
//! decide anything), what is known about each mission, and how far a label may move it (forward
//! only). Pure functions: the check itself lives in `api::tracking_api`, the agent in
//! `mail::ai_match` and the decision path in `mail::flow`.

use crate::tracker::{Application, Status};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

pub const DAY_MS: u64 = 86_400_000;
/// An email older than this after the mission was made is not about it.
pub(crate) const MATCH_WINDOW_MS: u64 = 180 * DAY_MS;
/// How long before the mission was made an acknowledgment or an invite may be (gmail-match-company):
/// people apply first and make the mission later.
pub const LOOKBACK_MS: u64 = 30 * DAY_MS;
/// Stored evidence: at most this many characters.
pub const MAX_SNIPPET: usize = 300;
pub const MAX_SUBJECT: usize = 200;
pub const DEFAULT_INTERVAL_MIN: u32 = 15;
pub const MIN_INTERVAL_MIN: u32 = 5;
pub const MAX_INTERVAL_MIN: u32 = 60;
/// The AI match's threshold (gmail-ai-match): at or above it an email is attached.
pub const DEFAULT_AI_THRESHOLD: f64 = 0.8;
pub const MIN_AI_THRESHOLD: f64 = 0.5;
pub const MAX_AI_THRESHOLD: f64 = 0.99;

// ------------------------------------------------------------------ settings

/// The `mail_tracking` setting (design D2). A `None` switch follows the connection: the check is on
/// while Gmail is connected; a choice wins. The old `use_claude` switch is gone (the agent runs
/// whenever the AI provider is on) and is dropped from the stored JSON on the next save.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TrackingSettings {
    #[serde(default)]
    pub enabled: Option<bool>,
    #[serde(default = "default_interval")]
    pub interval_min: u32,
    /// Where the next check starts (an hour of overlap is added; Message-IDs de-duplicate).
    #[serde(default)]
    pub cursor_ms: u64,
    #[serde(default)]
    pub last_check_ms: Option<u64>,
    /// Missions moved by the last check.
    #[serde(default)]
    pub last_moved: u32,
    #[serde(default)]
    pub last_error: Option<String>,
    /// The AI match attaches an email at or above this confidence (0.50-0.99).
    #[serde(default = "default_ai_threshold")]
    pub ai_match_threshold: f64,
    /// Legacy one-time flags (gmail-match-company, gmail-ack-flow): kept in the stored JSON and
    /// ignored since gmail-agent-pipeline.
    #[serde(default)]
    pub rematch_done: bool,
    #[serde(default)]
    pub rescan_done: bool,
    #[serde(default)]
    pub claude_rescan_done: bool,
    /// The one-time agent read of the last 30 days is done (gmail-agent-pipeline D8): set once a
    /// check ends with nothing waiting.
    #[serde(default)]
    pub agent_backfill_done: bool,
}

fn default_interval() -> u32 {
    DEFAULT_INTERVAL_MIN
}

fn default_ai_threshold() -> f64 {
    DEFAULT_AI_THRESHOLD
}

impl Default for TrackingSettings {
    fn default() -> Self {
        TrackingSettings {
            enabled: None,
            interval_min: DEFAULT_INTERVAL_MIN,
            cursor_ms: 0,
            last_check_ms: None,
            last_moved: 0,
            last_error: None,
            ai_match_threshold: DEFAULT_AI_THRESHOLD,
            rematch_done: false,
            rescan_done: false,
            claude_rescan_done: false,
            agent_backfill_done: false,
        }
    }
}

impl TrackingSettings {
    /// Whether the background check runs: never without Gmail.
    pub fn enabled_for(&self, gmail_connected: bool) -> bool {
        gmail_connected && self.enabled.unwrap_or(true)
    }
    /// The threshold in force: a stored value out of range falls back into it.
    pub fn ai_threshold(&self) -> f64 {
        if self.ai_match_threshold.is_finite() {
            self.ai_match_threshold.clamp(MIN_AI_THRESHOLD, MAX_AI_THRESHOLD)
        } else {
            DEFAULT_AI_THRESHOLD
        }
    }
    pub fn interval_ms(&self) -> u64 {
        u64::from(self.interval_min.clamp(MIN_INTERVAL_MIN, MAX_INTERVAL_MIN)) * 60_000
    }
    /// When the next background check is due (None: it is off).
    pub fn next_check_ms(&self, gmail_connected: bool) -> Option<u64> {
        self.enabled_for(gmail_connected).then(|| self.last_check_ms.map_or(0, |t| t + self.interval_ms()))
    }
    pub fn is_due(&self, now_ms: u64, gmail_connected: bool) -> bool {
        self.next_check_ms(gmail_connected).is_some_and(|t| now_ms >= t)
    }
}

// ------------------------------------------------------------------ headers

/// What the header pass reads (design D3): From, Subject, Date, List-Id and Message-ID, plus the
/// message size. Nothing else is looked at before deciding on a body download.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MailHeader {
    pub from: String,
    pub subject: String,
    /// The sender's Date, 0 when missing (the caller clamps it to now).
    pub date_ms: u64,
    pub list_id: Option<String>,
    pub message_id: String,
    pub size: u64,
    /// The receiving server's verdict on the sender (`Authentication-Results`): DMARC pass, or a
    /// DKIM signature of the From domain. None when the header is missing (test fixtures).
    pub auth_ok: Option<bool>,
    /// The message's IMAP UID in INBOX when the mailbox gave one: its body is fetched by it
    /// (review 5.2), never by a Message-ID search.
    pub uid: Option<u32>,
}

impl MailHeader {
    pub fn from_address(&self) -> String {
        crate::outreach::bare_address(&self.from)
    }
    /// The sender's domain, lowercase ("" when the address has none).
    pub fn from_domain(&self) -> String {
        self.from_address().rsplit_once('@').map(|(_, d)| d.trim_end_matches('.').to_string()).unwrap_or_default()
    }
    /// The sender's display name without quotes ("" when there is none).
    pub fn sender_name(&self) -> String {
        match self.from.rfind('<') {
            Some(i) => self.from[..i].trim().trim_matches('"').trim().to_string(),
            None => String::new(),
        }
    }
}

/// Whether the first `Authentication-Results` header (the receiving server's own, which Gmail puts
/// on top) vouches for the From domain: DMARC pass, or a passing DKIM signature of that domain.
pub fn auth_verdict(results: &str, from_domain: &str) -> bool {
    let v = results.to_ascii_lowercase();
    if v.contains("dmarc=pass") {
        return true;
    }
    if v.contains("dmarc=fail") {
        return false;
    }
    let reg = registrable(from_domain);
    !reg.is_empty()
        && v.split(';').map(str::trim).any(|part| {
            part.starts_with("dkim=pass")
                && part.split_whitespace().any(|w| {
                    let d = w.trim_start_matches("header.i=").trim_start_matches("header.d=").trim_start_matches('@').trim_matches(|c| c == '"' || c == ')' || c == '(');
                    (w.starts_with("header.i=") || w.starts_with("header.d=")) && (d == reg || d.ends_with(&format!(".{reg}")))
                })
        })
}

/// A downloaded application email: its headers and its text (quoted history removed).
#[derive(Clone, Debug)]
pub struct AppMail {
    pub header: MailHeader,
    pub body: String,
}

/// Known ATS and recruiting senders. A sender matches when its domain is one of these or a
/// subdomain of one (never a look-alike such as `evilgreenhouse.io`).
pub const ATS_DOMAINS: &[&str] = &[
    "greenhouse.io",
    "greenhouse-mail.io",
    "lever.co",
    "ashbyhq.com",
    "ashby.com",
    "workable.com",
    "workablemail.com",
    "smartrecruiters.com",
    "smartrecruiters-mail.com",
    "myworkday.com",
    "workday.com",
    "myworkdayjobs.com",
    "icims.com",
    "jobvite.com",
    "bamboohr.com",
    "recruitee.com",
    "teamtailor.com",
    "teamtailor-mail.com",
    "jazzhr.com",
    "applytojob.com",
    "breezy.hr",
    "personio.de",
    "personio.com",
    "successfactors.com",
    "successfactors.eu",
    "taleo.net",
    "oraclecloud.com",
    "avature.net",
    "eightfold.ai",
    "phenom.com",
    "rippling.com",
    "rippling-ats.com",
    "dover.com",
    "gem.com",
    "wellfound.com",
    "hackerrankforwork.com",
    "hackerrank.com",
    "codesignal.com",
    "codility.com",
    "keka.com",
];

pub fn is_ats_domain(domain: &str) -> bool {
    let d = domain.trim().trim_end_matches('.').to_ascii_lowercase();
    ATS_DOMAINS.iter().any(|a| d == *a || d.ends_with(&format!(".{a}")))
}

/// Free mail and job boards: never a company's domain.
pub(crate) const GENERIC_DOMAINS: &[&str] = &[
    "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "icloud.com", "me.com", "proton.me", "protonmail.com",
    "aol.com", "linkedin.com", "indeed.com", "glassdoor.com", "naukri.com", "wellfound.com", "angel.co", "google.com",
    "ycombinator.com", "workatastartup.com", "remoteok.com", "remoteok.io", "weworkremotely.com", "builtin.com", "dice.com", "monster.com",
    "ziprecruiter.com", "simplyhired.com", "otta.com", "welcometothejungle.com", "hired.com", "instahyre.com", "cutshort.io", "iimjobs.com",
    "foundit.in", "shine.com", "remotive.com", "himalayas.app", "arc.dev", "toptal.com", "upwork.com", "careerbuilder.com", "stackoverflow.com",
    "github.com", "jobright.ai", "talent.com", "jooble.org", "adzuna.com",
];

/// Second-level public suffixes (a short list, not the full PSL): `acme.co.uk` is Acme's, `co.uk` nobody's.
const SECOND_LEVEL_SUFFIXES: &[&str] = &[
    "co.uk", "org.uk", "ac.uk", "gov.uk", "ltd.uk", "plc.uk", "me.uk", "com.au", "net.au", "org.au", "edu.au", "co.nz", "org.nz", "co.in", "net.in",
    "org.in", "firm.in", "gen.in", "ind.in", "co.jp", "ne.jp", "or.jp", "com.br", "com.mx", "com.sg", "com.my", "com.cn", "com.hk", "com.tw", "co.kr",
    "co.za", "com.tr", "com.ar", "com.co", "com.pe", "com.ph", "com.vn", "co.id", "co.il", "com.eg", "com.ng", "com.pk", "com.sa", "co.th", "com.ua",
];

/// Subject words that say an email is about an application (header filter and ambiguity).
const SUBJECT_CUES: &[&str] = &[
    "application", "applications", "applying", "applied", "your interest", "interview", "interviews", "next steps", "next step", "assessment",
    "offer", "candidacy", "candidate", "recruiting", "hiring", "your profile",
];

// ------------------------------------------------------------------ text helpers

pub(crate) fn tokens(s: &str) -> Vec<String> {
    s.split(|c: char| !(c.is_alphanumeric() || c == '\'' || c == '-'))
        .map(|t| t.trim_matches(|c| c == '\'' || c == '-'))
        .filter(|t| !t.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// Token positions where `phrase` occurs as whole words.
fn find_phrase(toks: &[String], phrase: &str) -> Vec<usize> {
    let p = tokens(phrase);
    if p.is_empty() || p.len() > toks.len() {
        return vec![];
    }
    (0..=toks.len() - p.len()).filter(|&i| toks[i..i + p.len()] == p[..]).collect()
}

const NEGATORS: &[&str] = &["not", "no", "unable", "cannot", "can't", "won't", "don't", "never", "isn't", "aren't", "wasn't", "haven't", "without"];

fn negated(toks: &[String], at: usize, window: usize) -> bool {
    toks[at.saturating_sub(window)..at].iter().any(|t| NEGATORS.contains(&t.as_str()))
}

/// Words that make a whole sentence conditional: "if we're not a fit", "... to schedule an
/// interview if your profile matches".
const CONDITIONAL: &[&str] = &["if", "unless", "whether"];
/// Words that, before a cue that moves a mission, make it a promise rather than an invitation:
/// "we'll reach out / be in touch / contact you to schedule a call", "you may be asked to".
const PROMISE: &[&str] = &["should", "once", "may", "might", "reach", "touch", "case", "contact", "email"];

/// How strictly a cue family is hedged: the cues that move a mission on their own (interview,
/// assessment) by both lists; rejections and offers (only ever suggestions) by conditionals.
#[derive(Clone, Copy, PartialEq)]
enum Hedge {
    None,
    Conditional,
    Move,
}

fn hedged(toks: &[String], at: usize, h: Hedge) -> bool {
    let conditional = || toks.iter().any(|t| CONDITIONAL.contains(&t.as_str()));
    match h {
        Hedge::None => false,
        Hedge::Conditional => conditional(),
        Hedge::Move => conditional() || toks[..at].iter().any(|t| PROMISE.contains(&t.as_str())),
    }
}

/// The text's sentences, each as tokens: negation and hedges never cross one. A single line break
/// is a hard wrap inside a sentence ("invite you to⏎interview"); a blank line ends a paragraph.
fn sentences(text: &str) -> Vec<Vec<String>> {
    let text = text.replace("\r\n", "\n");
    text.split("\n\n").flat_map(|para| para.split(['.', '!', '?', ';'])).map(tokens).filter(|t| !t.is_empty()).collect()
}

pub(crate) fn contains_phrase(text: &str, phrase: &str) -> bool {
    !find_phrase(&tokens(text), phrase).is_empty()
}

/// Lowercase letters and digits only: "Pied Piper, Inc." -> "piedpiperinc".
pub(crate) fn squash(s: &str) -> String {
    s.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect()
}

pub(crate) const COMPANY_SUFFIXES: &[&str] =
    &["inc", "llc", "ltd", "limited", "labs", "lab", "co", "corp", "corporation", "company", "technologies", "technology", "tech", "group", "gmbh", "plc", "works", "hq", "pvt", "private"];

/// The squashed names a company's domain label may take: "Northwind Labs" -> northwindlabs, northwind.
fn company_labels(company: &str) -> Vec<String> {
    let mut out = vec![squash(company)];
    let words: Vec<String> = tokens(company);
    let core: Vec<&String> = words.iter().filter(|w| !COMPANY_SUFFIXES.contains(&w.as_str())).collect();
    if !core.is_empty() && core.len() < words.len() {
        out.push(core.iter().map(|w| squash(w)).collect());
    }
    out.retain(|l| l.chars().count() >= 4);
    out.dedup();
    out
}

/// The registrable label of a domain: `mail.hooli.example` -> `hooli`, `jobs.acme.co.uk` -> `acme`.
pub(crate) fn domain_label(domain: &str) -> String {
    registrable(domain).split('.').next().unwrap_or_default().replace('-', "")
}

// ------------------------------------------------------------------ classifier

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MailKind {
    Ack,
    Interview,
    Assessment,
    Rejection,
    Offer,
    Other,
}

impl MailKind {
    pub const ALL: [MailKind; 6] = [MailKind::Ack, MailKind::Interview, MailKind::Assessment, MailKind::Rejection, MailKind::Offer, MailKind::Other];

    pub fn as_str(self) -> &'static str {
        match self {
            MailKind::Ack => "ack",
            MailKind::Interview => "interview",
            MailKind::Assessment => "assessment",
            MailKind::Rejection => "rejection",
            MailKind::Offer => "offer",
            MailKind::Other => "other",
        }
    }

    pub fn parse(s: &str) -> Option<MailKind> {
        Self::ALL.into_iter().find(|k| k.as_str() == s)
    }

    /// The words the HUD and the audit log use.
    pub fn label(self) -> &'static str {
        match self {
            MailKind::Ack => "acknowledgment",
            MailKind::Interview => "interview",
            MailKind::Assessment => "assessment",
            MailKind::Rejection => "rejection",
            MailKind::Offer => "offer",
            MailKind::Other => "other",
        }
    }
}

const ACK: &[&str] = &[
    "thank you for applying", "thanks for applying", "thank you for your application", "thanks for your application", "received your application",
    "application has been received", "application was received", "application received", "thank you for your interest", "thanks for your interest",
    "application was submitted", "application has been submitted", "submitted successfully", "successfully submitted", "will review your application",
    "reviewing your application", "review your application", "application confirmation", "confirming your application", "we got your application",
];
const INTERVIEW: &[&str] = &[
    "invite you to interview", "invite you for an interview", "invitation to interview", "interview invitation", "schedule an interview",
    "schedule your interview", "schedule a call", "schedule a time", "set up a call", "set up a time", "book a time", "your availability",
    "share your availability", "phone screen", "phone interview", "video interview", "onsite interview", "on-site interview", "interview with",
    "calendly", "next round", "like to interview", "like to invite you", "interview loop", "hiring manager call",
];
const ASSESSMENT: &[&str] = &[
    "coding challenge", "take-home", "take home assignment", "technical assessment", "online assessment", "skills assessment", "complete the assessment",
    "assessment link", "assessment invitation", "hackerrank", "codesignal", "codility", "coderbyte", "technical exercise", "technical test", "coding test",
    "coding exercise", "move forward with your application", "moving forward with your application", "advance to the next round", "advance your application",
];
const OFFER: &[&str] = &[
    "pleased to offer you", "happy to offer you", "excited to offer you", "delighted to offer you", "offer letter", "extend an offer",
    "extend you an offer", "job offer", "offer of employment", "verbal offer", "formal offer", "written offer", "offer package", "employment offer",
];
/// Rejection phrases beyond the reply classifier's: one is enough.
const REJECTION_MORE: &[&str] = &[
    "move forward with other candidates", "moving forward with other candidates", "decided to pursue other", "not to move forward",
    "unable to offer you", "not been selected", "were not selected", "decided not to proceed", "position has been closed", "not to proceed",
    "will not be moving forward", "not moving forward with your application", "chosen to move forward with",
    "not be progressing your application", "won't be progressing your application", "not progressing your application",
    "not to progress your application", "not be progressing with your application", "application has been unsuccessful",
    "application was unsuccessful", "you have not been successful", "have not been successful on this occasion",
    "not be taking your application forward", "not taking your application forward",
];

/// The span acknowledgment (gmail-ack-flow D1): "application to/for", 1 to [`MAX_ACK_SPAN`] words
/// naming the company or role, then one of these.
const ACK_SPAN_TAILS: &[&[&str]] = &[&["has", "been", "received"], &["was", "received"], &["has", "been", "submitted"], &["was", "submitted"]];
/// At most this many words between "application to/for" and "has been received".
pub const MAX_ACK_SPAN: usize = 8;

/// "Your application to Quillfeather Labs has been received" in one sentence: the cue, as evidence
/// ("application to … has been received"), or None. Never negated, and never with another
/// "application" or a negator inside the span.
fn span_ack(toks: &[String]) -> Option<String> {
    for (i, t) in toks.iter().enumerate() {
        let Some(prep) = toks.get(i + 1).filter(|p| t == "application" && (*p == "to" || *p == "for")) else { continue };
        if negated(toks, i, 4) {
            continue;
        }
        for n in 1..=MAX_ACK_SPAN {
            let end = i + 2 + n;
            if end > toks.len() {
                break;
            }
            let last = &toks[end - 1];
            if last == "application" || NEGATORS.contains(&last.as_str()) {
                break;
            }
            if let Some(tail) = ACK_SPAN_TAILS.iter().find(|tail| toks.get(end..end + tail.len()).is_some_and(|w| w.iter().zip(tail.iter()).all(|(a, b)| a == b))) {
                return Some(format!("application {prep} … {}", tail.join(" ")));
            }
        }
    }
    None
}

/// A phrase label, the cue phrases behind it, and whether the cues disagree. Only the cues are
/// used, as evidence in the decision log ([`evidence`]); the agent decides.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Classified {
    pub kind: MailKind,
    pub cues: Vec<String>,
    pub ambiguous: bool,
}

fn subject_cue(subject: &str) -> bool {
    let toks = tokens(subject);
    SUBJECT_CUES.iter().any(|c| !find_phrase(&toks, c).is_empty())
}

/// Label an application email (design D5): offer before rejection before interview before
/// assessment before acknowledgment. A rejection needs a strong cue, or two weak ones with no
/// interview or assessment cue (a friendly "unfortunately" is not a rejection).
pub fn classify(subject: &str, body: &str) -> Classified {
    let text = format!("{subject}\n\n{body}");
    let sents = sentences(&text);
    // A cue counts when some sentence has it un-negated (`neg` tokens back) and, for the cues that
    // move or suggest a stage, not hedged ("if ..., we'll reach out to schedule a call").
    let hits = |list: &[&str], neg: usize, hedge: Hedge| -> Vec<String> {
        list.iter()
            .filter(|cue| sents.iter().any(|toks| find_phrase(toks, cue).into_iter().any(|at| (neg == 0 || !negated(toks, at, neg)) && !hedged(toks, at, hedge))))
            .map(|c| c.to_string())
            .collect()
    };
    let offer = hits(OFFER, 8, Hedge::Conditional);
    let mut strong = hits(crate::sentiment::REJECTION, 0, Hedge::Conditional);
    strong.extend(hits(REJECTION_MORE, 0, Hedge::Conditional));
    let weak = hits(crate::sentiment::WEAK_REJECTION, 0, Hedge::None);
    let interview = hits(INTERVIEW, 4, Hedge::Move);
    let assessment = hits(ASSESSMENT, 4, Hedge::Move);
    let mut ack = hits(ACK, 4, Hedge::None);
    if strong.is_empty() && weak.is_empty() {
        if let Some(cue) = sents.iter().find_map(|toks| span_ack(toks)) {
            ack.push(cue);
        }
    }
    let is_rejection = !strong.is_empty() || (weak.len() >= 2 && interview.is_empty() && assessment.is_empty());
    let rejection: Vec<String> = strong.iter().cloned().chain(weak.iter().cloned()).collect();
    let pick = |kind, cues: Vec<String>| Classified { kind, cues: cues.into_iter().take(8).collect(), ambiguous: false };
    if !offer.is_empty() && is_rejection {
        // Two strong families disagree: never decided by cues.
        return Classified { kind: MailKind::Other, cues: offer.into_iter().chain(rejection).take(8).collect(), ambiguous: true };
    }
    if !offer.is_empty() {
        return pick(MailKind::Offer, offer);
    }
    if is_rejection {
        return pick(MailKind::Rejection, rejection);
    }
    if !interview.is_empty() {
        return pick(MailKind::Interview, interview);
    }
    if !assessment.is_empty() {
        return pick(MailKind::Assessment, assessment);
    }
    if !ack.is_empty() {
        return pick(MailKind::Ack, ack);
    }
    Classified { kind: MailKind::Other, cues: vec![], ambiguous: subject_cue(subject) }
}

/// The phrase cues of an email, shown as evidence in the decision log (gmail-agent-pipeline D2).
/// They never set a label, choose a mission or move anything.
pub fn evidence(subject: &str, body: &str) -> Vec<String> {
    classify(subject, body).cues.into_iter().map(|c| clip(&c, 80)).collect()
}

fn re(cell: &'static OnceLock<Regex>, pat: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pat).expect("valid regex"))
}

/// Addresses, links and phone-like numbers out of a text that leaves the app or is stored.
pub fn mask_contacts(s: &str) -> String {
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    static WRITTEN: OnceLock<Regex> = OnceLock::new();
    static URL: OnceLock<Regex> = OnceLock::new();
    static BARE: OnceLock<Regex> = OnceLock::new();
    static CODE: OnceLock<Regex> = OnceLock::new();
    static PASS: OnceLock<Regex> = OnceLock::new();
    static CODE_AFTER: OnceLock<Regex> = OnceLock::new();
    static PHONE: OnceLock<Regex> = OnceLock::new();
    let s = re(&EMAIL, r"(?i)[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}").replace_all(s, "[email]");
    // "jordan [at] example [dot] com", "jordan (at) example.com".
    let s = re(&WRITTEN, r"(?i)\b[a-z0-9._%+\-]+\s*[\[(]\s*at\s*[\])]\s*[a-z0-9\-]+(?:\s*(?:[\[(]\s*dot\s*[\])]|\.)\s*[a-z0-9\-]+)+").replace_all(&s, "[email]");
    let s = re(&URL, r"(?i)\b(?:https?://|www\.)\S+").replace_all(&s, "[link]");
    // A link without a scheme: a host with a known top-level domain followed by a path or query
    // ("calendly.com/jordan/30min"); a bare domain alone and "Node.js/React" stay.
    let s = re(
        &BARE,
        r"(?i)\b[a-z0-9][a-z0-9\-]*(?:\.[a-z0-9\-]+)*\.(?:com|org|net|io|co|ai|dev|app|me|in|uk|us|de|eu|ca|au|ly|gg|so|to|xyz|tech|jobs|careers|page|link|info|biz|email|cloud|example|test)[/?#]\S*",
    )
    .replace_all(&s, "[link]");
    // One-time codes: 4 to 8 digits next to code, OTP, PIN, passcode or verification.
    let s = re(&CODE, r"(?i)(\b(?:verification|one[- ]time|code|otp|pin|passcode|2fa)\b[^\d\n]{0,25}?)\b\d{4,8}\b").replace_all(&s, "${1}[code]");
    // A meeting passcode with letters in it: "Passcode: aB3dE7".
    let s = re(&PASS, r"(?i)(\b(?:passcode|password)\b\s*(?:is\b)?\s*[:=]?\s*)[a-z0-9]*\d[a-z0-9]*").replace_all(&s, "${1}[code]");
    let s = re(&CODE_AFTER, r"(?i)\b\d{4,8}\b(\s+(?:is\s+)?(?:your\s+)?(?:[a-z\-]+\s+){0,2}(?:code|otp|pin|passcode)\b)").replace_all(&s, "[code]${1}");
    let s = re(&PHONE, r"\+?\d[\d\s().\-]{5,}\d").replace_all(&s, |c: &regex::Captures| {
        let digits = c[0].chars().filter(char::is_ascii_digit).count();
        if digits >= 7 {
            "[number]".to_string()
        } else {
            c[0].to_string()
        }
    });
    s.into_owned()
}

/// At most [`MAX_SNIPPET`] characters of the body around the first cue, on one line, masked.
pub fn snippet(body: &str, cues: &[String]) -> String {
    let flat = mask_contacts(&body.split_whitespace().collect::<Vec<_>>().join(" "));
    let lower = flat.to_lowercase();
    let at = cues.iter().filter_map(|c| lower.find(&c.to_lowercase())).min().unwrap_or(0);
    // Start up to ~80 characters before the cue, on a char boundary.
    let mut start = at.saturating_sub(80);
    while start > 0 && !flat.is_char_boundary(start) {
        start -= 1;
    }
    let rest = &flat[start..];
    let rest = if start > 0 { rest.split_once(' ').map_or(rest, |(_, r)| r) } else { rest };
    let prefix = if start > 0 { "…" } else { "" };
    let room = MAX_SNIPPET - prefix.chars().count();
    if rest.chars().count() <= room {
        return format!("{prefix}{rest}");
    }
    let cut: String = rest.chars().take(room - 1).collect();
    let cut = cut.rfind(' ').filter(|&i| i > room / 2).map_or(cut.as_str(), |i| &cut[..i]).to_string();
    format!("{prefix}{cut}…")
}

/// One line of at most `max` characters, with an ellipsis when cut.
pub fn clip(s: &str, max: usize) -> String {
    let line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= max {
        return line;
    }
    let cut: String = line.chars().take(max - 1).collect();
    format!("{cut}…")
}

/// "2026-12-08" (UTC).
pub fn ymd(ms: u64) -> String {
    let days = (ms / DAY_MS) as i64;
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}")
}

// ------------------------------------------------------------------ missions

/// What the filter and the matcher know about a mission.
#[derive(Clone, Debug, PartialEq)]
pub struct MissionFacts {
    pub id: String,
    pub job: String,
    pub status: Status,
    pub company: Option<String>,
    pub title: Option<String>,
    /// The company's own mail domains (a listing host that is not an ATS, contacts' domains).
    pub domains: Vec<String>,
    /// Requisition ids from the listing URL (digit runs of 4 or more, lowercase).
    pub req_ids: Vec<String>,
    pub created_ms: u64,
    /// The last status change the user made (not one from Gmail).
    pub last_manual_ms: Option<u64>,
}

/// The registrable part of a host (`careers.northwind.example` -> `northwind.example`).
pub(crate) fn registrable(host: &str) -> String {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let labels: Vec<&str> = host.split('.').filter(|l| !l.is_empty()).collect();
    let n = labels.len();
    let keep = if n >= 2 && SECOND_LEVEL_SUFFIXES.contains(&labels[n - 2..].join(".").as_str()) { 3 } else { 2 };
    if n < keep {
        // A bare public suffix ("co.uk") belongs to nobody.
        return if keep == 3 { String::new() } else { labels.join(".") };
    }
    labels[n - keep..].join(".")
}

impl MissionFacts {
    /// From a stored mission and the domains of its contacts' addresses.
    pub fn from_app(a: &Application, contact_domains: &[String]) -> MissionFacts {
        let src = a.report.source.as_ref();
        // The stored company (gmail-match-company); a mission not derived yet uses its listing and name.
        let company = if a.company_by.is_some() {
            a.company.clone().filter(|c| !c.trim().is_empty())
        } else {
            crate::mail::company::derive(&a.job, src.and_then(|s| s.company.as_deref()), "").company
        };
        let title = src.and_then(|s| s.title.clone()).filter(|t| !t.trim().is_empty()).or_else(|| Some(title_from_job(&a.job, company.as_deref())));
        let mut domains = vec![];
        let mut req_ids = vec![];
        if let Some(url) = src.map(|s| s.url.as_str()).filter(|u| !u.is_empty()) {
            if let Ok(u) = url::Url::parse(url) {
                if let Some(host) = u.host_str() {
                    let host = host.to_ascii_lowercase();
                    let reg = registrable(&host);
                    // A listing host is the company's own only when it carries the company's name
                    // (careers.northwind.example, metacareers.com), never a job board's.
                    let label = domain_label(&host);
                    let named = company.as_deref().is_some_and(|c| company_labels(c).iter().any(|l| label.len() >= 4 && (label.contains(l.as_str()) || l.contains(label.as_str()))));
                    if named && !is_ats_domain(&host) && !GENERIC_DOMAINS.contains(&reg.as_str()) && !reg.is_empty() {
                        domains.push(reg);
                    }
                }
                for seg in u.path_segments().into_iter().flatten() {
                    let digits = seg.chars().filter(char::is_ascii_digit).count();
                    if digits >= 4 && seg.len() <= 40 && seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
                        req_ids.push(seg.to_ascii_lowercase());
                    }
                }
            }
        }
        for d in contact_domains {
            // A domain, or an address (its domain is used).
            let d = d.rsplit_once('@').map_or(d.as_str(), |(_, d)| d);
            let reg = registrable(&d.to_ascii_lowercase());
            if !reg.is_empty() && !GENERIC_DOMAINS.contains(&reg.as_str()) && !is_ats_domain(&reg) && !domains.contains(&reg) {
                domains.push(reg);
            }
        }
        MissionFacts {
            id: a.id.clone(),
            job: a.job.clone(),
            status: a.status,
            company,
            title,
            domains,
            req_ids,
            created_ms: a.created_ms,
            last_manual_ms: last_manual_ms(a),
        }
    }

    pub(crate) fn active(&self) -> bool {
        self.status != Status::Archived
    }

    /// Whether the sender's domain is the mission's company's own (never an ATS or free mail).
    pub(crate) fn domain_matches(&self, domain: &str) -> bool {
        if domain.is_empty() || is_ats_domain(domain) {
            return false;
        }
        let reg = registrable(domain);
        if GENERIC_DOMAINS.contains(&reg.as_str()) {
            return false;
        }
        if self.domains.iter().any(|d| domain == d || domain.ends_with(&format!(".{d}"))) {
            return true;
        }
        let label = domain_label(domain);
        self.company.as_deref().is_some_and(|c| company_labels(c).contains(&label))
    }
}

/// The role in a mission name: "Senior Engineer · Northwind" or "... at Northwind" -> "Senior
/// Engineer"; "Northwind: Senior Engineer" (its company first) -> "Senior Engineer".
fn title_from_job(job: &str, company: Option<&str>) -> String {
    let t = job.split_once(" · ").or_else(|| job.split_once(" at ")).map_or(job, |(t, _)| t).trim();
    if let Some(c) = company.filter(|c| !c.is_empty()) {
        let head_is_company = t.get(..c.len()).is_some_and(|h| h.eq_ignore_ascii_case(c));
        if head_is_company && !t[c.len()..].starts_with(char::is_alphanumeric) {
            let rest = t[c.len()..].trim_start_matches(|ch: char| ch.is_whitespace() || matches!(ch, ':' | ',' | '-' | '–' | '—' | '|')).trim();
            if !rest.is_empty() {
                return rest.to_string();
            }
        }
    }
    t.to_string()
}

/// Whether an email dated `email_ms` may be about a mission made at `created_ms` (gmail-match-company):
/// an acknowledgment, interview invite or assessment up to [`LOOKBACK_MS`] before it, anything else a
/// day before it at most, and nothing more than [`MATCH_WINDOW_MS`] after it.
pub fn in_window(email_ms: u64, created_ms: u64, kind: MailKind) -> bool {
    let before = if matches!(kind, MailKind::Ack | MailKind::Interview | MailKind::Assessment) { LOOKBACK_MS } else { DAY_MS };
    email_ms + before >= created_ms && email_ms <= created_ms + MATCH_WINDOW_MS
}

/// The last `status` event that has no `gmail` event at the same moment: the user's own change.
pub fn last_manual_ms(a: &Application) -> Option<u64> {
    a.events
        .iter()
        .filter(|e| e.kind == "status" && !a.events.iter().any(|g| g.kind == "gmail" && g.at_ms == e.at_ms))
        .map(|e| e.at_ms)
        .max()
}

pub(crate) const TITLE_STOP: &[&str] = &["the", "and", "for", "of", "a", "an", "to", "in", "at", "with", "sr", "jr", "ii", "iii"];

// ------------------------------------------------------------------ decisions

/// What a label may do to its mission (gmail-agent-pipeline D5).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Decision {
    /// Applied at once (with Undo).
    Move(Status),
    Nothing,
}

/// Forward only, archived never, for every label: an acknowledgment moves generated to applied; an
/// interview or assessment moves generated or applied to interview; a rejection or an offer moves
/// generated, applied or interview to rejected or offer. Unverified senders, bulk mail and weak
/// answers are stopped before this (`mail::flow::settle`).
pub fn decide(kind: MailKind, current: Status) -> Decision {
    use Status::*;
    let early = matches!(current, Generated | Applied | Interview);
    match kind {
        MailKind::Ack if current == Generated => Decision::Move(Applied),
        MailKind::Interview | MailKind::Assessment if matches!(current, Generated | Applied) => Decision::Move(Interview),
        MailKind::Rejection if early => Decision::Move(Rejected),
        MailKind::Offer if early => Decision::Move(Offer),
        _ => Decision::Nothing,
    }
}

/// Whether a suggested move to `to` may still be applied from `current` (forward only).
pub fn may_confirm(to: Status, current: Status) -> bool {
    use Status::*;
    match to {
        Applied => current == Generated,
        Interview => matches!(current, Generated | Applied),
        Rejected | Offer => matches!(current, Generated | Applied | Interview),
        _ => false,
    }
}

/// The Gmail web link for one email: a search for its Message-ID in the given account
/// (open-app-email-and-brand). `None` when the account is not Gmail or there is no Message-ID.
pub fn gmail_url(message_id: &str, email: Option<&str>, imap_host: &str) -> Option<String> {
    let email = email.map(str::trim).filter(|e| !e.is_empty());
    let gmail_host = imap_host.trim().eq_ignore_ascii_case("imap.gmail.com");
    let gmail_address = email.and_then(|e| e.rsplit_once('@')).is_some_and(|(_, d)| d.eq_ignore_ascii_case("gmail.com") || d.eq_ignore_ascii_case("googlemail.com"));
    if !gmail_host && !gmail_address {
        return None;
    }
    let id = message_id.trim();
    let id = id.strip_prefix('<').unwrap_or(id);
    let id = id.strip_suffix('>').unwrap_or(id).trim();
    if id.is_empty() {
        return None;
    }
    let account = email.map(|e| format!("?authuser={}", url_encode(e))).unwrap_or_default();
    Some(format!("https://mail.google.com/mail/{account}#search/rfc822msgid:{}", url_encode(id)))
}

/// Percent-encode everything but the RFC 3986 unreserved characters.
fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    // Review 5.2: every inbox email now reaches the provider and the log, so the mask also covers
    // links without a scheme, written-out addresses and one-time codes.
    #[test]
    fn masking_covers_bare_links_written_out_addresses_and_one_time_codes() {
        let m = mask_contacts("Reset at quillfeather.example/reset?token=abc123 or calendly.com/jordan-sample/30min today.");
        assert!(!m.contains("token=abc123") && !m.contains("jordan-sample/30min"), "{m}");
        assert_eq!(m.matches("[link]").count(), 2, "{m}");
        let m = mask_contacts("Write to jordan.sample [at] example [dot] com or jordan (at) example (dot) org.");
        assert!(!m.contains("[at]") && !m.contains("(at)") && !m.contains("jordan.sample"), "{m}");
        for s in ["Your verification code is 482913.", "Use code: 4829 to sign in", "OTP 90817364", "482913 is your one-time passcode", "Your PIN is 0042"] {
            let m = mask_contacts(s);
            assert!(!m.chars().any(|c| c.is_ascii_digit()), "{s} -> {m}");
        }
        // Not touched: a year, a req id, a version, a short number in prose, a sender domain alone.
        for keep in ["Interview on 9 Dec 2026 at 10:30", "Req 48213 for the Frontend role", "Node.js/React and Next.js", "greenhouse-mail.io", "Round 2 of 3"] {
            assert_eq!(mask_contacts(keep), keep);
        }
    }

    #[test]
    fn dates_print_as_days() {
        assert_eq!(ymd(0), "1970-01-01");
        assert_eq!(ymd(1_796_083_200_000), "2026-12-01");
    }

    // ---------------------------------------------------------------- gmail-ack-flow

    #[test]
    fn an_ack_may_name_the_company_between_application_to_and_received() {
        // Work at a Startup (Y Combinator): the company sits inside the phrase.
        let c = classify("Your application to Quillfeather Labs has been received", "Hi Jordan,\n\nYour application to Quillfeather Labs has been received. The founders will reach out if there is a fit.");
        assert_eq!(c.kind, MailKind::Ack, "{c:?}");
        assert!(c.cues.iter().any(|q| q == "application to … has been received"), "{c:?}");
        // "for <role>", "was received", "submitted".
        for body in [
            "Your application for the Senior Frontend Engineer role at Initech was received.",
            "Your application to Hooli Search Infrastructure has been submitted.",
            "Your application for Staff Engineer was submitted.",
        ] {
            assert_eq!(classify("Update", body).kind, MailKind::Ack, "{body}");
        }
    }

    #[test]
    fn the_span_ack_is_bounded_and_never_crosses_a_sentence_or_a_rejection() {
        // Nine words between: too far.
        let far = "Your application to one two three four five six seven eight nine has been received";
        assert_ne!(classify("Update", far).kind, MailKind::Ack);
        // Eight words is fine.
        let eight = "Your application to one two three four five six seven eight has been received";
        assert_eq!(classify("Update", eight).kind, MailKind::Ack);
        // Across a sentence break.
        assert_ne!(classify("Update", "We saw your application to Acme. Your payment has been received.").kind, MailKind::Ack);
        // Negated, or with a negator in the span.
        assert_ne!(classify("Update", "Your application to Acme has not been received yet.").kind, MailKind::Ack);
        assert_ne!(classify("Update", "No application to Acme was received.").kind, MailKind::Ack);
        // A rejection cue anywhere: the span cue does not count (and the rejection wins).
        let rej = classify("Update", "Your application to Acme was received. Unfortunately, we have decided to move forward with other candidates.");
        assert_eq!(rej.kind, MailKind::Rejection);
        assert!(!rej.cues.iter().any(|q| q.contains('…')), "{rej:?}");
        // A single weak rejection cue still blocks the span cue.
        let weak = classify("Update", "Your application to Acme was received. Unfortunately the portal was slow.");
        assert!(!weak.cues.iter().any(|q| q.contains('…')), "{weak:?}");
    }

    #[test]
    fn a_thank_you_that_is_not_progressing_the_application_is_a_rejection() {
        // A real rejection's shape (fictional company): the thank-you must not make it an ack.
        let body = "An update on your application Hi Jordan, Thank you for your application for Senior Frontend Engineer \
                    and the time and effort you've committed to this process. We've received several strong applications \
                    and after careful consideration, we will not be progressing your application for this role.";
        assert_eq!(classify("Update on your application for Senior Frontend Engineer | Quillfeather Labs", body).kind, MailKind::Rejection);
        for line in [
            "Thank you for applying. We won't be progressing your application further.",
            "Thank you for your application. We have decided not to progress your application.",
            "Thank you for your application. Unfortunately your application has been unsuccessful.",
            "Thank you for applying. On this occasion you have not been successful.",
            "Thank you for your application. We will not be taking your application forward.",
        ] {
            assert_eq!(classify("Your application", line).kind, MailKind::Rejection, "{line}");
        }
        // Still an ack: a promise to progress, or a conditional.
        assert_eq!(classify("Thanks", "Thank you for your application. If you are successful we will be progressing your application.").kind, MailKind::Ack);
    }

    #[test]
    fn company_labels_drop_suffixes() {
        assert_eq!(company_labels("Northwind Labs"), vec!["northwindlabs".to_string(), "northwind".to_string()]);
        assert_eq!(company_labels("Hooli"), vec!["hooli".to_string()]);
        assert!(company_labels("X Co").is_empty(), "too short to trust");
    }

    #[test]
    fn settings_follow_the_connections_until_chosen() {
        let mut t = TrackingSettings::default();
        assert!(t.enabled_for(true) && !t.enabled_for(false));
        t.enabled = Some(false);
        assert!(!t.enabled_for(true));
        // The retired Claude switch in stored JSON is ignored.
        let old: TrackingSettings = serde_json::from_value(serde_json::json!({"use_claude": false, "rescan_done": true})).unwrap();
        assert!(old.rescan_done && !old.agent_backfill_done);
    }

    #[test]
    fn gmail_url_searches_the_message_id_in_the_account() {
        let id = "<gh-ack-0001@us.greenhouse-mail.io>";
        assert_eq!(
            gmail_url(id, Some("jordan.sample+jobs@gmail.com"), "imap.gmail.com").as_deref(),
            Some("https://mail.google.com/mail/?authuser=jordan.sample%2Bjobs%40gmail.com#search/rfc822msgid:gh-ack-0001%40us.greenhouse-mail.io")
        );
        // Brackets are optional and surrounding space is dropped; other characters are encoded.
        assert_eq!(
            gmail_url("  a/b c=d&e#f%g@x.example ", Some("jordan@example.com"), "imap.gmail.com").as_deref(),
            Some("https://mail.google.com/mail/?authuser=jordan%40example.com#search/rfc822msgid:a%2Fb%20c%3Dd%26e%23f%25g%40x.example")
        );
        assert_eq!(gmail_url("<id-1.x_y~z@h>", Some("j@example.com"), "imap.gmail.com").as_deref(), Some("https://mail.google.com/mail/?authuser=j%40example.com#search/rfc822msgid:id-1.x_y~z%40h"));
    }

    #[test]
    fn gmail_url_without_an_account_leaves_out_authuser() {
        assert_eq!(gmail_url("<m1@h.example>", None, "imap.gmail.com").as_deref(), Some("https://mail.google.com/mail/#search/rfc822msgid:m1%40h.example"));
        assert_eq!(gmail_url("<m1@h.example>", Some("  "), "imap.gmail.com").as_deref(), Some("https://mail.google.com/mail/#search/rfc822msgid:m1%40h.example"));
    }

    #[test]
    fn gmail_url_only_for_gmail_accounts_and_real_ids() {
        // A Gmail address on another host still counts; googlemail.com too.
        assert!(gmail_url("<m@h>", Some("jordan@GMAIL.com"), "imap.example.com").is_some());
        assert!(gmail_url("<m@h>", Some("jordan@googlemail.com"), "imap.example.com").is_some());
        assert!(gmail_url("<m@h>", Some("jordan@example.com"), "IMAP.GMAIL.COM").is_some());
        assert_eq!(gmail_url("<m@h>", Some("jordan@example.com"), "imap.example.com"), None);
        assert_eq!(gmail_url("<m@h>", None, "imap.example.com"), None);
        assert_eq!(gmail_url("<m@h>", Some("jordan@notgmail.com"), "imap.example.com"), None);
        assert_eq!(gmail_url("<>", Some("jordan@gmail.com"), "imap.gmail.com"), None);
        assert_eq!(gmail_url("  ", Some("jordan@gmail.com"), "imap.gmail.com"), None);
    }
}

/// gmail-agent-pipeline 2.2: `decide` without `Via` (D5).
#[cfg(test)]
mod decide_tests {
    use super::*;

    #[test]
    fn every_row_of_the_table() {
        use Status::*;
        let all = [Generated, Applied, Interview, Rejected, Offer, Archived];
        let want = |kind: MailKind, s: Status| -> Option<Status> {
            match (kind, s) {
                (MailKind::Ack, Generated) => Some(Applied),
                (MailKind::Interview | MailKind::Assessment, Generated | Applied) => Some(Interview),
                (MailKind::Rejection, Generated | Applied | Interview) => Some(Rejected),
                (MailKind::Offer, Generated | Applied | Interview) => Some(Offer),
                _ => None,
            }
        };
        for kind in [MailKind::Ack, MailKind::Interview, MailKind::Assessment, MailKind::Rejection, MailKind::Offer, MailKind::Other] {
            for s in all {
                let got = match decide(kind, s) {
                    Decision::Move(to) => Some(to),
                    Decision::Nothing => None,
                };
                assert_eq!(got, want(kind, s), "{kind:?} from {s:?}");
            }
        }
    }

    #[test]
    fn evidence_is_the_phrase_cues_only() {
        let e = evidence("Thank you for applying", "Thank you for applying to Initech. We have received your application.");
        assert!(!e.is_empty());
        assert!(e.iter().all(|c| c.len() <= 80));
    }
}
