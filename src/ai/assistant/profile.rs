//! Profile actions (add-assistant D7): `profile.add`, `profile.update`, `profile.remove` and
//! `profile.move` over every section of `profile.toml`.
//!
//! [`prepare`] checks an action's arguments against the current profile and returns a
//! [`ProfileChange`] that names its target by a [`Fp`] fingerprint (the role's title, company and
//! dates; a bullet's text; ...), never by index alone. [`apply`] resolves the fingerprint on the
//! profile as it is now, so accepts made in between (which move indices) can't misdirect it, and
//! edits the file with `toml_edit` (comments and order kept), re-parsing the result.

use super::{Card, GuardItem};
use crate::overrides::Reindex;
use crate::profile::{Link, Profile};
use crate::profile_sources::{aot_in, basics_table, set_str, write_links};
use serde::{Deserialize, Serialize};
use regex::Regex;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::OnceLock;
use toml_edit::{value, Array, ArrayOfTables, DocumentMut, Item, Table};

/// Longest one-line field (characters).
pub const FIELD_CHARS: usize = 300;
/// Longest bullet or summary (characters).
pub const TEXT_CHARS: usize = 2_000;
/// Most bullets a new role or project may carry.
pub const NEW_BULLETS: usize = 8;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Add,
    Update,
    Remove,
    Move,
}

impl Kind {
    pub fn from_action(name: &str) -> Option<Kind> {
        match name {
            "profile.add" => Some(Kind::Add),
            "profile.update" => Some(Kind::Update),
            "profile.remove" => Some(Kind::Remove),
            "profile.move" => Some(Kind::Move),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Section {
    Basics,
    Headline,
    Summary,
    SkillGroup,
    Role,
    Bullet,
    Education,
    Project,
    ProjectBullet,
    Link,
    Certifications,
}

impl Section {
    fn parse(s: &str) -> Option<Section> {
        Some(match s {
            "basics" => Section::Basics,
            "headline" => Section::Headline,
            "summary" => Section::Summary,
            "skill_group" => Section::SkillGroup,
            "role" => Section::Role,
            "bullet" => Section::Bullet,
            "education" => Section::Education,
            "project" => Section::Project,
            "project_bullet" => Section::ProjectBullet,
            "link" => Section::Link,
            "certifications" => Section::Certifications,
            _ => return None,
        })
    }
}

/// What a change targets, by content (resolved again at apply time).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Fp {
    Basics { field: String },
    Headline { text: String },
    Summary { text: String },
    SkillGroup { category: String },
    Role { title: String, company: String, dates: String },
    Bullet { role: Box<Fp>, text: String },
    Education { school: String, degree: String, dates: String },
    Project { name: String },
    ProjectBullet { project: String, text: String },
    Link { url: String },
    Certifications,
}

/// A checked profile action, ready to apply.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProfileChange {
    pub kind: Kind,
    pub section: Section,
    /// The item changed, removed or moved; for an added bullet, its role or project.
    pub target: Option<Fp>,
    pub fields: BTreeMap<String, String>,
    pub to: Option<usize>,
}

/// Why an apply wrote nothing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ApplyError {
    /// The target is gone or no longer unique.
    Stale(String),
    Invalid(String),
}

// ------------------------------------------------------------------ refs and lookup

fn n(s: &str) -> Result<usize, String> {
    s.parse::<usize>().map_err(|_| format!("bad index {s:?}"))
}

/// `role/0`, `exp/0/b/1`, `edu/2`, `proj/0`, `proj/0/b/1`, `link/3`, `headline/0`, `summary/1`,
/// `skillgroup/2`, `basics/name`, `certifications`.
fn parse_ref(r: &str) -> Result<Vec<String>, String> {
    let parts: Vec<String> = r.trim().split('/').map(str::to_string).collect();
    if parts.is_empty() || parts.iter().any(|p| p.is_empty()) {
        return Err(format!("unknown ref {:?}", clip(r)));
    }
    Ok(parts)
}

fn clip(s: &str) -> String {
    s.chars().take(60).collect()
}

fn role_fp(p: &Profile, i: usize) -> Result<Fp, String> {
    let r = p.experience.get(i).ok_or_else(|| format!("there is no role {i}"))?;
    Ok(Fp::Role { title: r.title.clone(), company: r.company.clone(), dates: r.dates.clone() })
}

/// The fingerprint of the item `r` names in `p`, checked to exist and to match `section`.
fn fp_of(p: &Profile, section: Section, r: &str) -> Result<Fp, String> {
    let parts = parse_ref(r)?;
    let s: Vec<&str> = parts.iter().map(String::as_str).collect();
    let miss = || format!("there is no {}", clip(r));
    let fp = match (section, s.as_slice()) {
        (Section::Basics, ["basics", f]) if matches!(*f, "name" | "location" | "email" | "phone") => Fp::Basics { field: f.to_string() },
        (Section::Basics, ["basics", _]) => return Err("only the name, location, email and phone can be changed here".into()),
        (Section::Headline, ["headline", i]) => Fp::Headline { text: p.headlines.get(n(i)?).ok_or_else(miss)?.clone() },
        (Section::Summary, ["summary", i]) => Fp::Summary { text: p.summaries.get(n(i)?).ok_or_else(miss)?.text.clone() },
        (Section::SkillGroup, ["skillgroup", i]) => Fp::SkillGroup { category: p.skills.get(n(i)?).ok_or_else(miss)?.category.clone() },
        (Section::Role | Section::Bullet, ["role", i]) => role_fp(p, n(i)?)?,
        (Section::Bullet, ["exp", r, "b", b]) => {
            let role = role_fp(p, n(r)?)?;
            let text = p.experience[n(r)?].bullets.get(n(b)?).ok_or_else(miss)?.text.clone();
            Fp::Bullet { role: Box::new(role), text }
        }
        (Section::Education, ["edu", i]) => {
            let e = p.education.get(n(i)?).ok_or_else(miss)?;
            Fp::Education { school: e.school.clone(), degree: e.degree.clone(), dates: e.dates.clone() }
        }
        (Section::Project | Section::ProjectBullet, ["proj", i]) => Fp::Project { name: p.projects.get(n(i)?).ok_or_else(miss)?.name.clone() },
        (Section::ProjectBullet, ["proj", i, "b", b]) => {
            let x = p.projects.get(n(i)?).ok_or_else(miss)?;
            Fp::ProjectBullet { project: x.name.clone(), text: x.bullets.get(n(b)?).ok_or_else(miss)?.clone() }
        }
        (Section::Link, ["link", i]) => Fp::Link { url: p.basics.links.get(n(i)?).ok_or_else(miss)?.url.clone() },
        (Section::Certifications, ["certifications"]) => Fp::Certifications,
        _ => return Err(format!("{} is not a {} ref", clip(r), section_word(section))),
    };
    Ok(fp)
}

