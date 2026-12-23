//! Resume build options (add-resume-build-options): the page limit, a fixed headline and summary,
//! the sections to print and the profile links to leave off. Every field is optional; unset means
//! automatic (the engine's own choice, as before). The same shape is the Settings defaults and one
//! resume's own options; [`BuildOptions::over`] lays a resume's options over the defaults.
//!
//! There is no keyword-target knob: the engine has none, so none is offered.

use crate::profile::Profile;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The page limit: a number of pages, or fit content (no limit: nothing is left out for space).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pages {
    Limit(u32),
    Fit,
}

impl Serialize for Pages {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            Pages::Limit(n) => s.serialize_u32(*n),
            Pages::Fit => s.serialize_str("fit"),
        }
    }
}

impl<'de> Deserialize<'de> for Pages {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        match Value::deserialize(d)? {
            Value::String(s) if s == "fit" => Ok(Pages::Fit),
            Value::Number(n) => match n.as_u64() {
                Some(n @ 1..=3) => Ok(Pages::Limit(n as u32)),
                _ => Err(serde::de::Error::custom("the page limit is 1, 2 or 3 pages, or \"fit\" (fit content)")),
            },
            _ => Err(serde::de::Error::custom("the page limit is 1, 2 or 3 pages, or \"fit\" (fit content)")),
        }
    }
}

impl Pages {
    /// The engine's page limit (fit content: no limit).
    pub fn max_pages(self) -> u32 {
        match self {
            Pages::Limit(n) => n,
            Pages::Fit => u32::MAX,
        }
    }

    pub fn label(self) -> String {
        match self {
            Pages::Limit(1) => "1 page".into(),
            Pages::Limit(n) => format!("{n} pages"),
            Pages::Fit => "fit content".into(),
        }
    }
}

/// The settings key Settings → Resume defaults are saved under (the HUD's database).
pub const DEFAULTS_KEY: &str = "resume_defaults";

/// The Resume defaults saved in `store` (empty when none are saved or they no longer parse).
pub fn saved_in(store: &crate::store::SharedStore) -> BuildOptions {
    store.with(|s| s.settings().get_as::<BuildOptions>(DEFAULTS_KEY)).ok().flatten().unwrap_or_default()
}

/// The Resume defaults saved in the database file `db`, for the CLI: read only (the file is never
/// created, migrated or written), empty when there is no file, no settings table or nothing saved,
/// and empty when the saved value no longer parses (as the HUD reads it).
pub fn saved_at(db: &std::path::Path) -> anyhow::Result<BuildOptions> {
    use rusqlite::{Connection, OpenFlags, OptionalExtension};
    if !db.is_file() {
        return Ok(BuildOptions::default());
    }
    let conn = Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let has_table: bool = conn.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings')", [], |r| r.get(0))?;
    if !has_table {
        return Ok(BuildOptions::default());
    }
    let raw: Option<String> = conn.query_row("SELECT value FROM settings WHERE key = ?1", [DEFAULTS_KEY], |r| r.get(0)).optional()?;
    Ok(raw.and_then(|s| serde_json::from_str::<BuildOptions>(&s).ok()).unwrap_or_default())
}

/// Which sections print. A section left out of the JSON stays on.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sections {
    #[serde(default = "on")]
    pub summary: bool,
    #[serde(default = "on")]
    pub skills: bool,
    #[serde(default = "on")]
    pub experience: bool,
    #[serde(default = "on")]
    pub projects: bool,
    #[serde(default = "on")]
    pub education: bool,
    #[serde(default = "on")]
    pub certifications: bool,
}

fn on() -> bool {
    true
}

impl Default for Sections {
    fn default() -> Self {
        Sections { summary: true, skills: true, experience: true, projects: true, education: true, certifications: true }
    }
}

impl Sections {
    /// How many sections are off.
    pub fn off(&self) -> usize {
        [self.summary, self.skills, self.experience, self.projects, self.education, self.certifications].iter().filter(|x| !**x).count()
    }
}

/// The options. `None` everywhere is "automatic" (the defaults as the engine always had them).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BuildOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pages: Option<Pages>,
    /// One of the profile's headlines, as written there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headline: Option<String>,
    /// One of the profile's summaries, as written there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sections: Option<Sections>,
    /// Labels of profile links left off the resume.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hidden_links: Option<Vec<String>>,
}

impl BuildOptions {
    /// These options over `base`: each field set here wins.
    pub fn over(&self, base: &BuildOptions) -> BuildOptions {
        BuildOptions {
            pages: self.pages.or(base.pages),
            headline: self.headline.clone().or_else(|| base.headline.clone()),
            summary: self.summary.clone().or_else(|| base.summary.clone()),
            sections: self.sections.or(base.sections),
            hidden_links: self.hidden_links.clone().or_else(|| base.hidden_links.clone()),
        }
    }

