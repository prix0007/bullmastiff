//! Stage 1 of the matching pipeline: hard filters from the user's [`Preferences`].
//!
//! [`check`] decides one listing (pass or fail, with every filter it breaks); [`apply`] splits a
//! list into kept and filtered listings and counts the removals per filter. Pure: no I/O.
//! What a filter cannot check (no salary stated, no location stated) never removes a listing; it
//! becomes a note instead. Every reason and note is built only from the listing and the
//! preferences, and is checked by the central fact guard before it leaves this module.

use crate::compose::new_fact_problem;
use crate::jobsearch::Listing;
use crate::matching::eligibility::{self, UserRegions};
use crate::matching::facets::Visa;
use crate::matching::preferences::{Level, Origins, Preferences, WorkMode};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Which hard filter removed a listing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilterKind {
    Remote,
    Location,
    Seniority,
    TitleWord,
    Company,
    Salary,
    /// D3: restricted to places the user can't work in.
    Eligibility,
    /// D7: posted before the chosen window.
    Posted,
    /// D7: no salary stated while "only with salary" is on.
    SalaryMissing,
    WorkMode,
    EmploymentType,
    Visa,
    MustHave,
    ExcludedKeyword,
    Source,
}

impl FilterKind {
    /// Short name for the UI ("hidden by: location").
    pub fn label(self) -> &'static str {
        match self {
            FilterKind::Remote => "remote",
            FilterKind::Location => "location",
            FilterKind::Seniority => "seniority",
            FilterKind::TitleWord => "title word",
            FilterKind::Company => "company",
            FilterKind::Salary => "salary",
            FilterKind::Eligibility => "eligibility",
            FilterKind::Posted => "date posted",
            FilterKind::SalaryMissing => "salary not stated",
            FilterKind::WorkMode => "work mode",
            FilterKind::EmploymentType => "employment type",
            FilterKind::Visa => "visa sponsorship",
            FilterKind::MustHave => "must-have keyword",
            FilterKind::ExcludedKeyword => "excluded keyword",
            FilterKind::Source => "source",
        }
    }
}

/// Where an active filter came from: the saved preferences or this search's quick filters (D7).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Origin {
    #[default]
    Preferences,
    Quick,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reason {
    pub filter: FilterKind,
    pub message: String,
    #[serde(default)]
    pub origin: Origin,
}

/// One active filter for the chips: its kind, origin and how many listings it hid (0 included).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ActiveFilter {
    pub kind: FilterKind,
    pub origin: Origin,
    pub hidden: usize,
}

/// The stage-1 decision for one listing.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Verdict {
    pub pass: bool,
    /// Every filter the listing breaks (one per filter); empty when it passes.
    pub reasons: Vec<Reason>,
    /// What could not be checked (e.g. "salary not stated"); never removes the listing.
    pub notes: Vec<String>,
    /// The eligibility decision (D3), when the listing states a restriction.
    pub eligibility: Option<eligibility::Verdict>,
    /// Kept although it needs a move and doesn't mention visa sponsorship (fix-job-search-visa):
    /// it is ranked [`VISA_UNCLEAR_POINTS`] lower.
    pub visa_unclear: bool,
}

/// Score points a kept listing loses when it needs a move and doesn't mention visa sponsorship.
pub const VISA_UNCLEAR_POINTS: f64 = 5.0;

/// The note on a listing that needs a move and doesn't mention visa sponsorship.
pub const VISA_UNCLEAR_NOTE: &str = "visa sponsorship not mentioned";

/// Whether taking a job means working somewhere the user can't already work (fix-job-search-visa
/// D1). Visa sponsorship only matters for such a job.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Move {
    No,
    Yes,
    /// The place is missing or unclear: never a reason to hide.
    Unknown,
}

