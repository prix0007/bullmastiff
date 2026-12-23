//! Stage 4, the optional Claude rerank: the configured [`Provider`] (purpose Rerank) grades each
//! of the top N stage-3 results (strong, good, fair or weak) with a one-line reason, and the
//! grades reorder the top N within a move bound (D20).
//!
//! It is guarded at every step, and on any doubt the stage-3 order stays:
//! - off unless switched on (on by default only for a new user with Claude connected, D15);
//! - only listing text (title, company, location, a description excerpt) and a profile summary
//!   without the name, employers, contacts or links ([`profile_summary`]) are sent;
//! - the answer must judge every sent listing exactly once (no unknown, duplicate, missing or
//!   filtered listing) with a valid grade, and every reason must pass the central fact guard
//!   ([`crate::ai::check_rerank`]);
//! - no listing moves more than [`RerankConfig::max_move`] places ([`order`]), and scores never
//!   change;
//! - judgments are cached per listing and profile version ([`judgment_key`]) and guarded again
//!   on use; only unjudged listings are sent, and provider calls are capped per (UTC) day;
//! - a failed call, a timeout (20 s before results, [`before_show_timeout`]), no connection or the
//!   cap reached fall back to the match-score order with a notice; a late answer is still cached.
//!
//! The HUD flow (D16): [`plan`] states the ranking step in the search response (applying cached
//! judgments inline when every one of the top N has one), then the client calls
//! `POST /api/jobs/rerank`, which runs [`run_with`] and joins a call already in flight
//! ([`Flights`]). Track A's "more results" uses [`rank_new`] on the new listings only.

use crate::ai::{check_rerank, judgment_problem, rerank_request, Provider, RerankCandidate, RerankError, RerankJudgment};
use crate::jobsearch::Listing;
use crate::keywords::Lexicon;
use crate::matching::preferences::Preferences;
use crate::profile::Profile;
use crate::store::SharedStore;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const DEFAULT_TOP_N: usize = 20;
/// The furthest a listing may move, in places.
pub const DEFAULT_MAX_MOVE: usize = 5;
/// How long an on-demand rerank waits ("Rank with Claude").
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(60);
/// How long a rerank before results waits (D19); see [`before_show_timeout`].
pub const RERANK_BEFORE_SHOW_TIMEOUT: Duration = Duration::from_secs(20);
/// Longest profile summary sent (characters).
pub const MAX_SUMMARY_CHARS: usize = 3_000;
/// Description characters sent per listing (whole words).
const DESCRIPTION_EXCERPT: usize = 1_200;
/// What the profile summary holds, exactly as the Preferences switch lists it (a test ties the two).
pub const SUMMARY_FIELDS: &str = "headlines, summary, skills, role titles";

/// What the rerank did to one listing (shown as "Reranked by Claude" with the reason).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RerankNote {
    /// The guarded one-line reason.
    pub reason: String,
    /// 1-based place in the stage-3 order.
    pub from: usize,
    /// 1-based place after the rerank.
    pub to: usize,
    /// Claude's fit grade (D20); absent on notes from before the per-listing judgments.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fit: Option<Fit>,
}

/// A per-listing fit grade (D20): strong 3, good 2, fair 1, weak 0.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Fit {
    Weak,
    Fair,
    Good,
    Strong,
}

impl Fit {
    pub fn points(self) -> u8 {
        match self {
            Fit::Strong => 3,
            Fit::Good => 2,
            Fit::Fair => 1,
            Fit::Weak => 0,
        }
    }
}

/// How `POST /api/jobs/rerank` is asked (D18, D19): before any result is shown (20 s limit) or on
/// demand ("Rank with Claude", 60 s).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RerankMode {
    BeforeShow,
    #[default]
    OnDemand,
}

/// `POST /api/jobs/rerank` body.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RerankRequest {
    pub search_id: String,
    #[serde(default)]
    pub mode: RerankMode,
}

/// The answer to the one-time Claude ranking offer (D15).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OfferAnswer {
    On,
    NotNow,
}

/// `POST /api/jobs/rerank/offer` body.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RerankOfferRequest {
    pub answer: OfferAnswer,
}

/// Why the ranking step does not run (D16).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RankSkip {
    Off,
    NotConnected,
    TooFew,
    CapReached,
    /// The search asked for `rerank: "skip"`.
    NotAsked,
}

/// How the ranking was applied without a call.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RankApplied {
    /// Every top-N listing had a cached judgment.
    Cached,
}