fn unique(hits: Vec<usize>, what: &str) -> Result<usize, ApplyError> {
    match hits.as_slice() {
        [i] => Ok(*i),
        [] => Err(ApplyError::Stale(format!("{what} is no longer in your profile"))),
        _ => Err(ApplyError::Stale(format!("{what} is in your profile more than once; edit it by hand"))),
    }
}

/// Where `fp` is in `p` now: (index, sub-index for a bullet).
fn locate(p: &Profile, fp: &Fp) -> Result<(usize, Option<usize>), ApplyError> {
    let pos = |v: Vec<bool>| v.into_iter().enumerate().filter(|(_, b)| *b).map(|(i, _)| i).collect::<Vec<_>>();
    Ok(match fp {
        Fp::Basics { .. } | Fp::Certifications => (0, None),
        Fp::Headline { text } => (unique(pos(p.headlines.iter().map(|h| h == text).collect()), "That headline")?, None),
        Fp::Summary { text } => (unique(pos(p.summaries.iter().map(|s| s.text == *text).collect()), "That summary")?, None),
        Fp::SkillGroup { category } => (unique(pos(p.skills.iter().map(|g| g.category == *category).collect()), "That skill group")?, None),
        Fp::Role { title, company, dates } => {
            (unique(pos(p.experience.iter().map(|r| (&r.title, &r.company, &r.dates) == (title, company, dates)).collect()), "That role")?, None)
        }
        Fp::Bullet { role, text } => {
            let (r, _) = locate(p, role)?;
            let b = unique(pos(p.experience[r].bullets.iter().map(|b| b.text == *text).collect()), "That bullet")?;
            (r, Some(b))
        }
        Fp::Education { school, degree, dates } => {
            (unique(pos(p.education.iter().map(|e| (&e.school, &e.degree, &e.dates) == (school, degree, dates)).collect()), "That education entry")?, None)
        }
        Fp::Project { name } => (unique(pos(p.projects.iter().map(|x| x.name == *name).collect()), "That project")?, None),
        Fp::ProjectBullet { project, text } => {
            let (i, _) = locate(p, &Fp::Project { name: project.clone() })?;
            (i, Some(unique(pos(p.projects[i].bullets.iter().map(|b| b == text).collect()), "That project bullet")?))
        }
        Fp::Link { url } => (unique(pos(p.basics.links.iter().map(|l| l.url == *url).collect()), "That link")?, None),
    })
}

// ------------------------------------------------------------------ arguments

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Args {
    section: String,
    #[serde(default)]
    target: Option<String>,
    #[serde(default)]
    fields: BTreeMap<String, Value>,
    #[serde(default)]
    to: Option<usize>,
}

/// The fields each section takes, and which are required on add.
fn field_spec(s: Section) -> (&'static [&'static str], &'static [&'static str]) {
    match s {
        Section::Basics => (&["text"], &["text"]),
        Section::Headline | Section::Summary | Section::Bullet | Section::ProjectBullet | Section::Certifications => (&["text"], &["text"]),
        Section::SkillGroup => (&["category", "items"], &["category", "items"]),
        Section::Role => (&["title", "company", "location", "dates", "bullets"], &["title", "company", "dates", "bullets"]),
        Section::Education => (&["school", "degree", "location", "dates"], &["school", "degree", "dates"]),
        Section::Project => (&["name", "stack", "dates", "bullets"], &["name", "bullets"]),
        Section::Link => (&["label", "url"], &["url"]),
    }
}

fn is_long(section: Section, key: &str) -> bool {
    matches!((section, key), (Section::Summary | Section::Bullet | Section::ProjectBullet | Section::Certifications, "text") | (_, "bullets"))
}

/// A field as a checked string (one line unless it is long text; no control characters).
fn clean_field(section: Section, key: &str, v: &Value) -> Result<String, String> {
    let raw = match v {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(|x| x.as_str().map(str::to_string).ok_or_else(|| format!("{key} must be text"))).collect::<Result<Vec<_>, _>>()?.join(if key == "items" { ", " } else { "\n" }),
        _ => return Err(format!("{key} must be text")),
    };
    let t = raw.trim().to_string();
    let long = is_long(section, key);
    let max = if long { TEXT_CHARS * if key == "bullets" { NEW_BULLETS } else { 1 } } else { FIELD_CHARS };
    if t.is_empty() {
        return Err(format!("{key} is empty"));
    }
    if t.chars().count() > max {
        return Err(format!("{key} is longer than {max} characters"));
    }
    if t.chars().any(|c| c.is_control() && !(long && c == '\n')) || (!long && t.contains('\n')) {
        return Err(format!("{key} must be one line of plain text"));
    }
    if key == "url" {
        let ok = url::Url::parse(&t).ok().is_some_and(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some());
        if !ok {
            return Err("a link must be an http(s) address".into());
        }
    }
    Ok(t)
}

fn bullets_of(f: &BTreeMap<String, String>) -> Vec<String> {
    f.get("bullets").map(|b| b.lines().map(|l| l.trim().trim_start_matches(['-', '•', '*']).trim().to_string()).filter(|l| !l.is_empty()).collect()).unwrap_or_default()
}