/// D1: in a saved location, or remote and open to the user (a region or time zone they are in):
/// no move. Remote but restricted to regions the user is not in, or on site or hybrid in a clear
/// place outside the user's regions: a move. Unknown regions, or an unclear place: unknown.
fn needs_move(l: &Listing, ctx: &FilterContext, is_remote: bool, in_locations: bool) -> Move {
    if in_locations {
        return Move::No;
    }
    if ctx.user.is_empty() {
        return Move::Unknown;
    }
    // A hybrid job is tied to its office even when the portal flags it remote.
    if is_remote && l.facets.work_mode != Some(WorkMode::Hybrid) {
        return match &l.eligibility {
            Some(e) if e.confidence >= eligibility::Confidence::Medium && !e.regions.is_empty() => {
                if ctx.user.region_included(&e.regions) || ctx.user.tz_included(&e.timezones) {
                    Move::No
                } else {
                    Move::Yes
                }
            }
            _ => Move::No,
        };
    }
    match eligibility::onsite_regions(&l.location, false) {
        Some(codes) if ctx.user.region_included(&codes) => Move::No,
        Some(_) => Move::Yes,
        None => Move::Unknown,
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Filtered {
    pub listing: Listing,
    pub reasons: Vec<Reason>,
}

/// The result of stage 1 over a list.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Split {
    /// Listings that pass, in their input order (each carries its notes).
    pub kept: Vec<Listing>,
    /// Removed listings with their reasons, in input order.
    pub filtered: Vec<Filtered>,
    /// How many listings each filter removed (a listing counts once per filter it breaks).
    pub counts: BTreeMap<FilterKind, usize>,
    /// Every active filter with its origin and hidden count, 0 included (for the chips).
    pub active: Vec<ActiveFilter>,
}

/// What every listing's check shares: the user's regions and the keyword phrases, worked out
/// once per run.
pub struct FilterContext {
    pub user: UserRegions,
    must: Vec<(String, Vec<String>)>,
    exclude: Vec<(String, Vec<String>)>,
}

impl FilterContext {
    pub fn new(p: &Preferences) -> FilterContext {
        let words = |v: &[String]| v.iter().map(|k| (k.to_lowercase(), tokens(k))).filter(|(_, t)| !t.is_empty()).collect();
        FilterContext { user: UserRegions::resolve(p), must: words(&p.must_have_keywords), exclude: words(&p.exclude_keywords) }
    }
}

/// The filters that can hide something with these preferences, in chip order.
pub fn active_kinds(p: &Preferences, user: &UserRegions) -> Vec<FilterKind> {
    let mut v = vec![];
    let mut on = |k: FilterKind, b: bool| {
        if b {
            v.push(k);
        }
    };
    on(FilterKind::Remote, p.remote_only || !p.remote_ok);
    on(FilterKind::Location, !p.locations.is_empty());
    on(FilterKind::Eligibility, p.hide_ineligible && !user.is_empty());
    on(FilterKind::Posted, p.posted_within.days().is_some());
    on(FilterKind::Salary, p.salary_floor.is_some());
    on(FilterKind::SalaryMissing, p.salary_required);
    on(FilterKind::WorkMode, !p.work_modes.is_empty());
    on(FilterKind::EmploymentType, !p.employment_types.is_empty());
    on(FilterKind::Seniority, p.seniority_min.is_some() || p.seniority_max.is_some());
    on(FilterKind::Visa, p.visa_sponsorship);
    on(FilterKind::MustHave, !p.must_have_keywords.is_empty());
    on(FilterKind::ExcludedKeyword, !p.exclude_keywords.is_empty());
    on(FilterKind::TitleWord, !p.exclude_title_words.is_empty());
    on(FilterKind::Company, !p.exclude_companies.is_empty());
    on(FilterKind::Source, !p.sources.is_empty());
    v
}

/// The source id a listing counts as for the source filter ("watchlist" for a company board).
pub fn source_id(source: &str) -> String {
    let s = source.trim().to_lowercase();
    match s.split_once(':') {
        Some(("greenhouse" | "greenhouse-eu" | "lever" | "lever-eu" | "ashby", _)) => "watchlist".into(),
        _ => s,
    }
}

// ------------------------------------------------------------------ words

/// Lower-case words; `+` and `#` stay part of a word ("c++", "c#").
pub(crate) fn tokens(s: &str) -> Vec<String> {
    s.split(|c: char| !(c.is_alphanumeric() || c == '+' || c == '#')).filter(|t| !t.is_empty()).map(str::to_lowercase).collect()
}

/// `needle` appears in `hay` as whole words, in order. The last word may be plural ("interns").
fn has_phrase(hay: &[String], needle: &[String]) -> bool {
    let Some((last, head)) = needle.split_last() else { return false };
    hay.windows(needle.len()).any(|w| {
        let (w_last, w_head) = w.split_last().expect("windows are non-empty");
        w_head == head && (w_last == last || *w_last == format!("{last}s") || *w_last == format!("{last}es"))
    })
}

/// Other names of the same place, so "Bengaluru" also keeps "Bangalore" listings.
const PLACE_ALIASES: &[&[&str]] = &[
    &["bengaluru", "bangalore"],
    &["gurugram", "gurgaon"],
    &["mumbai", "bombay"],
    &["chennai", "madras"],
    &["kolkata", "calcutta"],
    &["new york", "nyc"],
    &["san francisco", "sf"],
];

pub(crate) fn place_matches(location: &[String], wanted: &str) -> bool {
    let w = tokens(wanted);
    if has_phrase(location, &w) {
        return true;
    }
    let joined = w.join(" ");
    PLACE_ALIASES.iter().filter(|g| g.contains(&joined.as_str())).flat_map(|g| g.iter()).any(|alias| has_phrase(location, &tokens(alias)))
}

/// "a", "a and b", "a, b and c".
fn and_list(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} and {last}", rest.join(", ")),
    }
}