/// Provider calls made today and the daily cap.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RankUsage {
    pub used: u32,
    pub cap: u32,
}

/// The ranking plan in the search response (D16).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RankStep {
    pub will_run: bool,
    pub skipped: Option<RankSkip>,
    pub top_n: usize,
    pub cached: usize,
    pub to_send: usize,
    pub timeout_ms: u64,
    pub usage: RankUsage,
    pub applied: Option<RankApplied>,
}

#[derive(Clone, Debug)]
pub struct RerankConfig {
    /// How many of the best results may be reordered (the API passes the user's preference).
    pub top_n: usize,
    /// The furthest any listing may move.
    pub max_move: usize,
    /// How long to wait for the provider before keeping the stage-3 order.
    pub timeout: Duration,
}

impl Default for RerankConfig {
    fn default() -> Self {
        RerankConfig { top_n: DEFAULT_TOP_N, max_move: DEFAULT_MAX_MOVE, timeout: DEFAULT_TIMEOUT }
    }
}

/// What a rerank may use: the summary it sends, the preferences (switch, cap and the ranking
/// key), the lexicon for the guard, and today's UTC date (YYYY-MM-DD) for the cap.
pub struct RerankContext<'a> {
    pub profile_summary: &'a str,
    pub prefs: &'a Preferences,
    pub lex: &'a Lexicon,
    pub today: &'a str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RerankStatus {
    /// The switch is off: nothing was sent.
    Off,
    /// Fewer than two results: nothing to reorder.
    TooFew,
    /// No Claude connection.
    Unavailable,
    /// The daily cap is used up: no call was made.
    CapReached,
    Applied,
    /// Applied from the cache (no call).
    Cached,
    /// The answer failed a check (shape, ids, bound or fact guard).
    Invalid,
    /// The provider call failed.
    Failed,
    TimedOut,
}

impl RerankStatus {
    /// Whether trying again could help (not at the cap, not when off or unavailable).
    pub fn retry(self) -> bool {
        matches!(self, RerankStatus::Invalid | RerankStatus::Failed | RerankStatus::TimedOut)
    }

