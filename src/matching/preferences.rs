//! The user's job preferences: hard filters (stage 1, [`crate::matching::filter`]) and the soft
//! weights of the 8 ranking features. Stored in the store's settings (`Store::preferences`); with
//! nothing saved, [`Preferences::default`] filters nothing.

use crate::jobs::salary::CURRENCIES;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const MAX_LOCATIONS: usize = 20;
pub const MAX_LOCATION_LEN: usize = 60;
pub const MAX_TITLE_WORDS: usize = 30;
pub const MAX_TITLE_WORD_LEN: usize = 40;
pub const MAX_COMPANIES: usize = 50;
pub const MAX_COMPANY_LEN: usize = 80;
pub const MAX_WORK_REGIONS: usize = 20;
pub const MAX_MUST_HAVE: usize = 20;
pub const MAX_EXCLUDE_KEYWORDS: usize = 30;
pub const MAX_KEYWORD_LEN: usize = 40;
pub const MAX_SOURCES: usize = 50;
/// Annual salary floor bounds (in the floor's currency).
pub const MAX_SALARY_FLOOR: u64 = 1_000_000_000;

/// Seniority levels, lowest first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Intern,
    Junior,
    Mid,
    Senior,
    Staff,
    Principal,
}

impl Level {
    pub fn label(self) -> &'static str {
        match self {
            Level::Intern => "intern",
            Level::Junior => "junior",
            Level::Mid => "mid",
            Level::Senior => "senior",
            Level::Staff => "staff",
            Level::Principal => "principal",
        }
    }
}

/// The lowest annual salary worth seeing. A listing is removed only when it states a maximum
/// below this in the same currency.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SalaryFloor {
    pub amount: u64,
    /// ISO 4217 code, one of [`CURRENCIES`].
    pub currency: String,
}

/// Soft weights of the 8 ranking features (stage 3), each in [0, 1]. Defaults are the
/// hand-tuned weights; the score normalises by their sum.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Weights {
    pub skill_coverage: f64,
    pub must_have_coverage: f64,
    pub seniority_fit: f64,
    pub title_similarity: f64,
    pub location_fit: f64,
    pub recency: f64,
    pub company_preference: f64,
    pub source_quality: f64,
}

impl Default for Weights {
    fn default() -> Self {
        Weights {
            skill_coverage: 0.25,
            must_have_coverage: 0.20,
            seniority_fit: 0.10,
            title_similarity: 0.15,
            location_fit: 0.10,
            recency: 0.08,
            company_preference: 0.07,
            source_quality: 0.05,
        }
    }
}

impl Weights {
    /// (field name, value) for every feature, in a fixed order.
    pub fn as_array(&self) -> [(&'static str, f64); 8] {
        [
            ("skill_coverage", self.skill_coverage),
            ("must_have_coverage", self.must_have_coverage),
            ("seniority_fit", self.seniority_fit),
            ("title_similarity", self.title_similarity),
            ("location_fit", self.location_fit),
            ("recency", self.recency),
            ("company_preference", self.company_preference),
            ("source_quality", self.source_quality),
        ]
    }
}

/// Bounds of the rerank settings.
pub const RERANK_TOP_N: std::ops::RangeInclusive<usize> = 2..=50;
pub const RERANK_DAILY_CAP: std::ops::RangeInclusive<u32> = 1..=500;

/// The optional Claude rerank (stage 4, [`crate::matching::rerank`]). Off by default: nothing is
/// sent anywhere until the user turns it on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct RerankPrefs {
    pub enabled: bool,
    /// How many of the best stage-3 results it may reorder.
    pub top_n: usize,
    /// Provider calls per day (cache hits are free).
    pub daily_cap: u32,
}

impl Default for RerankPrefs {
    fn default() -> Self {
        RerankPrefs { enabled: false, top_n: 20, daily_cap: 20 }
    }
}

/// "Date posted" (D5): how recent a listing must be.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum PostedWithin {
    #[default]
    #[serde(rename = "any")]
    Any,
    #[serde(rename = "24h")]
    H24,
    #[serde(rename = "3d")]
    D3,
    #[serde(rename = "7d")]
    D7,
    #[serde(rename = "30d")]
    D30,
}

impl PostedWithin {
    pub const ALL: [PostedWithin; 5] = [PostedWithin::Any, PostedWithin::H24, PostedWithin::D3, PostedWithin::D7, PostedWithin::D30];