    pub fn is_empty(&self) -> bool {
        *self == BuildOptions::default()
    }

    pub fn sections(&self) -> Sections {
        self.sections.unwrap_or_default()
    }

    /// Empty strings and lists are unset; text is trimmed.
    pub fn normalized(mut self) -> BuildOptions {
        self.headline = self.headline.map(|h| h.trim().to_string()).filter(|h| !h.is_empty());
        self.summary = self.summary.map(|h| h.trim().to_string()).filter(|h| !h.is_empty());
        self.hidden_links = self.hidden_links.map(|v| v.into_iter().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect::<Vec<_>>()).filter(|v| !v.is_empty());
        if self.sections == Some(Sections::default()) {
            self.sections = None;
        }
        self
    }

    /// Check the options against the profile: the headline, summary and links must be its own, and
    /// at least one content section (Experience, Projects, Skills or Education, counting only the
    /// ones the profile has content for) must stay on.
    pub fn validate(&self, p: &Profile) -> Result<(), String> {
        if let Some(h) = &self.headline {
            if !p.headlines.iter().any(|x| x.trim() == h.trim()) {
                return Err("pick one of your profile's headlines (add a new one in Settings → Profile first)".into());
            }
        }
        if let Some(s) = &self.summary {
            if !p.summaries.iter().any(|x| x.text.trim() == s.trim()) {
                return Err("pick one of your profile's summaries (add a new one in Settings → Profile first)".into());
            }
        }
        if let Some(links) = &self.hidden_links {
            if let Some(bad) = links.iter().find(|l| !p.basics.links.iter().any(|x| x.label.trim() == l.trim())) {
                return Err(format!("{:?} is not one of your profile's links", bad.chars().take(60).collect::<String>()));
            }
        }
        let s = self.sections();
        let has = available(p);
        let content = [(s.experience, has.experience), (s.projects, has.projects), (s.skills, has.skills), (s.education, has.education)];
        if content.iter().any(|(_, h)| *h) && !content.iter().any(|(on, h)| *on && *h) {
            return Err("keep at least one of Experience, Projects, Skills or Education on: a resume needs content".into());
        }
        Ok(())
    }

    /// "Uses your defaults" for no options, else "Custom: 1 page, fixed headline, 1 section off".
    pub fn label(&self) -> String {
        let mut parts: Vec<String> = vec![];
        if let Some(p) = self.pages {
            parts.push(p.label());
        }
        if self.headline.is_some() {
            parts.push("fixed headline".into());
        }
        if self.summary.is_some() {
            parts.push("fixed summary".into());
        }
        if let Some(s) = self.sections {
            match s.off() {
                0 => {}
                1 => parts.push("1 section off".into()),
                n => parts.push(format!("{n} sections off")),
            }
        }
        if let Some(l) = self.hidden_links.as_ref().filter(|l| !l.is_empty()) {
            parts.push(if l.len() == 1 { "1 link off".into() } else { format!("{} links off", l.len()) });
        }
        if parts.is_empty() {
            "Uses your defaults".into()
        } else {
            format!("Custom: {}", parts.join(", "))
        }
    }

    /// The names of the fields set here (audit entries name fields, never values).
    pub fn fields(&self) -> Vec<&'static str> {
        let mut v = vec![];
        if self.pages.is_some() {
            v.push("page limit");
        }
        if self.headline.is_some() {
            v.push("headline");
        }
        if self.summary.is_some() {
            v.push("summary");
        }
        if self.sections.is_some() {
            v.push("sections");
        }
        if self.hidden_links.is_some() {
            v.push("contact links");
        }
        v
    }
}

/// The sections the template prints that this profile has content for.
pub fn available(p: &Profile) -> Sections {
    Sections {
        summary: p.summaries.iter().any(|s| !s.text.trim().is_empty()),
        skills: p.skills.iter().any(|g| !g.items.is_empty()),
        experience: !p.experience.is_empty(),
        projects: !p.projects.is_empty(),
        education: !p.education.is_empty(),
        certifications: p.certifications.as_deref().is_some_and(|c| !c.trim().is_empty()),
    }
}