    pub fn applied(self) -> bool {
        matches!(self, RerankStatus::Applied | RerankStatus::Cached)
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct RerankOutcome {
    pub status: RerankStatus,
    /// One sentence for the UI.
    pub message: String,
    /// Provider calls made today, and the cap.
    pub used: u32,
    pub cap: u32,
    /// Listings sent to the provider (0 when every one was cached or nothing was sent).
    pub sent: usize,
    /// Top-N listings whose cached judgment was used.
    pub cached: usize,
    pub elapsed_ms: u64,
    /// The match-score order is shown instead (D19), with `notice`.
    pub fallback: bool,
    /// The D19 notice for a fallback.
    pub notice: Option<String>,
}

fn re(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("valid pattern"))
}

/// Profile text with markup, links, email addresses and phone-like numbers removed.
fn scrub(s: &str) -> String {
    static MD_LINK: OnceLock<Regex> = OnceLock::new();
    static URL: OnceLock<Regex> = OnceLock::new();
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    static PHONE: OnceLock<Regex> = OnceLock::new();
    static WEB: OnceLock<Regex> = OnceLock::new();
    let s = re(&MD_LINK, r"\[([^\]]*)\]\([^)]*\)").replace_all(s, "$1");
    let s = crate::latex::plain(&s);
    let s = re(&URL, r"(?i)\b(?:https?://|www\.)\S+").replace_all(&s, "");
    let s = re(&EMAIL, r"\S+@\S+").replace_all(&s, "");
    let s = re(&PHONE, r"\+?\d[\d ()-]{8,}\d").replace_all(&s, "");
    // Bare web addresses ("tidepool.example.com", "github.com/x"); skills such as "Next.js" are kept.
    let s = re(&WEB, r"(?i)\b[a-z0-9-]+\.(?:com|io|dev|org|net|app|ai|co|me|xyz|in)\b(?:/\S*)?").replace_all(&s, "");
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// `s` with the person's name removed: the full name and each name token of two or more letters
/// (first, middle, last), as whole words and in any case, become "The candidate".
fn without_name(s: &str, names: &[String]) -> String {
    let mut out = s.to_string();
    for n in names {
        let pattern = format!(r"(?i)\b{}\b", regex::escape(n));
        if let Ok(r) = Regex::new(&pattern) {
            out = r.replace_all(&out, "The candidate").into_owned();
        }
    }
    out
}

/// Legal suffixes a company is also named without ("Contoso Retail Ltd" is often just "Contoso Retail").
const LEGAL_SUFFIXES: &[&str] = &[
    "inc", "inc.", "incorporated", "ltd", "ltd.", "limited", "llc", "llp", "gmbh", "sas", "sarl", "sa", "ag", "bv", "nv",
    "corp", "corp.", "corporation", "co", "co.", "plc", "pvt", "pvt.", "private", "oy", "ab", "as", "srl", "spa",
];

/// Every employer in the profile, as written and without its legal suffix, longest first.
fn employer_names(p: &Profile) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for r in &p.experience {
        let full: Vec<&str> = r.company.split_whitespace().collect();
        if full.is_empty() {
            continue;
        }
        out.push(full.join(" "));
        let mut short = full.clone();
        while short.len() > 1 && short.last().is_some_and(|w| LEGAL_SUFFIXES.contains(&w.trim_end_matches(',').to_lowercase().as_str())) {
            short.pop();
        }
        out.push(short.join(" ").trim_end_matches(',').to_string());
    }
    out.retain(|c| c.chars().filter(|c| c.is_alphanumeric()).count() >= 2);
    out.sort_by_key(|x| std::cmp::Reverse(x.chars().count()));
    out.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    out
}

/// `s` with every employer (as whole words, in any case, with an "ex-" before it) replaced by
/// "a previous employer".
fn without_employers(s: &str, employers: &[String]) -> String {
    let mut out = s.to_string();
    for c in employers {
        let edge = |ch: Option<char>| if ch.is_some_and(char::is_alphanumeric) { r"\b" } else { "" };
        let pattern = format!(r"(?i)(?:\bex-)?{}{}{}", edge(c.chars().next()), regex::escape(c), edge(c.chars().last()));
        if let Ok(r) = Regex::new(&pattern) {
            out = r.replace_all(&out, "a previous employer").into_owned();
        }
    }
    out
}

/// The full name, then each token of two or more letters, longest first.
fn name_parts(p: &Profile) -> Vec<String> {
    let mut parts: Vec<String> = vec![];
    for n in [p.basics.name.trim(), p.basics.first_name.trim()] {
        if n.split_whitespace().count() > 1 {
            parts.push(n.split_whitespace().collect::<Vec<_>>().join(" "));
        }
        for t in n.split(|c: char| !c.is_alphanumeric() && c != '\'' && c != '-') {
            let t = t.trim_matches(['\'', '-']);
            if t.chars().filter(|c| c.is_alphabetic()).count() >= 2 {
                parts.push(t.to_string());
            }
        }
    }
    parts.sort_by_key(|x| std::cmp::Reverse(x.chars().count()));
    parts.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    parts
}

/// The guarded profile summary sent with a rerank: headlines, the first summary, the skills and
/// the role titles ([`SUMMARY_FIELDS`], as the Preferences switch lists them). No name (in any
/// case or part), no employer (not even one named in a headline or the summary), contacts,
/// links, bullets or tracker data.
pub fn profile_summary(p: &Profile) -> String {
    let mut lines: Vec<String> = vec![];
    lines.extend(p.headlines.iter().take(2).map(|h| scrub(h)));
    if let Some(s) = p.summaries.first() {
        lines.push(scrub(&s.text));
    }
    for g in &p.skills {
        lines.push(scrub(&format!("{}: {}", g.category, g.items.join(", "))));
    }
    let mut roles: Vec<String> = p.experience.iter().map(|r| scrub(&r.title)).filter(|t| !t.is_empty()).collect();
    roles.dedup();
    if !roles.is_empty() {
        lines.push(format!("Roles: {}", roles.join("; ")));
    }
    // Drop the name and every employer wherever they appear (e.g. "ex-Northwind Analytics" in a
    // headline, "at Acme" in the summary), before the cap.
    let names = name_parts(p);
    let employers = employer_names(p);
    let mut out = String::new();
    for l in lines.into_iter().filter(|l| !l.is_empty()) {
        let l = without_employers(&without_name(&l, &names), &employers);
        if out.chars().count() + l.chars().count() + 1 > MAX_SUMMARY_CHARS {
            break;
        }
        out.push_str(&l);
        out.push('\n');
    }
    out.trim_end().to_string()
}

/// Whole words of `s` up to `max` characters.
fn excerpt(s: &str, max: usize) -> String {
    let mut out = String::new();
    for w in s.split_whitespace() {
        if out.chars().count() + w.chars().count() + 1 > max {
            break;
        }
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(w);
    }
    out
}

/// The top `n` results as rerank candidates: exactly the text that is sent.
pub fn candidates(results: &[Listing], n: usize) -> Vec<RerankCandidate> {
    results
        .iter()
        .take(n)
        .map(|l| {
            let place = match (l.location.trim(), l.remote) {
                ("", true) => "remote".to_string(),
                (loc, true) if !loc.to_lowercase().contains("remote") => format!("{loc} (remote)"),
                (loc, _) => loc.to_string(),
            };
            let head = [l.title.trim(), l.company.trim(), place.as_str()].iter().filter(|x| !x.is_empty()).copied().collect::<Vec<_>>().join(" · ");
            RerankCandidate { id: l.id.clone(), text: format!("{head}\n{}", excerpt(&l.description, DESCRIPTION_EXCERPT)) }
        })
        .collect()
}

/// FNV-1a over `parts` from two offsets: a 128-bit hex key (a cache key, not a secret; cached
/// judgments are checked again before they are used).
fn hash128(parts: &[&str]) -> String {
    let mut out = String::new();
    for offset in [0xcbf29ce484222325u64, 0x84222325cbf29ce4u64] {
        let mut h = offset;
        for p in parts {
            for b in p.bytes().chain(std::iter::once(0x1e)) {
                h ^= b as u64;
                h = h.wrapping_mul(0x100000001b3);
            }
        }
        out += &format!("{h:016x}");
    }
    out
}

/// The profile half of a judgment's cache key (D20): a changed profile summary (a new skill, a
/// new headline) is a new version, so earlier judgments are not used.
pub fn profile_version(profile_summary: &str) -> String {
    hash128(&["rerank-v2", profile_summary])
}

/// The listing half of a judgment's cache key: its id and exactly the text that is sent.
pub fn listing_key(c: &RerankCandidate) -> String {
    hash128(&[&c.id, &c.text])
}

/// A judgment's cache key: `"j2:" + profile_version + ":" + listing_key`.
pub fn judgment_key(profile_version: &str, c: &RerankCandidate) -> String {
    format!("j2:{profile_version}:{}", listing_key(c))
}

/// The cached judgments of `cands` for this profile summary, each guarded again (a reason that
/// now fails the guard, or a row that is not a judgment of that listing, is a miss). A store
/// error reads as no cache.
pub fn cached_judgments(store: &SharedStore, cands: &[RerankCandidate], profile_summary: &str, lex: &Lexicon) -> HashMap<String, RerankJudgment> {
    let pv = profile_version(profile_summary);
    let keys: Vec<String> = cands.iter().map(|c| judgment_key(&pv, c)).collect();
    let rows: Vec<Option<RerankJudgment>> = store.with(|s| keys.iter().map(|k| s.rerank().judgment(k)).collect()).unwrap_or_default();
    cands
        .iter()
        .zip(rows)
        .filter_map(|(c, j)| {
            let j = j?;
            (j.id == c.id && judgment_problem(&j.reason, c, profile_summary, lex).is_none()).then(|| (c.id.clone(), j))
        })
        .collect()
}

/// Whether `remaining` (original indices) can still fill `slots` with every listing within
/// `max_move` of its index: earliest-deadline-first over the slots, which finds an assignment of
/// unit jobs with release (index − bound) and deadline (index + bound) whenever one exists.
fn feasible(remaining: &[usize], slots: &[usize], max_move: usize) -> bool {
    let mut left: Vec<usize> = remaining.to_vec();
    for &slot in slots {
        let Some(pos) = left.iter().enumerate().filter(|(_, &x)| x <= slot + max_move).min_by_key(|(_, &x)| x).map(|(p, _)| p) else {
            return false;
        };
        if slot > left[pos] + max_move {
            return false;
        }
        left.swap_remove(pos);
    }
    left.is_empty()
}

/// Reorder `results` by Claude's grades (D20) and note every judged listing's reason, grade
/// and move ([`RerankNote`]), also when it did not move. Listings without a judgment keep their
/// slots. A bounded greedy over the judged listings' slots: each slot in order takes the
/// remaining listing with the highest grade (ties to the lower stage-3 index) among those within
/// `max_move` places, provided every other listing can still be placed within the bound
/// afterwards ([`feasible`]); otherwise the next best. With every listing judged this is the
/// design's rule (a listing `max_move` places behind is taken first), and it also holds when
/// unjudged listings leave gaps between the slots.
///
/// No listing moves more than `max_move` places, the result is deterministic, and no listing is
/// added, dropped or rescored.
pub fn order(results: &mut [Listing], judgments: &[RerankJudgment], max_move: usize) {
    let by_id: HashMap<&str, &RerankJudgment> = judgments.iter().map(|j| (j.id.as_str(), j)).collect();
    let slots: Vec<usize> = results.iter().enumerate().filter(|(_, l)| by_id.contains_key(l.id.as_str())).map(|(i, _)| i).collect();
    if slots.is_empty() {
        return;
    }
    let grade = |i: usize| by_id.get(results[i].id.as_str()).map_or(0, |j| j.fit.points());
    let mut remaining: Vec<usize> = slots.clone();
    let mut placed: Vec<(usize, usize)> = Vec::with_capacity(slots.len()); // (slot, original index)
    for (k, &slot) in slots.iter().enumerate() {
        let mut cands: Vec<usize> = remaining.iter().copied().filter(|&x| x <= slot + max_move && slot <= x + max_move).collect();
        cands.sort_by(|&a, &b| grade(b).cmp(&grade(a)).then(a.cmp(&b)));
        let pick = cands
            .iter()
            .copied()
            .find(|&c| {
                let rest: Vec<usize> = remaining.iter().copied().filter(|&x| x != c).collect();
                feasible(&rest, &slots[k + 1..], max_move)
            })
            // The identity is always feasible, so a choice exists; keep the slot's own listing if not.
            .unwrap_or_else(|| remaining.iter().copied().min().unwrap_or(slot));
        remaining.retain(|&x| x != pick);
        placed.push((slot, pick));
    }
    let moved: Vec<(usize, Listing)> = placed
        .into_iter()
        .map(|(slot, i)| {
            let mut l = results[i].clone();
            if let Some(j) = by_id.get(l.id.as_str()) {
                l.rerank = Some(RerankNote { reason: j.reason.clone(), from: i + 1, to: slot + 1, fit: Some(j.fit) });
            }
            (slot, l)
        })
        .collect();
    for (slot, l) in moved {
        results[slot] = l;
    }
}

const KEPT: &str = "showing the match-score order";

/// The D19 notice shown with the match-score order when the ranking was not used.
fn notice(status: RerankStatus, used: u32, cap: u32, why: &str, timeout: Duration) -> Option<String> {
    Some(match status {
        RerankStatus::TimedOut => format!("Claude took longer than {} s, so results are in match-score order.", timeout.as_secs_f64().ceil() as u64),
        RerankStatus::CapReached => format!("Daily Claude ranking limit reached ({used} of {cap}, resets 00:00 UTC); {KEPT}."),
        RerankStatus::Failed | RerankStatus::Invalid => format!("Claude's ranking couldn't be used ({why}); {KEPT}."),
        RerankStatus::Unavailable => format!("Claude isn't connected; {KEPT}."),
        _ => return None,
    })
}

/// The longest a before-results ranking waits ([`RERANK_BEFORE_SHOW_TIMEOUT`]); tests may
/// shorten or lengthen it with `RESUME_RERANK_TIMEOUT_MS` (1 ms to 120 s).
pub fn before_show_timeout() -> Duration {
    std::env::var("RESUME_RERANK_TIMEOUT_MS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|ms| (1..=120_000).contains(ms))
        .map_or(RERANK_BEFORE_SHOW_TIMEOUT, Duration::from_millis)
}

/// How long `POST /api/jobs/rerank` waits in `mode`: 20 s before results, 60 s on demand.
pub fn timeout_for(mode: RerankMode) -> Duration {
    match mode {
        RerankMode::BeforeShow => before_show_timeout(),
        RerankMode::OnDemand => DEFAULT_TIMEOUT,
    }
}

/// Why a call gave no judgments: the provider's answer, or the daily cap (so a request that joined
/// it reports the cap at once instead of waiting).
#[derive(Clone, Debug)]
enum CallError {
    Rerank(RerankError),
    Cap,
}

type CallResult = Result<Vec<RerankJudgment>, CallError>;

/// One provider call in progress: its answer, once checked and cached, and who waits for it.
struct Pending {
    done: Mutex<Option<CallResult>>,
    ready: Condvar,
}

impl Pending {
    fn finish(&self, r: CallResult) {
        *self.done.lock().unwrap_or_else(|e| e.into_inner()) = Some(r);
        self.ready.notify_all();
    }

    /// The answer, or None if it did not come within `timeout`.
    fn wait(&self, timeout: Duration) -> Option<CallResult> {
        let guard = self.done.lock().unwrap_or_else(|e| e.into_inner());
        let (guard, _) = self.ready.wait_timeout_while(guard, timeout, |d| d.is_none()).unwrap_or_else(|e| e.into_inner());
        guard.clone()
    }
}

/// Rankings in flight, keyed by search and the listings sent (D18): a Retry or "Rank with
/// Claude" for the same search joins the running call instead of paying twice, and a new
/// search's ranking never waits for an old one. An entry is removed when its call ends, and a
/// new search's first call drops the older searches' entries (their calls keep running and still
/// cache their answers, but can no longer be joined: those searches are stale). At most
/// [`MAX_IN_FLIGHT`] joinable calls and [`MAX_RUNNING`] provider threads exist at once.
#[derive(Clone, Default)]
pub struct Flights {
    map: Arc<Mutex<HashMap<String, Arc<Pending>>>>,
    running: Arc<std::sync::atomic::AtomicUsize>,
}

/// Joinable calls for the latest search (one per distinct set of listings sent).
pub const MAX_IN_FLIGHT: usize = 4;
/// Provider threads for rankings at once, old searches' included (each ends with its provider
/// call, at most the provider's own timeout).
pub const MAX_RUNNING: usize = 12;

/// Counts a running provider thread until dropped (also when the thread panics).
struct Running(Arc<std::sync::atomic::AtomicUsize>);
impl Drop for Running {
    fn drop(&mut self) {
        self.0.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

impl Flights {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Pending>>> {
        self.map.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Joinable calls now.
    pub fn len(&self) -> usize {
        self.lock().len()
    }

    /// Provider threads running now.
    pub fn running(&self) -> usize {
        self.running.load(std::sync::atomic::Ordering::SeqCst)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Where a call may be joined: the in-flight map and the search it belongs to.
pub struct Flight<'a> {
    pub flights: &'a Flights,
    pub search_id: &'a str,
}

/// Run the rerank on `results` (stage-3 order, best first). On anything but success the order
/// and every listing are left exactly as they were.
pub fn run(results: &mut Vec<Listing>, provider: Option<Arc<dyn Provider>>, store: &SharedStore, cfg: &RerankConfig, ctx: &RerankContext) -> RerankOutcome {
    run_with(results, provider, store, cfg, ctx, None)
}

/// [`run`], joining a call for the same search and listings already in `flight` (D18).
///
/// Cached judgments of the top N are used first (guarded again); only the listings without one
/// are sent, in one call that counts once against the daily cap. The call runs on its own
/// thread, which checks and caches the answer itself: an answer that comes after the timeout (or
/// after the client went away) is still cached for the next search, but not applied here.
pub fn run_with(results: &mut Vec<Listing>, provider: Option<Arc<dyn Provider>>, store: &SharedStore, cfg: &RerankConfig, ctx: &RerankContext, flight: Option<Flight>) -> RerankOutcome {
    let started = Instant::now();
    let cap = ctx.prefs.rerank.daily_cap;
    let used = || store.with(|s| s.rerank().used(ctx.today)).unwrap_or(0);
    let mut sent = 0usize;
    let done = |status: RerankStatus, message: String, why: &str, sent: usize, cached: usize| {
        let used = used();
        let notice = notice(status, used, cap, why, cfg.timeout);
        RerankOutcome { status, message, used, cap, sent, cached, elapsed_ms: started.elapsed().as_millis() as u64, fallback: notice.is_some(), notice }
    };
    if !ctx.prefs.rerank.enabled {
        return done(RerankStatus::Off, "The Claude rerank is off (Settings → Preferences); nothing was sent.".into(), "", 0, 0);
    }
    let n = cfg.top_n.min(results.len());
    if n < 2 {
        return done(RerankStatus::TooFew, "Nothing to rerank: fewer than two results.".into(), "", 0, 0);
    }
    let cands = candidates(results, n);
    let mut judged = cached_judgments(store, &cands, ctx.profile_summary, ctx.lex);
    let cached = judged.len();
    let missing: Vec<RerankCandidate> = cands.iter().filter(|c| !judged.contains_key(&c.id)).cloned().collect();
    let apply = |results: &mut Vec<Listing>, judged: &HashMap<String, RerankJudgment>| {
        let js: Vec<RerankJudgment> = judged.values().cloned().collect();
        order(&mut results[..n], &js, cfg.max_move);
    };
    if missing.is_empty() {
        apply(results, &judged);
        return done(RerankStatus::Cached, format!("Reranked the top {n} by Claude (saved rankings, no new request)."), "", 0, cached);
    }
    // A call for the same search and listings may already be running: join it.
    let flight_key = flight.as_ref().map(|f| format!("{}:{}", f.search_id, hash128(&missing.iter().map(|c| c.id.as_str()).collect::<Vec<_>>())));
    // Look up and register under one lock, so two requests for the same listings make one call.
    let fresh = Arc::new(Pending { done: Mutex::new(None), ready: Condvar::new() });
    let mut joined = None;
    if let (Some(f), Some(k)) = (&flight, &flight_key) {
        let mut map = f.flights.lock();
        if let Some(p) = map.get(k) {
            joined = Some(p.clone());
        } else if provider.is_some() {
            // Older searches' calls can't be joined any more (a stale search id is refused).
            let mine = format!("{}:", f.search_id);
            map.retain(|key, _| key.starts_with(&mine));
            if map.len() >= MAX_IN_FLIGHT || f.flights.running() >= MAX_RUNNING {
                drop(map);
                return done(RerankStatus::Failed, format!("Rerank failed: too many rankings are running; try again in a moment; {KEPT}."), "too many rankings are running", 0, cached);
            }
            map.insert(k.clone(), fresh.clone());
        }
    }
    let pending = if let Some(p) = joined {
        p
    } else {
        let Some(provider) = provider else {
            return done(RerankStatus::Unavailable, format!("Connect Claude in Settings → Connections to use the rerank; {KEPT}."), "", 0, cached);
        };
        let pending = fresh;
        // No call after all: anyone who joined meanwhile gets the same answer at once.
        let forget = |why: CallError| {
            if let (Some(f), Some(k)) = (&flight, &flight_key) {
                f.flights.lock().remove(k);
            }
            pending.finish(Err(why));
        };
        match store.with(|s| s.rerank().try_use(ctx.today, cap)) {
            Ok(true) => {}
            Ok(false) => {
                forget(CallError::Cap);
                return done(RerankStatus::CapReached, format!("Daily rerank cap reached ({} of {cap} used today, resets at 00:00 UTC); {KEPT}.", used()), "", 0, cached);
            }
            Err(e) => {
                forget(CallError::Rerank(RerankError::Call("could not read today's usage".into())));
                return done(RerankStatus::Failed, format!("Rerank failed: could not read today's usage ({e}); {KEPT}."), "could not read today's usage", 0, cached);
            }
        }
        sent = missing.len();
        let req = rerank_request(&missing, ctx.profile_summary);
        let (summary, lex, store, p) = (ctx.profile_summary.to_string(), ctx.lex.clone(), store.clone(), pending.clone());
        let unregister = flight.as_ref().zip(flight_key.clone()).map(|(f, k)| (f.flights.clone(), k));
        let running = flight.as_ref().map(|f| {
            f.flights.running.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            Running(f.flights.running.clone())
        });
        std::thread::spawn(move || {
            let _running = running;
            // The answer is checked and cached here, so a late one still saves the next search a call.
            let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| provider.complete(&req))).unwrap_or_else(|_| Err(anyhow::anyhow!("the provider stopped unexpectedly")));
            let r = match answer {
                Ok(v) => check_rerank(&v, &missing, &summary, &lex),
                Err(e) => Err(RerankError::Call(format!("{e:#}").chars().take(300).collect())),
            };
            let r = r.map_err(CallError::Rerank);
            if let Ok(js) = &r {
                let pv = profile_version(&summary);
                let rows: Vec<(String, RerankJudgment)> = js.iter().filter_map(|j| missing.iter().find(|c| c.id == j.id).map(|c| (judgment_key(&pv, c), j.clone()))).collect();
                let _ = store.with(|s| s.rerank().put_judgments(&rows));
            }
            if let Some((flights, k)) = unregister {
                let mut map = flights.lock();
                if map.get(&k).is_some_and(|x| Arc::ptr_eq(x, &p)) {
                    map.remove(&k);
                }
            }
            p.finish(r);
        });
        pending
    };
    let answer = match pending.wait(cfg.timeout) {
        Some(a) => a,
        None => return done(RerankStatus::TimedOut, format!("The rerank timed out after {}s; {KEPT}.", cfg.timeout.as_secs_f32().ceil() as u64), "", sent, cached),
    };
    match answer {
        Ok(js) => {
            judged.extend(js.into_iter().filter(|j| cands.iter().any(|c| c.id == j.id)).map(|j| (j.id.clone(), j)));
            apply(results, &judged);
            done(RerankStatus::Applied, format!("Reranked the top {n} by Claude."), "", sent, cached)
        }
        Err(CallError::Cap) => done(RerankStatus::CapReached, format!("Daily rerank cap reached ({} of {cap} used today, resets at 00:00 UTC); {KEPT}.", used()), "", sent, cached),
        Err(CallError::Rerank(RerankError::Call(e))) => done(RerankStatus::Failed, format!("Rerank failed: {e}; {KEPT}."), &e.chars().take(120).collect::<String>(), sent, cached),
        Err(CallError::Rerank(RerankError::Invalid(e))) => done(RerankStatus::Invalid, format!("Rerank not applied: {e}; {KEPT}."), &e.chars().take(120).collect::<String>(), sent, cached),
    }
}

/// Apply the cached judgments of the top N to `results` without any call (a refilter, D8), and
/// return how many of the top N have none ("Rank N more with Claude").
pub fn apply_cached(results: &mut [Listing], store: &SharedStore, cfg: &RerankConfig, ctx: &RerankContext) -> usize {
    let n = cfg.top_n.min(results.len());
    if n < 2 {
        return 0;
    }
    let cands = candidates(results, n);
    let judged = cached_judgments(store, &cands, ctx.profile_summary, ctx.lex);
    let js: Vec<RerankJudgment> = judged.into_values().collect();
    order(&mut results[..n], &js, cfg.max_move);
    n - js.len()
}

/// The ranking plan of a HUD search (D14, D16), made after stage 3 and without any call.
///
/// The step is skipped when the search asked to skip it, the rerank is off, Claude is not
/// connected, fewer than two results remain, or (with listings still to send) the daily cap is
/// used up. When every one of the top N already has a cached judgment, they are applied to
/// `results` here (`applied: "cached"`, nothing sent or counted). Otherwise `results` is left in
/// the stage-3 order and `will_run` asks the client to call `POST /api/jobs/rerank`.
pub fn plan(results: &mut [Listing], asked: bool, connected: bool, store: &SharedStore, cfg: &RerankConfig, ctx: &RerankContext) -> RankStep {
    let cap = ctx.prefs.rerank.daily_cap;
    let used = store.with(|s| s.rerank().used(ctx.today)).unwrap_or(0);
    let mut step = RankStep { top_n: cfg.top_n, timeout_ms: cfg.timeout.as_millis() as u64, usage: RankUsage { used, cap }, ..RankStep::default() };
    let n = cfg.top_n.min(results.len());
    step.skipped = if !asked {
        Some(RankSkip::NotAsked)
    } else if !ctx.prefs.rerank.enabled {
        Some(RankSkip::Off)
    } else if !connected {
        Some(RankSkip::NotConnected)
    } else if n < 2 {
        Some(RankSkip::TooFew)
    } else {
        None
    };
    if step.skipped.is_some() {
        return step;
    }
    let cands = candidates(results, n);
    let judged = cached_judgments(store, &cands, ctx.profile_summary, ctx.lex);
    step.cached = judged.len();
    step.to_send = n - judged.len();
    if step.to_send == 0 {
        let js: Vec<RerankJudgment> = judged.into_values().collect();
        order(&mut results[..n], &js, cfg.max_move);
        step.applied = Some(RankApplied::Cached);
        return step;
    }
    if used >= cap {
        step.skipped = Some(RankSkip::CapReached);
        return step;
    }
    step.will_run = true;
    step
}

/// The ranking plan for listings added to a search that is already on screen (Track A's
/// `POST /api/jobs/search/more`, D25): pass only the NEW listings, never the rows already shown,
/// so cached judgments reorder them among themselves and the step sends only them. It is
/// [`plan`] over `new`; the handler then makes `new` the search's rerank scope
/// (`JobSearchState::set_rank_scope`) so `POST /api/jobs/rerank` ranks only them.
pub fn rank_new(new: &mut [Listing], asked: bool, connected: bool, store: &SharedStore, cfg: &RerankConfig, ctx: &RerankContext) -> RankStep {
    plan(new, asked, connected, store, cfg, ctx)
}

/// Today's UTC date as YYYY-MM-DD (the cap's day).
pub fn today_utc() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    civil_date((secs / 86_400) as i64)
}

/// Days since 1970-01-01 to YYYY-MM-DD (proleptic Gregorian).
pub fn civil_date(days: i64) -> String {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!("{y:04}-{m:02}-{d:02}")
}