fn section_word(s: Section) -> &'static str {
    match s {
        Section::Basics => "basics",
        Section::Headline => "headline",
        Section::Summary => "summary",
        Section::SkillGroup => "skill group",
        Section::Role => "role",
        Section::Bullet => "bullet",
        Section::Education => "education",
        Section::Project => "project",
        Section::ProjectBullet => "project bullet",
        Section::Link => "link",
        Section::Certifications => "certifications",
    }
}

/// A short label for a fingerprint, for card titles.
pub fn fp_label(fp: &Fp) -> String {
    let short = |s: &str| {
        let t: String = crate::latex::plain(s).chars().take(70).collect();
        if s.chars().count() > 70 { format!("{t}…") } else { t }
    };
    match fp {
        Fp::Basics { field } => field.clone(),
        Fp::Headline { text } | Fp::Summary { text } => format!("\"{}\"", short(text)),
        Fp::SkillGroup { category } => category.clone(),
        Fp::Role { title, company, .. } => format!("{title} at {company}"),
        Fp::Bullet { role, text } => format!("\"{}\" ({})", short(text), fp_label(role)),
        Fp::Education { school, degree, .. } => format!("{degree}, {school}"),
        Fp::Project { name } => name.clone(),
        Fp::ProjectBullet { project, text } => format!("\"{}\" ({project})", short(text)),
        Fp::Link { url } => url.clone(),
        Fp::Certifications => "certifications".into(),
    }
}

/// The current text of a target (for diffs and the guard's `before`).
fn current_text(p: &Profile, fp: &Fp) -> String {
    let Ok((i, j)) = locate(p, fp) else { return String::new() };
    match fp {
        Fp::Basics { field } => {
            match field.as_str() {
                "name" => p.basics.name.clone(),
                "email" => p.basics.email.clone(),
                "phone" => p.basics.phone.clone(),
                _ => p.basics.location.clone().unwrap_or_default(),
            }
        }
        Fp::Headline { .. } => p.headlines[i].clone(),
        Fp::Summary { .. } => p.summaries[i].text.clone(),
        Fp::SkillGroup { .. } => format!("{}: {}", p.skills[i].category, p.skills[i].items.join(", ")),
        Fp::Role { .. } => {
            let r = &p.experience[i];
            format!("{} · {} · {} · {}", r.title, r.company, r.location, r.dates)
        }
        Fp::Bullet { .. } => p.experience[i].bullets[j.unwrap_or(0)].text.clone(),
        Fp::Education { .. } => {
            let e = &p.education[i];
            format!("{} · {} · {} · {}", e.degree, e.school, e.location, e.dates)
        }
        Fp::Project { .. } => {
            let x = &p.projects[i];
            format!("{} · {} · {}", x.name, x.stack, x.dates)
        }
        Fp::ProjectBullet { .. } => p.projects[i].bullets[j.unwrap_or(0)].clone(),
        Fp::Link { .. } => format!("{} ({})", p.basics.links[i].label, p.basics.links[i].url),
        Fp::Certifications => p.certifications.clone().unwrap_or_default(),
    }
}

/// The profile ref of a target, for the number pool of a rewrite (exp/…/b/…, summary/…).
fn item_ref(p: &Profile, fp: &Fp) -> Option<String> {
    let (i, j) = locate(p, fp).ok()?;
    Some(match fp {
        Fp::Bullet { .. } => format!("exp/{i}/b/{}", j?),
        Fp::ProjectBullet { .. } => format!("proj/{i}/b/{}", j?),
        Fp::Summary { .. } => format!("summary/{i}"),
        Fp::Headline { .. } => format!("headline/{i}"),
        _ => return None,
    })
}

/// The line's id in `p` now (harden-assistant H5): where the change put it when `applied`, else
/// the line it targets; None when it isn't one line of the editor or isn't (uniquely) there.
/// Ids are positions, so the server resolves them after every accept and undo.
pub fn current_ref(p: &Profile, c: &ProfileChange, applied: bool) -> Option<String> {
    let text = |k: &str| c.fields.get(k).cloned();
    let fp = match (c.section, &c.target, applied && matches!(c.kind, Kind::Add | Kind::Update)) {
        (Section::Headline, _, true) => Fp::Headline { text: text("text")? },
        (Section::Summary, _, true) => Fp::Summary { text: text("text")? },
        (Section::SkillGroup, Some(Fp::SkillGroup { category }), true) => Fp::SkillGroup { category: text("category").unwrap_or_else(|| category.clone()) },
        (Section::SkillGroup, None, true) => Fp::SkillGroup { category: text("category")? },
        (Section::Bullet, Some(Fp::Bullet { role, .. }), true) => Fp::Bullet { role: role.clone(), text: text("text")? },
        (Section::Bullet, Some(role @ Fp::Role { .. }), true) => Fp::Bullet { role: Box::new(role.clone()), text: text("text")? },
        (Section::ProjectBullet, Some(Fp::ProjectBullet { project, .. }), true) => Fp::ProjectBullet { project: project.clone(), text: text("text")? },
        (Section::ProjectBullet, Some(Fp::Project { name }), true) => Fp::ProjectBullet { project: name.clone(), text: text("text")? },
        (_, Some(fp), _) if c.kind != Kind::Add => fp.clone(),
        _ => return None,
    };
    if applied && c.kind == Kind::Remove {
        return None;
    }
    match &fp {
        Fp::SkillGroup { .. } => locate(p, &fp).ok().map(|(i, _)| format!("skillgroup/{i}")),
        _ => item_ref(p, &fp),
    }
}