fn or_list(items: &[String]) -> String {
    match items {
        [] => String::new(),
        [one] => one.clone(),
        [rest @ .., last] => format!("{} or {last}", rest.join(", ")),
    }
}

/// 2000000 -> "2,000,000".
fn grouped(n: u64) -> String {
    let s = n.to_string();
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if i > 0 && (s.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(c);
    }
    out
}

// ------------------------------------------------------------------ seniority

const LEVEL_WORDS: &[(&str, Level)] = &[
    ("intern", Level::Intern),
    ("internship", Level::Intern),
    ("trainee", Level::Intern),
    ("junior", Level::Junior),
    ("jr", Level::Junior),
    ("graduate", Level::Junior),
    ("entry", Level::Junior),
    ("mid", Level::Mid),
    ("intermediate", Level::Mid),
    ("senior", Level::Senior),
    ("sr", Level::Senior),
    ("staff", Level::Staff),
    ("lead", Level::Staff),
    ("principal", Level::Principal),
    ("distinguished", Level::Principal),
    ("director", Level::Principal),
    ("head", Level::Principal),
    ("vp", Level::Principal),
];

/// The seniority a title names (the highest when it names several), or None.
pub fn seniority_of(title: &str) -> Option<Level> {
    let t = tokens(title);
    // "Interns" is still an internship.
    t.iter().filter_map(|w| LEVEL_WORDS.iter().find(|(k, _)| w == k || *w == format!("{k}s")).map(|(_, l)| *l)).max()
}

fn range_label(min: Option<Level>, max: Option<Level>) -> String {
    match (min, max) {
        (Some(a), Some(b)) if a == b => a.label().to_string(),
        (Some(a), Some(b)) => format!("{} to {}", a.label(), b.label()),
        (Some(a), None) => format!("{} or above", a.label()),
        (None, Some(b)) => format!("up to {}", b.label()),
        (None, None) => "any".into(),
    }
}

// ------------------------------------------------------------------ check

/// Location words that mean the role is not tied to a place ("Anywhere", "Worldwide", "WFH",
/// "Remote-first"). "Global" counts only on its own: "London (Global HQ)" is an office.
pub(crate) fn location_says_remote(loc: &[String]) -> bool {
    const WORDS: &[&str] = &["remote", "anywhere", "worldwide", "distributed", "wfh"];
    loc.iter().any(|w| WORDS.contains(&w.as_str())) || has_phrase(loc, &tokens("work from home")) || loc == ["global"]
}

