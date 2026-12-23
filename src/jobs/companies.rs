//! The company list (job-index phase A, D1): the verified starter list (`resources/companies.toml`,
//! built and re-checked by `scripts/verify-ats-seeds.py`), its merge into the `companies` table,
//! the watchlist as watched companies, and reading what the user typed in Add company (a board
//! link, an apply link, `ats:slug` or a name).

use crate::jobs::feeds::Ats;
use crate::store::companies::NewCompany;
use crate::store::Store;
use anyhow::{Context, Result};
use serde::Deserialize;

/// The starter list, embedded at build time.
pub const SEED_TOML: &str = include_str!("../../resources/companies.toml");

/// The starter list's categories, in the order Settings shows them; "other" is the user's.
pub const CATEGORIES: &[&str] = &["india-product", "india-fintech", "india-saas", "india-services", "global-india-office", "remote-first", "devtools", "ai", "web3", "other"];

/// One starter entry.
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
pub struct SeedCompany {
    pub name: String,
    pub ats: String,
    pub slug: String,
    pub category: String,
    #[serde(default)]
    pub region: String,
    #[serde(deserialize_with = "date_text")]
    pub verified_on: String,
    #[serde(default)]
    pub jobs_seen: u32,
    #[serde(default)]
    pub india_jobs: u32,
    #[serde(default)]
    pub remote_jobs: u32,
    #[serde(default)]
    pub frontend_jobs: u32,
}

fn date_text<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<String, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Date {
        Toml(toml::value::Datetime),
        Text(String),
    }
    Ok(match Date::deserialize(d)? {
        Date::Toml(t) => t.to_string(),
        Date::Text(s) => s,
    })
}

#[derive(Deserialize)]
struct SeedFile {
    #[serde(default)]
    company: Vec<SeedCompany>,
}

/// Parse a starter list.
pub fn parse_seed(text: &str) -> Result<Vec<SeedCompany>> {
    Ok(toml::from_str::<SeedFile>(text).context("the company starter list is not valid TOML")?.company)
}

/// The embedded starter list.
pub fn seed() -> Result<Vec<SeedCompany>> {
    parse_seed(SEED_TOML)
}

/// A valid board name for the ATS: letters, digits, `-`, `_`, `.` (not first), at most 80.
pub fn slug_ok(ats: Ats, slug: &str) -> bool {
    let _ = ats;
    !slug.is_empty() && slug.len() <= 80 && !slug.starts_with('.') && !slug.contains("..") && slug.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
}

/// Add the starter entries not in the table yet (by board). A row the user removed or paused is
/// left as it is, so an app update never brings back a company the user removed. Returns how
/// many were added.
pub fn merge_seed(db: &Store, seed: &[SeedCompany], now_ms: u64) -> Result<usize> {
    db.transaction(|db| {
        let companies = db.companies();
        let mut added = 0;
        for c in seed {
            let Some(ats) = Ats::parse(&c.ats) else { continue };
            if !slug_ok(ats, &c.slug) {
                continue;
            }
            let row = NewCompany { ats: ats.id().into(), slug: c.slug.clone(), name: c.name.clone(), category: c.category.clone(), region: c.region.clone(), origin: "seed".into() };
            if companies.insert_if_missing(&row, now_ms)? {
                added += 1;
            }
        }
        Ok(added)
    })
}

/// At start: merge the starter list, import the watchlist as watched companies (idempotent), and
/// mark a refresh left running by a crash as failed.
pub fn ensure_ready(db: &Store, seed: &[SeedCompany], now_ms: u64) -> Result<()> {
    merge_seed(db, seed, now_ms)?;
    db.transaction(|db| db.watchlist().sync())?;
    db.index_runs().close_stale(now_ms)?;
    Ok(())
}

// ------------------------------------------------------------------ Add company input

/// What the user typed in Add company.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Input {
    /// A board link, an apply link or `ats:slug`.
    Board(Ats, String),
    /// A company name, to look up in the starter list and then probe.
    Name(String),
}

/// Sites whose terms forbid automated access: their links are never fetched or added.
const NO_AUTOMATION: &[(&str, &str)] = &[
    ("linkedin.com", "LinkedIn"),
    ("naukri.com", "Naukri"),
    ("indeed.com", "Indeed"),
    ("indeed.co.in", "Indeed"),
    ("glassdoor.com", "Glassdoor"),
    ("glassdoor.co.in", "Glassdoor"),
    ("wellfound.com", "Wellfound"),
    ("angel.co", "Wellfound"),
    ("instahyre.com", "Instahyre"),
];

const MAX_INPUT: usize = 300;