/// Where "Go to item" leads for a profile card (the Settings → Profile line it is about), or None
/// for sections the profile editor does not show line by line. `text` is what the line reads once
/// the card is applied (an update's or an add's new text, else the current one): ids are positions,
/// so the HUD finds the line by its text when an earlier accept moved it. `removed`: a remove.
pub fn goto(c: &ProfileChange, before: Option<&str>) -> Option<serde_json::Value> {
    // profile-entry-add-delete: a whole role, education entry or project, named as Settings →
    // Profile heads it ("title · company", "degree · school", the project's name) once applied.
    let field = |k: &str, cur: &str| c.fields.get(k).cloned().unwrap_or_else(|| cur.to_string());
    let entry = match (c.section, &c.target) {
        (Section::Role, Some(Fp::Role { title, company, .. })) => Some(("role", format!("{} · {}", field("title", title), field("company", company)))),
        (Section::Role, None) => Some(("role", format!("{} · {}", field("title", ""), field("company", "")))),
        (Section::Education, Some(Fp::Education { school, degree, .. })) => Some(("edu", format!("{} · {}", field("degree", degree), field("school", school)))),
        (Section::Education, None) => Some(("edu", format!("{} · {}", field("degree", ""), field("school", "")))),
        (Section::Project, Some(Fp::Project { name })) => Some(("project", field("name", name))),
        (Section::Project, None) => Some(("project", field("name", ""))),
        _ => None,
    };
    if let Some((section, text)) = entry {
        return Some(serde_json::json!({ "kind": "profile_item", "section": section, "text": text, "removed": c.kind == Kind::Remove }));
    }
    let prefix = match c.section {
        Section::Headline => "headline",
        Section::Summary => "summary",
        Section::SkillGroup => "skillgroup",
        Section::Bullet => "exp",
        Section::ProjectBullet => "proj",
        _ => return None,
    };
    let new_text = match c.section {
        Section::SkillGroup => c.fields.get("items").cloned(),
        _ => c.fields.get("text").cloned(),
    };
    let old_text = match &c.target {
        Some(Fp::Headline { text } | Fp::Summary { text } | Fp::Bullet { text, .. } | Fp::ProjectBullet { text, .. }) if c.kind != Kind::Add => Some(text.clone()),
        _ => before.map(str::to_string),
    };
    let text = match c.kind {
        Kind::Add | Kind::Update => new_text.or(old_text),
        Kind::Remove | Kind::Move => old_text,
    }?;
    let category = match &c.target {
        Some(Fp::SkillGroup { category }) => Some(category.clone()),
        _ => c.fields.get("category").cloned(),
    };
    Some(serde_json::json!({ "kind": "profile_item", "section": prefix, "text": text, "category": category, "removed": c.kind == Kind::Remove }))
}

/// `email` or `phone` when `fp` is that contact detail of the profile.
fn contact_field(fp: &Fp) -> Option<&str> {
    match fp {
        Fp::Basics { field } if matches!(field.as_str(), "email" | "phone") => Some(field),
        _ => None,
    }
}

/// The contact detail a change writes: (`email` or `phone`, the new value).
pub fn contact_change(c: &ProfileChange) -> Option<(&str, &str)> {
    let field = contact_field(c.target.as_ref()?)?;
    Some((field, c.fields.get("text")?))
}

fn digits(s: &str) -> String {
    s.chars().filter(char::is_ascii_digit).collect()
}

/// One email address (lower-cased) or one phone number, alone in the field.
fn clean_contact(field: &str, v: &str) -> Result<String, String> {
    if super::super::improve::has_mask_token(v) {
        return Err(format!("unknown {field} token"));
    }
    if field == "email" {
        static RE: OnceLock<Regex> = OnceLock::new();
        let re = RE.get_or_init(|| Regex::new(r"^[a-z0-9._%+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$").unwrap());
        let e = v.trim().to_lowercase();
        return if e.len() <= 254 && re.is_match(&e) { Ok(e) } else { Err("that isn't an email address".into()) };
    }
    let ok = (7..=15).contains(&digits(v).len()) && v.chars().all(|c| c.is_ascii_digit() || matches!(c, '+' | ' ' | '-' | '.' | '(' | ')'));
    if ok { Ok(v.trim().to_string()) } else { Err("that isn't a phone number".into()) }
}