    /// The window in days (None: any date).
    pub fn days(self) -> Option<i64> {
        match self {
            PostedWithin::Any => None,
            PostedWithin::H24 => Some(1),
            PostedWithin::D3 => Some(3),
            PostedWithin::D7 => Some(7),
            PostedWithin::D30 => Some(30),
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            PostedWithin::Any => "any",
            PostedWithin::H24 => "24h",
            PostedWithin::D3 => "3d",
            PostedWithin::D7 => "7d",
            PostedWithin::D30 => "30d",
        }
    }

    /// "the past 7 days" (for reasons).
    pub fn phrase(self) -> &'static str {
        match self {
            PostedWithin::Any => "any date",
            PostedWithin::H24 => "the past 24 hours",
            PostedWithin::D3 => "the past 3 days",
            PostedWithin::D7 => "the past 7 days",
            PostedWithin::D30 => "the past 30 days",
        }
    }
}

/// Where the work happens (a preference and a listing facet).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkMode {
    Remote,
    Hybrid,
    Onsite,
}

impl WorkMode {
    pub const ALL: [WorkMode; 3] = [WorkMode::Remote, WorkMode::Hybrid, WorkMode::Onsite];

    pub fn id(self) -> &'static str {
        match self {
            WorkMode::Remote => "remote",
            WorkMode::Hybrid => "hybrid",
            WorkMode::Onsite => "onsite",
        }
    }

    /// "on-site" (for reasons).
    pub fn label(self) -> &'static str {
        match self {
            WorkMode::Remote => "remote",
            WorkMode::Hybrid => "hybrid",
            WorkMode::Onsite => "on-site",
        }
    }
}

/// The kind of contract (a preference and a listing facet).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EmploymentType {
    FullTime,
    Contract,
    PartTime,
    Internship,
}

impl EmploymentType {
    pub const ALL: [EmploymentType; 4] = [EmploymentType::FullTime, EmploymentType::Contract, EmploymentType::PartTime, EmploymentType::Internship];

    pub fn id(self) -> &'static str {
        match self {
            EmploymentType::FullTime => "full_time",
            EmploymentType::Contract => "contract",
            EmploymentType::PartTime => "part_time",
            EmploymentType::Internship => "internship",
        }
    }

    /// "full-time" (for reasons).
    pub fn label(self) -> &'static str {
        match self {
            EmploymentType::FullTime => "full-time",
            EmploymentType::Contract => "contract",
            EmploymentType::PartTime => "part-time",
            EmploymentType::Internship => "internship",
        }
    }
}

/// `Some(None)` for an explicit `null`, `Some(Some(x))` for a value; an absent field stays `None`
/// through `#[serde(default)]`.
fn double_option<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// Per-search quick filters (D8): every field is optional, and a present field overrides the
/// saved preference for this search only (origin `quick`). An explicit empty list, `"any"` or
/// `null` turns that filter off for the search.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchFilters {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub posted_within: Option<PostedWithin>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "double_option")]
    pub salary_floor: Option<Option<SalaryFloor>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub salary_required: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub work_modes: Option<Vec<WorkMode>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub employment_types: Option<Vec<EmploymentType>>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "double_option")]
    pub seniority_min: Option<Option<Level>>,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "double_option")]
    pub seniority_max: Option<Option<Level>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visa_sponsorship: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub must_have_keywords: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exclude_keywords: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sources: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_ineligible: Option<bool>,
}

impl SearchFilters {
    pub fn is_empty(&self) -> bool {
        *self == SearchFilters::default()
    }
}

/// Which filters a search took from its quick filters (origin `quick`); every other active
/// filter came from the saved preferences.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Origins {
    pub quick: std::collections::BTreeSet<crate::matching::filter::FilterKind>,
}