/// Decide one listing against the hard filters.
pub fn check(l: &Listing, p: &Preferences) -> Verdict {
    check_with(l, p, &FilterContext::new(p))
}

/// [`check`] with the shared context worked out once.
pub fn check_with(l: &Listing, p: &Preferences, ctx: &FilterContext) -> Verdict {
    let mut reasons = vec![];
    let mut notes = vec![];
    let mut elig = None;
    let mut visa_unclear = false;
    let mut fail = |filter, message: String| reasons.push(Reason { filter, message, origin: Origin::Preferences });

    // Remote and location.
    let loc = tokens(&l.location);
    let is_remote = l.remote || location_says_remote(&loc);
    let in_locations = p.locations.iter().any(|w| place_matches(&loc, w));
    let wanted = || {
        let mut v = p.locations.clone();
        if p.remote_ok {
            v.push("remote".into());
        }
        or_list(&v)
    };
    if p.remote_only {
        if !is_remote && l.location.trim().is_empty() {
            // No place and no remote flag: remote or on-site is unknown, which never hides a listing.
            notes.push("remote or on-site not stated".into());
        } else if !is_remote {
            fail(FilterKind::Remote, "not remote; you chose remote only".into());
        }
    } else if is_remote {
        if !p.remote_ok && !in_locations {
            let msg = if p.locations.is_empty() { "remote role; you chose on-site only".to_string() } else { format!("remote role outside {}", or_list(&p.locations)) };
            fail(FilterKind::Remote, msg);
        }
    } else if !p.locations.is_empty() && !in_locations {
        if l.location.trim().is_empty() {
            notes.push("location not stated".into());
        } else {
            fail(FilterKind::Location, format!("on-site in {}, not {}", l.location.trim(), wanted()));
        }
    }

    // Seniority (only when the title names a level).
    if p.seniority_min.is_some() || p.seniority_max.is_some() {
        match seniority_of(&l.title) {
            Some(level) if p.seniority_min.is_some_and(|m| level < m) => {
                fail(FilterKind::Seniority, format!("{} is below your range ({})", level.label(), range_label(p.seniority_min, p.seniority_max)));
            }
            Some(level) if p.seniority_max.is_some_and(|m| level > m) => {
                fail(FilterKind::Seniority, format!("{} is above your range ({})", level.label(), range_label(p.seniority_min, p.seniority_max)));
            }
            Some(_) => {}
            None => notes.push("level not in the title".into()),
        }
    }

    // Excluded title words and companies (whole words).
    let title = tokens(&l.title);
    let hits: Vec<String> = p.exclude_title_words.iter().filter(|w| has_phrase(&title, &tokens(w))).cloned().collect();
    if !hits.is_empty() {
        fail(FilterKind::TitleWord, format!("title contains {}", and_list(&hits)));
    }
    let company = tokens(&l.company);
    if p.exclude_companies.iter().any(|c| has_phrase(&company, &tokens(c))) {
        fail(FilterKind::Company, format!("company {} is excluded", l.company.trim()));
    }

    // Salary floor: only a stated maximum in the same currency can remove a listing.
    if let Some(floor) = &p.salary_floor {
        match &l.salary {
            None => notes.push("salary not stated".into()),
            Some(s) if s.currency != floor.currency => {
                notes.push(format!("salary in {}, not your {} floor", s.currency, floor.currency));
            }
            Some(s) if s.max < floor.amount => fail(
                FilterKind::Salary,
                format!("salary up to {} {} is below your floor of {} {}", s.currency, grouped(s.max), floor.currency, grouped(floor.amount)),
            ),
            Some(_) => {}
        }
    }

    // Eligibility (D3): only what the listing states with medium or high confidence.
    let mut ineligible = false;
    if let Some(e) = &l.eligibility {
        let (verdict, label) = eligibility::decide(e, &ctx.user, p.hide_ineligible);
        elig = Some(verdict);
        if let Some(label) = label {
            ineligible = true;
            fail(FilterKind::Eligibility, label);
        }
    }
    // On site somewhere the user can't work (fix-d). Saved locations already decide this (the
    // location filter above), so only without them; an unclear place never hides.
    if p.hide_ineligible && p.locations.is_empty() && !is_remote && !ctx.user.is_empty() && !ineligible {
        if let Some(codes) = eligibility::onsite_regions(&l.location, l.remote) {
            if !ctx.user.region_included(&codes) {
                fail(FilterKind::Eligibility, format!("On-site in {}", l.location.trim()));
            }
        }
    }

    // Date posted.
    if let Some(window) = p.posted_within.days() {
        match l.facets.posted_days {
            Some(d) if d > window => fail(FilterKind::Posted, format!("posted {d} {} ago; you chose {}", if d == 1 { "day" } else { "days" }, p.posted_within.phrase())),
            Some(_) => {}
            None => notes.push("date not stated".into()),
        }
    }

    // Only with salary.
    if p.salary_required && l.salary.is_none() {
        fail(FilterKind::SalaryMissing, "salary not stated".into());
    }

    // Work mode and employment type: an unknown one never hides.
    if !p.work_modes.is_empty() {
        match l.facets.work_mode {
            Some(m) if !p.work_modes.contains(&m) => {
                let chosen: Vec<String> = p.work_modes.iter().map(|m| m.label().to_string()).collect();
                fail(FilterKind::WorkMode, format!("{}; you chose {}", m.label(), or_list(&chosen)));
            }
            Some(_) => {}
            None => notes.push("work mode not stated".into()),
        }
    }
    if !p.employment_types.is_empty() {
        match l.facets.employment_type {
            Some(t) if !p.employment_types.contains(&t) => {
                let chosen: Vec<String> = p.employment_types.iter().map(|t| t.label().to_string()).collect();
                fail(FilterKind::EmploymentType, format!("{}; you chose {}", t.label(), or_list(&chosen)));
            }
            Some(_) => {}
            None => notes.push("employment type not stated".into()),
        }
    }

    // Visa sponsorship (fix-job-search-visa D2): only for a job that needs a move. "Says no" hides
    // it; not mentioned keeps it with a note and a small penalty. An unclear place never hides.
    if p.visa_sponsorship && !ineligible {
        match (needs_move(l, ctx, is_remote, in_locations), l.facets.visa) {
            (Move::No, _) | (_, Some(Visa::Offered)) | (Move::Unknown, None) => {}
            (Move::Yes, Some(Visa::NotOffered)) => fail(FilterKind::Visa, "says no visa sponsorship".into()),
            (Move::Yes, None) => {
                notes.push(VISA_UNCLEAR_NOTE.into());
                visa_unclear = true;
            }
            (Move::Unknown, Some(Visa::NotOffered)) => notes.push("says no visa sponsorship".into()),
        }
    }

    // Keywords: whole words in the title, tags and description (simple plural).
    if !ctx.must.is_empty() || !ctx.exclude.is_empty() {
        let hay = tokens(&format!("{}\n{}\n{}", l.title, l.tags.join("\n"), l.description));
        let missing: Vec<String> = ctx.must.iter().filter(|(_, t)| !has_phrase(&hay, t)).map(|(k, _)| k.clone()).collect();
        if !missing.is_empty() {
            fail(FilterKind::MustHave, format!("doesn't mention {}", or_list(&missing)));
        }
        let present: Vec<String> = ctx.exclude.iter().filter(|(_, t)| has_phrase(&hay, t)).map(|(k, _)| k.clone()).collect();
        if !present.is_empty() {
            fail(FilterKind::ExcludedKeyword, format!("mentions {}", and_list(&present)));
        }
    }

    // Source: the listing's own or any portal it is also on.
    if !p.sources.is_empty() {
        let own = source_id(&l.source);
        let any = std::iter::once(own.clone()).chain(l.also_on.iter().map(|a| source_id(&a.source))).any(|s| p.sources.contains(&s));
        if !any {
            let n = p.sources.len();
            fail(FilterKind::Source, format!("from {own}; you chose {n} {}", if n == 1 { "source" } else { "sources" }));
        }
    }

    Verdict { pass: reasons.is_empty(), reasons, notes, eligibility: elig, visa_unclear }
}