/// Why a change to the profile's email or phone may not be offered: the exact address or number
/// must be in the user's own messages, never from a page, a listing or the model. None means ok.
pub fn contact_problem(c: &ProfileChange, source: &super::Source, messages: &str) -> Option<String> {
    static EMAIL: OnceLock<Regex> = OnceLock::new();
    static PHONE: OnceLock<Regex> = OnceLock::new();
    let (field, value) = contact_change(c)?;
    let written = source.kind == super::SourceKind::Message
        && if field == "email" {
            let re = EMAIL.get_or_init(|| Regex::new(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+").unwrap());
            re.find_iter(messages).any(|m| m.as_str().eq_ignore_ascii_case(value))
        } else {
            let re = PHONE.get_or_init(|| Regex::new(r"\+?\(?\d[\d ().\-]{5,}\d").unwrap());
            re.find_iter(messages).any(|m| digits(m.as_str()) == digits(value))
        };
    (!written).then(|| format!("that {field} isn't one you wrote; type it in your message"))
}

/// How many items the target's list holds now.
fn list_len(p: &Profile, section: Section, fp: Option<&Fp>) -> usize {
    match section {
        Section::Headline => p.headlines.len(),
        Section::Summary => p.summaries.len(),
        Section::SkillGroup => p.skills.len(),
        Section::Role => p.experience.len(),
        Section::Bullet => fp.and_then(|f| locate(p, f).ok()).map_or(0, |(r, _)| p.experience[r].bullets.len()),
        Section::Education => p.education.len(),
        Section::Project => p.projects.len(),
        Section::ProjectBullet => fp.and_then(|f| locate(p, f).ok()).map_or(0, |(i, _)| p.projects[i].bullets.len()),
        Section::Link => p.basics.links.len(),
        Section::Basics | Section::Certifications => 1,
    }
}

/// Check a profile action against `p`: the card to show, what the guard must check, and the
/// change to apply. Err is a short reason the action was left out.
pub fn prepare(p: &Profile, kind: Kind, args: &Value) -> Result<(Card, Vec<GuardItem>, ProfileChange), String> {
    let a: Args = serde_json::from_value(args.clone()).map_err(|e| format!("the arguments don't fit ({})", clip(&e.to_string())))?;
    let section = Section::parse(&a.section).ok_or_else(|| format!("unknown section {:?}", clip(&a.section)))?;
    let (allowed, required) = field_spec(section);
    let mut fields: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in &a.fields {
        if !allowed.contains(&k.as_str()) {
            return Err(format!("a {} has no field {:?}", section_word(section), clip(k)));
        }
        if v.is_null() {
            continue;
        }
        fields.insert(k.clone(), clean_field(section, k, v)?);
    }
    // The bullet's parent is its target when it is added.
    let needs_target = match kind {
        Kind::Add => matches!(section, Section::Bullet | Section::ProjectBullet),
        _ => section != Section::Certifications,
    };
    let target = match (&a.target, needs_target) {
        (_, false) if section == Section::Certifications && kind != Kind::Add => Some(Fp::Certifications),
        (Some(t), true) => Some(fp_of(p, section, t)?),
        (None, true) if kind == Kind::Add => return Err(format!("a new {} needs its role or project (role/N, proj/N) as the target", section_word(section))),
        (None, true) => return Err(format!("say which {} to change", section_word(section))),
        (_, false) => None,
    };
    if kind == Kind::Add && matches!(section, Section::Bullet) && !matches!(target, Some(Fp::Role { .. })) {
        return Err("a new bullet needs its role (role/N) as the target".into());
    }
    if kind == Kind::Add && matches!(section, Section::ProjectBullet) && !matches!(target, Some(Fp::Project { .. })) {
        return Err("a new project bullet needs its project (proj/N) as the target".into());
    }
    if kind != Kind::Add && matches!(target, Some(Fp::Role { .. }) | Some(Fp::Project { .. })) && matches!(section, Section::Bullet | Section::ProjectBullet) {
        return Err("name the bullet itself (exp/R/b/N or proj/P/b/N)".into());
    }
    let mut guard: Vec<GuardItem> = vec![];
    let word = section_word(section);
    let what = |fp: &Option<Fp>| fp.as_ref().map(fp_label).unwrap_or_default();
    let card = match kind {
        Kind::Add => {
            if section == Section::Basics {
                return Err("basics can only be updated".into());
            }
            if section == Section::Certifications && p.certifications.as_deref().is_some_and(|c| !c.trim().is_empty()) {
                return Err("certifications already exist; update them instead".into());
            }
            for r in required {
                if !fields.contains_key(*r) {
                    return Err(format!("a new {word} needs {r}"));
                }
            }
            let bullets = bullets_of(&fields);
            if matches!(section, Section::Role | Section::Project) && (bullets.is_empty() || bullets.len() > NEW_BULLETS) {
                return Err(format!("a new {word} needs 1 to {NEW_BULLETS} bullets"));
            }
            if section == Section::Link && p.basics.links.iter().any(|l| fields.get("url") == Some(&l.url)) {
                return Err("that link is already in your profile".into());
            }
            for (k, v) in &fields {
                if k == "bullets" {
                    guard.extend(bullets.iter().map(|b| GuardItem::new("", b, None)));
                } else if k == "text" && matches!(section, Section::Bullet | Section::ProjectBullet) {
                    // A new bullet may reuse a number of its own role or project (D8).
                    let pool = match &target {
                        Some(fp @ Fp::Role { .. }) => locate(p, fp).ok().map(|(r, _)| format!("exp/{r}/b/0")),
                        Some(fp @ Fp::Project { .. }) => locate(p, fp).ok().map(|(i, _)| format!("proj/{i}/b/0")),
                        _ => None,
                    };
                    guard.push(GuardItem::new("", v, pool));
                } else {
                    guard.push(GuardItem::field(k, v));
                }
            }
            let (title, after) = match section {
                Section::Role => (format!("Add role: {} at {}", fields["title"], fields["company"]), add_view(&fields, &["title", "company", "location", "dates"], &bullets)),
                Section::Education => (format!("Add education: {}, {}", fields["degree"], fields["school"]), add_view(&fields, &["degree", "school", "location", "dates"], &[])),
                Section::Project => (format!("Add project: {}", fields["name"]), add_view(&fields, &["name", "stack", "dates"], &bullets)),
                Section::SkillGroup => (format!("Add skill group: {}", fields["category"]), format!("{}: {}", fields["category"], fields["items"])),
                Section::Link => (format!("Add link: {}", fields["url"]), format!("{} ({})", fields.get("label").unwrap_or(&fields["url"]), fields["url"])),
                Section::Bullet | Section::ProjectBullet => (format!("Add bullet to {}", what(&target)), fields["text"].clone()),
                _ => (format!("Add {word}"), fields["text"].clone()),
            };
            Card { title, summary: String::new(), before: None, after: Some(after), destructive: false }
        }
        Kind::Update => {
            if fields.is_empty() {
                return Err("an update needs at least one field".into());
            }
            let fp = target.clone().ok_or("say what to change")?;
            let before = current_text(p, &fp);
            let pool = item_ref(p, &fp);
            // The email and phone have their own check ([`contact_problem`]): the generic guard
            // refuses every contact detail.
            let contact = contact_field(&fp).map(str::to_string);
            if let (Some(field), Some(v)) = (&contact, fields.get_mut("text")) {
                *v = clean_contact(field, v)?;
            }
            for (k, v) in fields.iter().filter(|_| contact.is_none()) {
                if k == "bullets" {
                    return Err("change bullets one at a time (section bullet)".into());
                }
                if matches!(k.as_str(), "text") {
                    guard.push(GuardItem::new(&before, v, pool.clone()));
                } else {
                    guard.push(GuardItem { before: before.clone(), after: format!("and {v}"), pool: None, key: k.clone() });
                }
            }
            let after = updated_view(p, &fp, &fields);
            if after.trim() == before.trim() {
                return Err("the change is the same as the current text".into());
            }
            let label = match section {
                Section::Summary | Section::Headline | Section::Bullet | Section::ProjectBullet => word.to_string(),
                _ => fp_label(&fp),
            };
            Card { title: format!("Update {}: {}", word, if label == word { fp_label(&fp) } else { label }), summary: String::new(), before: Some(before), after: Some(after), destructive: false }
        }
        Kind::Remove => {
            if !fields.is_empty() {
                return Err("a remove takes no fields".into());
            }
            let fp = target.clone().ok_or("say what to remove")?;
            let len = list_len(p, section, Some(&fp));
            match section {
                Section::Basics => return Err("basics can't be removed".into()),
                // The header always prints a headline: the last one stays. The last summary may go,
                // as in the editor (final-lows): resumes are then built without a Summary section.
                Section::Headline if len <= 1 => return Err(format!("your profile needs at least one {word}")),
                Section::Bullet | Section::ProjectBullet if len <= 1 => return Err("the last bullet can't be removed; remove the whole entry instead".into()),
                _ => {}
            }
            let summary = if section == Section::Summary && len <= 1 { "This is your last summary: your resumes are then built without a Summary section.".to_string() } else { String::new() };
            Card { title: format!("Remove {word}: {}", fp_label(&fp)), summary, before: Some(current_text(p, &fp)), after: None, destructive: true }
        }
        Kind::Move => {
            let fp = target.clone().ok_or("say what to move")?;
            if matches!(section, Section::Basics | Section::Certifications) {
                return Err(format!("{word} can't be moved"));
            }
            let len = list_len(p, section, Some(&fp));
            let to = a.to.ok_or("say where to move it (to)")?;
            if to >= len {
                return Err(format!("position {} is past the end ({len} items)", to + 1));
            }
            let (from_i, sub) = locate(p, &fp).map_err(|e| match e {
                ApplyError::Stale(m) | ApplyError::Invalid(m) => m,
            })?;
            let from = sub.unwrap_or(from_i);
            if from == to {
                return Err("it is already there".into());
            }
            Card { title: format!("Move {word}: {} to position {}", fp_label(&fp), to + 1), summary: format!("From position {} to {}.", from + 1, to + 1), before: None, after: None, destructive: false }
        }
    };
    Ok((card, guard, ProfileChange { kind, section, target, fields, to: a.to.filter(|_| kind == Kind::Move) }))
}

fn add_view(f: &BTreeMap<String, String>, keys: &[&str], bullets: &[String]) -> String {
    let head: Vec<&str> = keys.iter().filter_map(|k| f.get(*k).map(String::as_str)).collect();
    let mut s = head.join(" · ");
    for b in bullets {
        s += &format!("\n• {b}");
    }
    s
}

fn updated_view(p: &Profile, fp: &Fp, f: &BTreeMap<String, String>) -> String {
    let get = |k: &str, cur: &str| f.get(k).cloned().unwrap_or_else(|| cur.to_string());
    let Ok((i, _)) = locate(p, fp) else { return String::new() };
    match fp {
        Fp::SkillGroup { .. } => format!("{}: {}", get("category", &p.skills[i].category), get("items", &p.skills[i].items.join(", "))),
        Fp::Role { .. } => {
            let r = &p.experience[i];
            format!("{} · {} · {} · {}", get("title", &r.title), get("company", &r.company), get("location", &r.location), get("dates", &r.dates))
        }
        Fp::Education { .. } => {
            let e = &p.education[i];
            format!("{} · {} · {} · {}", get("degree", &e.degree), get("school", &e.school), get("location", &e.location), get("dates", &e.dates))
        }
        Fp::Project { .. } => {
            let x = &p.projects[i];
            format!("{} · {} · {}", get("name", &x.name), get("stack", &x.stack), get("dates", &x.dates))
        }
        Fp::Link { .. } => {
            let l = &p.basics.links[i];
            format!("{} ({})", get("label", &l.label), get("url", &l.url))
        }
        _ => f.get("text").cloned().unwrap_or_default(),
    }
}

// ------------------------------------------------------------------ apply

fn inv(e: impl std::fmt::Display) -> ApplyError {
    ApplyError::Invalid(e.to_string())
}

fn aot<'a>(doc: &'a mut DocumentMut, key: &str) -> Result<&'a mut ArrayOfTables, ApplyError> {
    aot_in(doc.as_table_mut(), key).map_err(inv)
}