/// Read Add company's input. Err is the message to show next to the field.
pub fn parse_input(raw: &str) -> std::result::Result<Input, String> {
    let t = raw.trim();
    if t.is_empty() {
        return Err("Type a company name, its careers link or ats:slug.".into());
    }
    if t.chars().count() > MAX_INPUT || t.chars().any(char::is_control) {
        return Err("That is too long for a company or a link.".into());
    }
    let lower = t.to_ascii_lowercase();
    // `ats:slug` (or a script link): a word before the colon, no "//".
    if let Some((kind, rest)) = t.split_once(':').filter(|(k, _)| !lower.contains("://") && !k.is_empty() && k.chars().all(|c| c.is_ascii_alphabetic() || c == '-')) {
        if ["javascript", "data", "file", "vbscript", "about", "blob"].contains(&kind.to_ascii_lowercase().as_str()) {
            return Err("Only web links (https://…) can be added.".into());
        }
        let Some(ats) = Ats::parse(kind) else {
            return Err("Use one of Greenhouse, Lever, Ashby, Workable or SmartRecruiters, e.g. lever:acme.".into());
        };
        let slug = rest.trim();
        if !slug_ok(ats, slug) {
            return Err("That board name has characters a board name can't have.".into());
        }
        let slug = if ats == Ats::SmartRecruiters { slug.to_string() } else { slug.to_ascii_lowercase() };
        return Ok(Input::Board(ats, slug));
    }
    let looks_like_link = lower.contains("://") || lower.starts_with("www.") || (lower.contains('.') && lower.contains('/') && !lower.contains(' '));
    if looks_like_link {
        if lower.contains("://") && !(lower.starts_with("https://") || lower.starts_with("http://")) {
            return Err("Only web links (https://…) can be added.".into());
        }
        let full = if lower.contains("://") { t.to_string() } else { format!("https://{t}") };
        let host = url::Url::parse(&full).ok().and_then(|u| u.host_str().map(str::to_ascii_lowercase)).ok_or("That link doesn't look right. Paste the whole careers link.")?;
        if let Some((_, site)) = NO_AUTOMATION.iter().find(|(d, _)| host == *d || host.ends_with(&format!(".{d}"))) {
            return Err(format!("{site} can't be added: its terms forbid automated access. Paste the company's own careers link."));
        }
        return match crate::fetch::detect_company_board(&full) {
            Some((ats, slug)) => Ok(Input::Board(Ats::parse(&ats).expect("a known ATS"), slug)),
            None => Err("That link isn't a Greenhouse, Lever, Ashby, Workable or SmartRecruiters job board. Try the company's name.".into()),
        };
    }
    if !t.chars().any(char::is_alphanumeric) {
        return Err("Type a company name, its careers link or ats:slug.".into());
    }
    Ok(Input::Name(t.chars().take(120).collect()))
}

/// Board names to try for a company name, most likely first: "Acme Labs" gives "acmelabs" and
/// "acme-labs" (at most two).
pub fn slug_variants(name: &str) -> Vec<String> {
    let base = name.trim().to_ascii_lowercase();
    let words: Vec<&str> = base.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).collect();
    let mut out: Vec<String> = vec![];
    for v in [words.concat(), words.join("-")] {
        if !v.is_empty() && !out.contains(&v) && slug_ok(Ats::Lever, &v) {
            out.push(v);
        }
    }
    out
}

/// Legal and generic suffixes left out when comparing company names.
const LEGAL: &[&str] = &["inc", "ltd", "limited", "pvt", "private", "llc", "llp", "plc", "gmbh", "technologies", "technology", "india", "group", "co", "corp", "corporation", "solutions", "services", "software", "the"];

fn core(name: &str) -> String {
    name.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty() && !LEGAL.contains(w)).collect::<Vec<_>>().concat()
}

/// The board's own company name is the typed one, give or take a legal suffix and spacing
/// ("SWIGGY" = "Swiggy", "Acme Labs Inc." = "acme labs"), so a guessed board name owned by another
/// company is not offered.
pub fn same_company(typed: &str, board: &str) -> bool {
    let (a, b) = (core(typed), core(board));
    !a.is_empty() && a == b
}

/// A starter entry whose name or board name is the typed name.
pub fn seed_match<'a>(seed: &'a [SeedCompany], typed: &str) -> Option<&'a SeedCompany> {
    let want = core(typed);
    if want.is_empty() {
        return None;
    }
    seed.iter().find(|c| core(&c.name) == want).or_else(|| seed.iter().find(|c| c.slug.to_ascii_lowercase().replace(['-', '_', '.'], "") == want))
}