/// The facts a reason may use: the listing's own fields and facets, the gazetteer labels of its
/// regions and its eligibility evidence, and the preferences (keywords, sources, the date window).
fn fact_source(l: &Listing, p: &Preferences) -> String {
    let salary = l.salary.as_ref().map(|s| format!("{} {} {}", s.currency, grouped(s.min), grouped(s.max))).unwrap_or_default();
    let floor = p.salary_floor.as_ref().map(|f| format!("{} {}", f.currency, grouped(f.amount))).unwrap_or_default();
    let g = eligibility::gazetteer();
    let elig = l
        .eligibility
        .as_ref()
        .map(|e| {
            let labels: Vec<&str> = e.regions.iter().filter_map(|c| g.label(c)).collect();
            let tzs: Vec<&str> = e.timezones.iter().map(|t| t.label.as_str()).collect();
            format!("{}\n{}\n{}", labels.join("\n"), tzs.join("\n"), e.evidence.join("\n"))
        })
        .unwrap_or_default();
    let posted = l.facets.posted_days.map(|d| format!("posted {d} days ago")).unwrap_or_default();
    format!(
        "{}\n{}\n{}\n{salary}\n{}\n{}\n{}\n{floor}\n{elig}\n{posted}\n{}\n{}\n{}\n{}\n{}\n{}\nsources {}",
        l.title,
        l.company,
        l.location,
        p.locations.join("\n"),
        p.exclude_title_words.join("\n"),
        p.exclude_companies.join("\n"),
        p.posted_within.phrase(),
        p.must_have_keywords.join("\n"),
        p.exclude_keywords.join("\n"),
        p.sources.join("\n"),
        l.source,
        l.also_on.iter().map(|a| a.source.as_str()).collect::<Vec<_>>().join("\n"),
        p.sources.len(),
    )
}