impl Origins {
    pub fn of(&self, kind: crate::matching::filter::FilterKind) -> crate::matching::filter::Origin {
        if self.quick.contains(&kind) {
            crate::matching::filter::Origin::Quick
        } else {
            crate::matching::filter::Origin::Preferences
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Preferences {
    /// Remote listings are welcome (wherever they are).
    pub remote_ok: bool,
    /// Only remote listings.
    pub remote_only: bool,
    /// Places the user can work on site. Empty: anywhere.
    pub locations: Vec<String>,
    pub seniority_min: Option<Level>,
    pub seniority_max: Option<Level>,
    /// Whole words or phrases; a listing whose title contains one is removed.
    pub exclude_title_words: Vec<String>,
    pub exclude_companies: Vec<String>,
    pub salary_floor: Option<SalaryFloor>,
    pub weights: Weights,
    pub rerank: RerankPrefs,
    /// Where the user may work (gazetteer codes, D3). Empty: inferred from `locations`.
    pub work_regions: Vec<String>,
    /// Hide listings restricted (with high confidence) to places the user can't work in.
    pub hide_ineligible: bool,
    pub posted_within: PostedWithin,
    /// Hide listings that state no salary.
    pub salary_required: bool,
    /// Empty: any.
    pub work_modes: Vec<WorkMode>,
    /// Empty: any.
    pub employment_types: Vec<EmploymentType>,
    /// Keep only listings that mention offering visa sponsorship.
    pub visa_sponsorship: bool,
    pub must_have_keywords: Vec<String>,
    pub exclude_keywords: Vec<String>,
    /// Feed ids or "watchlist". Empty: all.
    pub sources: Vec<String>,
    /// Not saved: the profile's places, filled in when the preferences are read for a search
    /// ([`crate::preferences_api::current`]). Used only when `work_regions` and `locations` are
    /// both empty (see [`crate::matching::eligibility::UserRegions::resolve`]).
    #[serde(skip)]
    pub profile_places: crate::matching::eligibility::ProfilePlaces,
}

impl Default for Preferences {
    fn default() -> Self {
        Preferences {
            remote_ok: true,
            remote_only: false,
            locations: vec![],
            seniority_min: None,
            seniority_max: None,
            exclude_title_words: vec![],
            exclude_companies: vec![],
            salary_floor: None,
            weights: Weights::default(),
            rerank: RerankPrefs::default(),
            work_regions: vec![],
            hide_ineligible: true,
            posted_within: PostedWithin::Any,
            salary_required: false,
            work_modes: vec![],
            employment_types: vec![],
            visa_sponsorship: false,
            must_have_keywords: vec![],
            exclude_keywords: vec![],
            sources: vec![],
            profile_places: Default::default(),
        }
    }
}

/// A rejected preference: which field, and why (shown next to that control).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PrefError {
    pub field: String,
    pub message: String,
}

impl std::fmt::Display for PrefError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.field, self.message)
    }
}

impl std::error::Error for PrefError {}

fn err(field: &str, message: impl Into<String>) -> PrefError {
    PrefError { field: field.into(), message: message.into() }
}

/// Trim, collapse inner spaces, drop case-insensitive duplicates, and enforce the bounds.
fn clean_list(field: &str, items: Vec<String>, max_items: usize, max_len: usize, what: &str) -> Result<Vec<String>, PrefError> {
    let mut seen = HashSet::new();
    let mut out = vec![];
    for raw in items {
        if raw.chars().any(char::is_control) {
            return Err(err(field, format!("{what} can't contain control characters")));
        }
        let item = raw.split_whitespace().collect::<Vec<_>>().join(" ");
        if item.is_empty() {
            return Err(err(field, format!("remove the empty {what}")));
        }
        if item.chars().count() > max_len {
            return Err(err(field, format!("each {what} can be at most {max_len} characters")));
        }
        if seen.insert(item.to_lowercase()) {
            out.push(item);
        }
    }
    if out.len() > max_items {
        return Err(err(field, format!("at most {max_items} entries")));
    }
    Ok(out)
}

fn has_duplicates<T: PartialEq>(v: &[T]) -> bool {
    v.iter().enumerate().any(|(i, x)| v[..i].contains(x))
}