/// A stable 64-bit FNV-1a hash as 16 hex digits (stored with builds, so it must not change between
/// Rust versions the way `DefaultHasher` may).
pub fn fnv_hex(parts: &[&[u8]]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for part in parts {
        for b in part.iter().chain(std::iter::once(&0xffu8)) {
            h ^= u64::from(*b);
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    format!("{h:016x}")
}

/// The hash of a build's inputs: `<profile file>-<effective options>`, so a stale resume can say
/// which of the two changed.
pub fn inputs_hash(profile_raw: &str, effective: &BuildOptions) -> String {
    let opts = serde_json::to_string(effective).unwrap_or_default();
    format!("{}-{}", fnv_hex(&[profile_raw.as_bytes()]), fnv_hex(&[opts.as_bytes()]))
}

/// Why a resume is out of date.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Stale {
    /// The profile changed since it was built.
    Profile,
    /// Its build options (the Resume defaults or its own) changed.
    Options,
}

/// Whether a resume is out of date, and why: its recorded inputs hash differs from the current
/// one, or a build without a hash (from before hashes) is older than the profile or the defaults.
pub fn stale_reason(recorded: Option<&str>, current: &str, built_ms: Option<u64>, profile_ms: u64, defaults_ms: u64) -> Option<Stale> {
    match recorded {
        Some(h) if h == current => None,
        Some(h) => {
            let part = |x: &str| x.split_once('-').map(|(a, _)| a.to_string()).unwrap_or_else(|| x.to_string());
            Some(if part(h) != part(current) { Stale::Profile } else { Stale::Options })
        }
        None => {
            let b = built_ms?;
            if b < profile_ms {
                Some(Stale::Profile)
            } else if b < defaults_ms {
                Some(Stale::Options)
            } else {
                None
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn opts(v: Value) -> Result<BuildOptions, serde_json::Error> {
        serde_json::from_value(v)
    }

    #[test]
    fn pages_are_one_to_three_or_fit() {
        assert_eq!(opts(json!({"pages": 1})).unwrap().pages, Some(Pages::Limit(1)));
        assert_eq!(opts(json!({"pages": "fit"})).unwrap().pages, Some(Pages::Fit));
        for bad in [json!(0), json!(4), json!("two"), json!(1.5), json!(null)] {
            if bad.is_null() {
                assert_eq!(opts(json!({"pages": bad})).unwrap().pages, None);
                continue;
            }
            assert!(opts(json!({"pages": bad})).is_err(), "{bad}");
        }
        assert_eq!(serde_json::to_value(opts(json!({"pages": "fit"})).unwrap()).unwrap(), json!({"pages": "fit"}));
        assert!(opts(json!({"keywords": 25})).is_err(), "no keyword knob");
        assert!(opts(json!({"sections": {"footer": false}})).is_err());
    }

    #[test]
    fn a_resumes_options_win_over_the_defaults() {
        let d = opts(json!({"pages": 2, "headline": "A", "sections": {"projects": false}})).unwrap();
        let r = opts(json!({"pages": 1})).unwrap();
        let e = r.over(&d);
        assert_eq!(e.pages, Some(Pages::Limit(1)));
        assert_eq!(e.headline.as_deref(), Some("A"));
        assert!(!e.sections().projects && e.sections().experience);
    }

    #[test]
    fn labels() {
        assert_eq!(BuildOptions::default().label(), "Uses your defaults");
        assert_eq!(opts(json!({"pages": 1})).unwrap().label(), "Custom: 1 page");
        assert_eq!(opts(json!({"pages": 2, "sections": {"projects": false}})).unwrap().label(), "Custom: 2 pages, 1 section off");
        assert_eq!(opts(json!({"pages": "fit", "headline": "x"})).unwrap().label(), "Custom: fit content, fixed headline");
    }

    #[test]
    fn stale_by_hash_or_for_old_builds_by_time() {
        let o = BuildOptions::default();
        let one = opts(json!({"pages": 1})).unwrap();
        let h = inputs_hash("p", &o);
        assert_eq!(stale_reason(Some(&h), &h, Some(1), 99, 99), None);
        assert_eq!(stale_reason(Some(&h), &inputs_hash("q", &o), Some(100), 1, 1), Some(Stale::Profile));
        assert_eq!(stale_reason(Some(&h), &inputs_hash("p", &one), Some(100), 1, 1), Some(Stale::Options));
        assert_eq!(stale_reason(None, "x", Some(1), 2, 0), Some(Stale::Profile), "a build older than the profile");
        assert_eq!(stale_reason(None, "x", Some(3), 2, 5), Some(Stale::Options), "older than the defaults");
        assert_eq!(stale_reason(None, "x", Some(9), 2, 5), None);
        assert_eq!(stale_reason(None, "x", None, 2, 2), None, "nothing known: not flagged");
        assert_eq!(fnv_hex(&[b"abc"]), fnv_hex(&[b"abc"]));
        assert_ne!(fnv_hex(&[b"ab", b"c"]), fnv_hex(&[b"a", b"bc"]));
    }
}