/// Every table in `aot`, depth first (a role, then its bullets).
fn subtree_positions(aot: &ArrayOfTables) -> Vec<usize> {
    fn walk(t: &Table, out: &mut Vec<usize>) {
        if let Some(p) = t.position() {
            out.push(p);
        }
        for (_, item) in t.iter() {
            if let Item::ArrayOfTables(a) = item {
                for c in a.iter() {
                    walk(c, out);
                }
            }
        }
    }
    let mut out = vec![];
    for t in aot.iter() {
        walk(t, &mut out);
    }
    out
}

/// Give the tables of `aot` (and their nested tables) the positions they had, in their new
/// order, so the file prints them in that order and nothing else moves.
fn renumber(aot: &mut ArrayOfTables, mut positions: Vec<usize>) {
    positions.sort_unstable();
    let mut it = positions.into_iter();
    fn walk(t: &mut Table, it: &mut std::vec::IntoIter<usize>) {
        if t.position().is_some() {
            if let Some(p) = it.next() {
                t.set_position(p);
            }
        }
        for (_, item) in t.iter_mut() {
            if let Item::ArrayOfTables(a) = item {
                for c in a.iter_mut() {
                    walk(c, it);
                }
            }
        }
    }
    for t in aot.iter_mut() {
        walk(t, &mut it);
    }
}

/// Move entry `from` of `aot` to `to`, keeping the file's table positions.
pub(crate) fn move_in_aot(aot: &mut ArrayOfTables, from: usize, to: usize) {
    let positions = subtree_positions(aot);
    let mut tables: Vec<Table> = aot.iter().cloned().collect();
    let t = tables.remove(from);
    tables.insert(to, t);
    aot.clear();
    for t in tables {
        aot.push(t);
    }
    renumber(aot, positions);
}

fn remove_in_aot(aot: &mut ArrayOfTables, i: usize) {
    aot.remove(i);
}