/// Run stage 1 over `listings`, every filter from the saved preferences. Reasons and notes pass
/// the fact guard; one that doesn't falls back to the bare filter name.
pub fn apply(listings: Vec<Listing>, p: &Preferences) -> Split {
    apply_with(listings, p, &Origins::default())
}

/// [`apply`] with each reason's origin (preferences or this search's quick filters) and the
/// active filters with their hidden counts.
pub fn apply_with(listings: Vec<Listing>, p: &Preferences, origins: &Origins) -> Split {
    let mut split = Split::default();
    if p.filters_nothing() {
        split.kept = listings.into_iter().map(|l| Listing { visa_unclear: false, ..l }).collect();
        return split;
    }
    let ctx = FilterContext::new(p);
    for mut l in listings {
        let mut v = check_with(&l, p, &ctx);
        let needs_guard = !v.reasons.is_empty() || !v.notes.is_empty();
        if needs_guard {
            let source = fact_source(&l, p);
            for r in &mut v.reasons {
                r.origin = origins.of(r.filter);
                if new_fact_problem(&source, &r.message).is_some() {
                    r.message = r.filter.label().to_string();
                }
            }
            v.notes.retain(|n| new_fact_problem(&source, n).is_none());
        }
        l.notes = v.notes;
        // Only a kept note can explain the penalty.
        l.visa_unclear = v.visa_unclear && l.notes.iter().any(|n| n == VISA_UNCLEAR_NOTE);
        if let (Some(e), Some(verdict)) = (l.eligibility.as_mut(), v.eligibility) {
            e.verdict = verdict;
        }
        if v.pass {
            split.kept.push(l);
        } else {
            for r in &v.reasons {
                *split.counts.entry(r.filter).or_default() += 1;
            }
            split.filtered.push(Filtered { listing: l, reasons: v.reasons });
        }
    }
    split.active = active_kinds(p, &ctx.user).into_iter().map(|kind| ActiveFilter { kind, origin: origins.of(kind), hidden: split.counts.get(&kind).copied().unwrap_or(0) }).collect();
    split
}