impl Preferences {
    /// The normalised preferences, or the first field that is invalid.
    pub fn validate(self) -> Result<Preferences, PrefError> {
        let p = self;
        if p.remote_only && !p.remote_ok {
            return Err(err("remote_only", "remote only needs remote roles to be allowed"));
        }
        if let (Some(lo), Some(hi)) = (p.seniority_min, p.seniority_max) {
            if lo > hi {
                return Err(err("seniority_min", format!("the lowest level ({}) is above the highest ({})", lo.label(), hi.label())));
            }
        }
        let locations = clean_list("locations", p.locations, MAX_LOCATIONS, MAX_LOCATION_LEN, "location")?;
        let exclude_title_words = clean_list("exclude_title_words", p.exclude_title_words, MAX_TITLE_WORDS, MAX_TITLE_WORD_LEN, "title word")?;
        let exclude_companies = clean_list("exclude_companies", p.exclude_companies, MAX_COMPANIES, MAX_COMPANY_LEN, "company")?;
        let salary_floor = match p.salary_floor {
            None => None,
            Some(f) => {
                if f.amount == 0 || f.amount > MAX_SALARY_FLOOR {
                    return Err(err("salary_floor.amount", "enter a yearly amount above 0, or clear the floor"));
                }
                let currency = f.currency.trim().to_ascii_uppercase();
                if !CURRENCIES.contains(&currency.as_str()) {
                    return Err(err("salary_floor.currency", format!("use one of {}", CURRENCIES.join(", "))));
                }
                Some(SalaryFloor { amount: f.amount, currency })
            }
        };
        let mut work_regions: Vec<String> = vec![];
        if p.work_regions.len() > MAX_WORK_REGIONS {
            return Err(err("work_regions", format!("at most {MAX_WORK_REGIONS} regions")));
        }
        for r in &p.work_regions {
            let code = r.trim().to_ascii_uppercase();
            if !crate::matching::eligibility::gazetteer().is_known(&code) {
                return Err(err("work_regions", format!("unknown region {}; pick from the list", r.trim().chars().take(20).collect::<String>())));
            }
            if !work_regions.contains(&code) {
                work_regions.push(code);
            }
        }
        if has_duplicates(&p.work_modes) {
            return Err(err("work_modes", "choose each work mode once"));
        }
        if p.remote_only && p.work_modes.iter().any(|m| *m != WorkMode::Remote) {
            return Err(err("work_modes", "remote only allows just the remote work mode"));
        }
        if !p.remote_ok && p.work_modes == [WorkMode::Remote] {
            return Err(err("work_modes", "remote roles are not allowed; add hybrid or on-site, or allow remote roles"));
        }
        if has_duplicates(&p.employment_types) {
            return Err(err("employment_types", "choose each employment type once"));
        }
        let must_have_keywords = clean_list("must_have_keywords", p.must_have_keywords, MAX_MUST_HAVE, MAX_KEYWORD_LEN, "keyword")?;
        let exclude_keywords = clean_list("exclude_keywords", p.exclude_keywords, MAX_EXCLUDE_KEYWORDS, MAX_KEYWORD_LEN, "keyword")?;
        if p.sources.len() > MAX_SOURCES {
            return Err(err("sources", format!("at most {MAX_SOURCES} sources")));
        }
        let mut sources: Vec<String> = vec![];
        for s in &p.sources {
            let id = s.trim().to_ascii_lowercase();
            if id != "watchlist" && crate::portals::Feed::from_id(&id).is_none() {
                return Err(err("sources", format!("unknown source {}; pick from the list", s.trim().chars().take(40).collect::<String>())));
            }
            if !sources.contains(&id) {
                sources.push(id);
            }
        }
        let w = p.weights;
        for (name, v) in w.as_array() {
            if !v.is_finite() || !(0.0..=1.0).contains(&v) {
                return Err(err(&format!("weights.{name}"), "must be between 0 and 1"));
            }
        }
        if w.as_array().iter().all(|(_, v)| *v == 0.0) {
            return Err(err("weights", "at least one weight must be above 0"));
        }
        let r = p.rerank;
        if !RERANK_TOP_N.contains(&r.top_n) {
            return Err(err("rerank.top_n", format!("rerank between {} and {} listings", RERANK_TOP_N.start(), RERANK_TOP_N.end())));
        }
        if !RERANK_DAILY_CAP.contains(&r.daily_cap) {
            return Err(err("rerank.daily_cap", format!("allow between {} and {} reranks a day", RERANK_DAILY_CAP.start(), RERANK_DAILY_CAP.end())));
        }
        Ok(Preferences {
            remote_ok: p.remote_ok,
            remote_only: p.remote_only,
            locations,
            seniority_min: p.seniority_min,
            seniority_max: p.seniority_max,
            exclude_title_words,
            exclude_companies,
            salary_floor,
            weights: w,
            rerank: r,
            work_regions,
            hide_ineligible: p.hide_ineligible,
            posted_within: p.posted_within,
            salary_required: p.salary_required,
            work_modes: p.work_modes,
            employment_types: p.employment_types,
            visa_sponsorship: p.visa_sponsorship,
            must_have_keywords,
            exclude_keywords,
            sources,
            profile_places: p.profile_places,
        })
    }