fn move_in_array(arr: &mut Array, from: usize, to: usize) {
    let mut vals: Vec<toml_edit::Value> = arr.iter().cloned().collect();
    // Keep each slot's spacing: values move, decor stays where it was.
    let decors: Vec<toml_edit::Decor> = vals.iter().map(|v| v.decor().clone()).collect();
    let v = vals.remove(from);
    vals.insert(to, v);
    arr.clear();
    for (mut v, d) in vals.into_iter().zip(decors) {
        *v.decor_mut() = d;
        arr.push_formatted(v);
    }
}

/// A new table placed after the last entry of `aot` (its position and spacing).
pub(crate) fn table_like_last(aot: &ArrayOfTables) -> Table {
    let mut t = Table::new();
    if let Some(last) = aot.iter().last() {
        *t.decor_mut() = last.decor().clone();
    }
    // After the last entry's nested tables too (a role's bullets), so they stay with their role.
    if let Some(p) = subtree_positions(aot).into_iter().max() {
        t.set_position(p);
    }
    t
}

fn get_mut_table(aot: &mut ArrayOfTables, i: usize) -> Result<&mut Table, ApplyError> {
    aot.get_mut(i).ok_or_else(|| ApplyError::Stale("the entry moved; ask again".into()))
}

fn str_array(items: &[String]) -> Array {
    let mut a = Array::new();
    for it in items {
        a.push(it.as_str());
    }
    a
}

fn split_items(s: &str) -> Vec<String> {
    s.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect()
}

/// Apply `c` to `raw`: the new file text and how per-resume override ids shift.
pub fn apply(raw: &str, c: &ProfileChange) -> Result<(String, Vec<Reindex>), ApplyError> {
    let p = Profile::parse(raw).map_err(|e| inv(format!("profile.toml is not a valid profile ({e})")))?;
    let mut doc: DocumentMut = raw.parse().map_err(|_| inv("profile.toml is not valid TOML"))?;
    let loc = c.target.as_ref().map(|fp| locate(&p, fp)).transpose()?;
    let f = &c.fields;
    let mut reindex: Vec<Reindex> = vec![];
    let txt = |k: &str| f.get(k).cloned().unwrap_or_default();
    match (c.kind, c.section) {
        // ---- basics
        (Kind::Update, Section::Basics) => {
            let Some(Fp::Basics { field }) = &c.target else { return Err(inv("bad basics target")) };
            let b = basics_table(&mut doc).map_err(inv)?;
            set_str(b, field, &txt("text"));
            if field == "name" {
                set_str(b, "first_name", txt("text").split_whitespace().next().unwrap_or_default());
            }
        }
        // ---- headlines (an inline array)
        (k, Section::Headline) => {
            let arr = doc.get_mut("headlines").and_then(Item::as_array_mut).ok_or_else(|| inv("headlines is not a list"))?;
            let i = loc.map(|l| l.0).unwrap_or(0);
            match k {
                Kind::Add => crate::profile_sources::push_like_last(arr, &txt("text")),
                Kind::Update => {
                    let v = arr.get_mut(i).ok_or_else(|| ApplyError::Stale("the headline moved".into()))?;
                    let d = v.decor().clone();
                    *v = txt("text").as_str().into();
                    *v.decor_mut() = d;
                }
                Kind::Remove => {
                    if arr.len() <= 1 {
                        return Err(ApplyError::Stale("your profile needs at least one headline".into()));
                    }
                    arr.remove(i);
                    reindex.push(Reindex::TopDelete { prefix: "headline", index: i });
                }
                Kind::Move => {
                    let to = c.to.unwrap_or(0).min(arr.len().saturating_sub(1));
                    move_in_array(arr, i, to);
                    reindex.push(Reindex::TopMove { prefix: "headline", from: i, to });
                }
            }
        }
        // ---- summaries, skill groups, education: arrays of tables
        (k, s @ (Section::Summary | Section::SkillGroup | Section::Education)) => {
            let (key, prefix) = match s {
                Section::Summary => ("summaries", Some("summary")),
                Section::SkillGroup => ("skills", Some("skillgroup")),
                _ => ("education", None),
            };
            let list = aot(&mut doc, key)?;
            let i = loc.map(|l| l.0).unwrap_or(0);
            match k {
                Kind::Add => {
                    let mut t = table_like_last(list);
                    match s {
                        Section::Summary => t["text"] = value(txt("text")),
                        Section::SkillGroup => {
                            t["category"] = value(txt("category"));
                            t["items"] = value(str_array(&split_items(&txt("items"))));
                        }
                        _ => {
                            t["school"] = value(txt("school"));
                            t["location"] = value(txt("location"));
                            t["degree"] = value(txt("degree"));
                            t["dates"] = value(txt("dates"));
                            t["bullets"] = value(Array::new());
                        }
                    }
                    list.push(t);
                }
                Kind::Update => {
                    let t = get_mut_table(list, i)?;
                    for (k, v) in f {
                        if k == "items" {
                            t["items"] = value(str_array(&split_items(v)));
                        } else {
                            set_str(t, k, v);
                        }
                    }
                }
                Kind::Remove => {
                    remove_in_aot(list, i);
                    // The last summary may go (final-lows, as profile_edit): no empty list is left.
                    if s == Section::Summary && list.is_empty() {
                        doc.remove(key);
                    }
                    if let Some(prefix) = prefix {
                        reindex.push(Reindex::TopDelete { prefix, index: i });
                    }
                }
                Kind::Move => {
                    let to = c.to.unwrap_or(0).min(list.len().saturating_sub(1));
                    move_in_aot(list, i, to);
                    if let Some(prefix) = prefix {
                        reindex.push(Reindex::TopMove { prefix, from: i, to });
                    }
                }
            }
        }
        // ---- roles
        (k, Section::Role) => {
            let list = aot(&mut doc, "experience")?;
            let i = loc.map(|l| l.0).unwrap_or(0);
            match k {
                Kind::Add => {
                    let mut t = table_like_last(list);
                    for key in ["title", "company", "location", "dates"] {
                        t[key] = value(txt(key));
                    }
                    let mut bs = ArrayOfTables::new();
                    for b in bullets_of(f) {
                        let mut bt = Table::new();
                        bt["text"] = value(b);
                        bs.push(bt);
                    }
                    t.insert("bullets", Item::ArrayOfTables(bs));
                    list.push(t);
                }
                Kind::Update => {
                    let t = get_mut_table(list, i)?;
                    for (k, v) in f {
                        set_str(t, k, v);
                    }
                }
                Kind::Remove => {
                    remove_in_aot(list, i);
                    reindex.push(Reindex::RoleDelete { role: i });
                }
                Kind::Move => {
                    let to = c.to.unwrap_or(0).min(list.len().saturating_sub(1));
                    move_in_aot(list, i, to);
                    reindex.push(Reindex::RoleMove { from: i, to });
                }
            }
        }
        // ---- role bullets
        (k, Section::Bullet) => {
            let (r, b) = loc.ok_or_else(|| inv("no role"))?;
            let role = get_mut_table(aot(&mut doc, "experience")?, r)?;
            let bullets = aot_in(role, "bullets").map_err(inv)?;
            match k {
                Kind::Add => {
                    let mut t = table_like_last(bullets);
                    t["text"] = value(txt("text"));
                    bullets.push(t);
                }
                Kind::Update => {
                    let t = get_mut_table(bullets, b.unwrap_or(0))?;
                    set_str(t, "text", &txt("text"));
                }
                Kind::Remove => {
                    let b = b.unwrap_or(0);
                    if bullets.len() <= 1 {
                        return Err(ApplyError::Stale("the last bullet of a role can't be removed".into()));
                    }
                    remove_in_aot(bullets, b);
                    reindex.push(Reindex::Delete { role: r, index: b });
                }
                Kind::Move => {
                    let from = b.unwrap_or(0);
                    let to = c.to.unwrap_or(0).min(bullets.len().saturating_sub(1));
                    move_in_aot(bullets, from, to);
                    reindex.push(Reindex::BulletMove { role: r, from, to });
                }
            }
        }
        // ---- projects
        (k, Section::Project) => {
            let list = aot(&mut doc, "projects")?;
            let i = loc.map(|l| l.0).unwrap_or(0);
            match k {
                Kind::Add => {
                    let mut t = table_like_last(list);
                    t["name"] = value(txt("name"));
                    t["stack"] = value(txt("stack"));
                    t["dates"] = value(txt("dates"));
                    t["bullets"] = value(str_array(&bullets_of(f)));
                    list.push(t);
                }
                Kind::Update => {
                    let t = get_mut_table(list, i)?;
                    for (k, v) in f {
                        set_str(t, k, v);
                    }
                }
                Kind::Remove => {
                    remove_in_aot(list, i);
                    reindex.push(Reindex::ProjectDelete { project: i });
                }
                Kind::Move => {
                    let to = c.to.unwrap_or(0).min(list.len().saturating_sub(1));
                    move_in_aot(list, i, to);
                    reindex.push(Reindex::ProjectMove { from: i, to });
                }
            }
        }
        // ---- project bullets (an inline array of strings)
        (k, Section::ProjectBullet) => {
            let (i, b) = loc.ok_or_else(|| inv("no project"))?;
            let t = get_mut_table(aot(&mut doc, "projects")?, i)?;
            let arr = t.get_mut("bullets").and_then(Item::as_array_mut).ok_or_else(|| inv("the project has no bullets list"))?;
            match k {
                Kind::Add => crate::profile_sources::push_like_last(arr, &txt("text")),
                Kind::Update => {
                    let v = arr.get_mut(b.unwrap_or(0)).ok_or_else(|| ApplyError::Stale("the bullet moved".into()))?;
                    let d = v.decor().clone();
                    *v = txt("text").as_str().into();
                    *v.decor_mut() = d;
                }
                Kind::Remove => {
                    let b = b.unwrap_or(0);
                    if arr.len() <= 1 {
                        return Err(ApplyError::Stale("the last bullet of a project can't be removed".into()));
                    }
                    arr.remove(b);
                    reindex.push(Reindex::ProjDelete { project: i, index: b });
                }
                Kind::Move => {
                    let from = b.unwrap_or(0);
                    let to = c.to.unwrap_or(0).min(arr.len().saturating_sub(1));
                    move_in_array(arr, from, to);
                    reindex.push(Reindex::ProjBulletMove { project: i, from, to });
                }
            }
        }
        // ---- links
        (k, Section::Link) => {
            let mut links: Vec<Link> = p.basics.links.clone();
            let i = loc.map(|l| l.0).unwrap_or(0);
            match k {
                Kind::Add => links.push(Link { label: f.get("label").cloned().unwrap_or_else(|| txt("url")), url: txt("url") }),
                Kind::Update => {
                    let l = links.get_mut(i).ok_or_else(|| ApplyError::Stale("the link moved".into()))?;
                    if let Some(v) = f.get("label") {
                        l.label = v.clone();
                    }
                    if let Some(v) = f.get("url") {
                        l.url = v.clone();
                    }
                }
                Kind::Remove => {
                    links.remove(i);
                }
                Kind::Move => {
                    let l = links.remove(i);
                    links.insert(c.to.unwrap_or(0).min(links.len()), l);
                }
            }
            write_links(&mut doc, &links).map_err(inv)?;
        }
        // ---- certifications (one text)
        (k, Section::Certifications) => match k {
            Kind::Remove => {
                doc.remove("certifications");
            }
            _ => match doc.get_mut("certifications") {
                Some(Item::Value(v)) => {
                    let d = v.decor().clone();
                    *v = txt("text").as_str().into();
                    *v.decor_mut() = d;
                }
                // Root values always print before the tables.
                _ => doc["certifications"] = value(txt("text")),
            },
        },
        (Kind::Add | Kind::Remove | Kind::Move, Section::Basics) => return Err(inv("basics can only be updated")),
    }
    let new_raw = doc.to_string();
    Profile::parse(&new_raw).map_err(|e| inv(format!("that change would make your profile invalid ({e})")))?;
    Ok((new_raw, reindex))
}