    /// The effective defaults when nothing is saved (D15): [`Preferences::default`] with the
    /// rerank on when a provider is connected, unless `RESUME_RERANK_DEFAULT=off`.
    pub fn default_for(connected: bool) -> Preferences {
        let mut p = Preferences::default();
        p.rerank.enabled = connected && std::env::var("RESUME_RERANK_DEFAULT").map_or(true, |v| v.trim() != "off");
        p
    }

    /// These preferences with the per-search quick filters applied (D8), validated, and which
    /// filters came from them. A rejected merge names the field as `filters.<name>`.
    pub fn with_quick(&self, q: &SearchFilters) -> Result<(Preferences, Origins), PrefError> {
        use crate::matching::filter::FilterKind as K;
        let mut p = self.clone();
        let mut o = Origins::default();
        let mut mark = |k: K| {
            o.quick.insert(k);
        };
        if let Some(v) = q.posted_within {
            p.posted_within = v;
            mark(K::Posted);
        }
        if let Some(v) = &q.salary_floor {
            p.salary_floor = v.clone();
            mark(K::Salary);
        }
        if let Some(v) = q.salary_required {
            p.salary_required = v;
            mark(K::SalaryMissing);
        }
        if let Some(v) = &q.work_modes {
            p.work_modes = v.clone();
            mark(K::WorkMode);
        }
        if let Some(v) = &q.employment_types {
            p.employment_types = v.clone();
            mark(K::EmploymentType);
        }
        if let Some(v) = q.seniority_min {
            p.seniority_min = v;
            mark(K::Seniority);
        }
        if let Some(v) = q.seniority_max {
            p.seniority_max = v;
            mark(K::Seniority);
        }
        if let Some(v) = q.visa_sponsorship {
            p.visa_sponsorship = v;
            mark(K::Visa);
        }
        if let Some(v) = &q.must_have_keywords {
            p.must_have_keywords = v.clone();
            mark(K::MustHave);
        }
        if let Some(v) = &q.exclude_keywords {
            p.exclude_keywords = v.clone();
            mark(K::ExcludedKeyword);
        }
        if let Some(v) = &q.sources {
            p.sources = v.clone();
            mark(K::Source);
        }
        if let Some(v) = q.hide_ineligible {
            p.hide_ineligible = v;
            mark(K::Eligibility);
        }
        // A quick work-mode list may not fit a saved "remote only": the quick list wins.
        if q.work_modes.as_ref().is_some_and(|m| m.iter().any(|x| *x != WorkMode::Remote)) {
            p.remote_only = false;
        }
        let p = p.validate().map_err(|e| PrefError { field: format!("filters.{}", e.field), message: e.message })?;
        Ok((p, o))
    }

    /// The preferences that change a ranking (everything but the rerank's own settings), as
    /// stable JSON: part of the rerank cache key.
    pub fn ranking_key(&self) -> String {
        let mut p = self.clone();
        p.rerank = RerankPrefs::default();
        let key = serde_json::to_string(&p).unwrap_or_default();
        // The profile places are not serialised; they change a ranking only through the regions.
        let u = crate::matching::eligibility::UserRegions::resolve(&p);
        match u.basis {
            crate::matching::eligibility::RegionBasis::ProfileLocation | crate::matching::eligibility::RegionBasis::RecentRole => format!("{key}|regions:{}", u.codes.join(",")),
            _ => key,
        }
    }

    /// True when no hard filter is set (nothing can be removed).
    pub fn filters_nothing(&self) -> bool {
        self.remote_ok
            && !self.remote_only
            && self.locations.is_empty()
            && self.seniority_min.is_none()
            && self.seniority_max.is_none()
            && self.exclude_title_words.is_empty()
            && self.exclude_companies.is_empty()
            && self.salary_floor.is_none()
            && self.work_regions.is_empty()
            && self.posted_within == PostedWithin::Any
            && !self.salary_required
            && self.work_modes.is_empty()
            && self.employment_types.is_empty()
            && !self.visa_sponsorship
            && self.must_have_keywords.is_empty()
            && self.exclude_keywords.is_empty()
            && self.sources.is_empty()
            // The profile fallback can make the eligibility filter hide listings.
            && (self.profile_places.is_empty() || !self.hide_ineligible)
    }
}
