//! Edit `profile.toml` in place with `toml_edit`: comments, ordering and formatting survive.
//! Every edit is re-parsed as a `Profile` before writing, backed up first, and undoable.

use crate::profile::Profile;
use crate::tracker::now_ms;
use anyhow::{anyhow, bail, Context, Result};
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use toml_edit::{value, Array, ArrayOfTables, DocumentMut, Item, Table};

const MAX_BACKUPS: usize = 20;
const MAX_TEXT: usize = 2_000;

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Op {
    SetText { id: String, text: String },
    AddBullet { role: usize, text: String },
    Delete { id: String },
    Move { id: String, up: bool },
    Pin { id: String, pin: bool },
    Boost { id: String, boost: f64 },
    /// profile-add-delete: a new headline, summary or skill group (at the end of its section).
    AddHeadline { text: String },
    AddSummary { text: String },
    AddSkillGroup { category: String, text: String },
    /// Rename a skill group's category.
    SetCategory { id: String, category: String },
    /// profile-entry-add-delete: a new role, education entry or project (at the end of its
    /// section), or new fields for one (`role/R`, `edu/E`, `proj/P`). `delete` and `move` take
    /// those ids too.
    AddRole(RoleFields),
    SetRole {
        id: String,
        #[serde(flatten)]
        fields: RoleFields,
    },
    AddEducation(EduFields),
    SetEducation {
        id: String,
        #[serde(flatten)]
        fields: EduFields,
    },
    AddProject(ProjectFields),
    SetProject {
        id: String,
        #[serde(flatten)]
        fields: ProjectFields,
    },
    /// A bullet at the end of project `project`.
    AddProjectBullet { project: usize, text: String },
}

/// A role's fields (`bullet`: the optional first bullet, on add only).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct RoleFields {
    pub title: String,
    pub company: String,
    pub location: String,
    pub start: String,
    pub end: String,
    pub bullet: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct EduFields {
    pub school: String,
    pub degree: String,
    pub location: String,
    pub start: String,
    pub end: String,
}

/// A project's fields; its dates are optional (`bullet`: the optional first bullet, on add only).
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct ProjectFields {
    pub name: String,
    pub stack: String,
    pub start: String,
    pub end: String,
    pub bullet: String,
}

/// A whole entry: a role, an education entry or a project.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Entry {
    Role(usize),
    Edu(usize),
    Project(usize),
}

impl Entry {
    /// The profile.toml array of tables this entry lives in.
    pub fn key(self) -> &'static str {
        match self {
            Entry::Role(_) => "experience",
            Entry::Edu(_) => "education",
            Entry::Project(_) => "projects",
        }
    }
    pub fn index(self) -> usize {
        match self {
            Entry::Role(i) | Entry::Edu(i) | Entry::Project(i) => i,
        }
    }
    fn word(self) -> &'static str {
        match self {
            Entry::Role(_) => "role",
            Entry::Edu(_) => "education entry",
            Entry::Project(_) => "project",
        }
    }
}

/// `role/R`, `edu/E` or `proj/P` (None for anything else, e.g. a line id).
pub fn parse_entry(id: &str) -> Option<Entry> {
    let (kind, i) = id.split_once('/')?;
    let i: usize = i.parse().ok()?;
    match kind {
        "role" => Some(Entry::Role(i)),
        "edu" => Some(Entry::Edu(i)),
        "proj" => Some(Entry::Project(i)),
        _ => None,
    }
}

/// What an entry op's result must satisfy once re-parsed.
type Verify = Box<dyn FnOnce(&Profile) -> bool>;

/// The longest one-line entry field (title, company, school, ...), as the assistant's.
const MAX_FIELD: usize = 300;
/// The longest start or end date.
const MAX_DATE: usize = 40;

/// A one-line field: trimmed, 0-300 characters, no control characters. `what` names it in errors.
fn clean_field(v: &str, what: &str, required: bool) -> Result<String> {
    let t = v.trim();
    if required && t.is_empty() {
        bail!("{what} is required");
    }
    if t.chars().count() > MAX_FIELD || t.chars().any(char::is_control) {
        bail!("{what} must be one line of at most {MAX_FIELD} characters");
    }
    Ok(t.to_string())
}

/// One date: letters, digits, spaces and . , / ' only (dates print into LaTeX unescaped).
fn clean_date(v: &str, what: &str) -> Result<String> {
    let t = v.split_whitespace().collect::<Vec<_>>().join(" ");
    // ASCII and Latin letters only (pdflatex prints them), and no "--" inside one date.
    let ok = |c: char| c.is_ascii_alphanumeric() || (c.is_alphabetic() && (c as u32) < 0x250) || matches!(c, ' ' | '.' | ',' | '/' | '\'' | '-');
    if t.chars().count() > MAX_DATE || !t.chars().all(ok) || t.contains("--") {
        bail!("{what} must be a plain date such as \"May 2021\" (letters, digits, spaces, . , / ' -), at most {MAX_DATE} characters");
    }
    Ok(t)
}

/// "start -- end" ("Present" in any case reads "Present"). `optional`: both may be empty (a project).
fn join_dates(start: &str, end: &str, optional: bool) -> Result<String> {
    let (s, e) = (clean_date(start, "the start date")?, clean_date(end, "the end date")?);
    let e = if e.eq_ignore_ascii_case("present") { "Present".to_string() } else { e };
    match (s.is_empty(), e.is_empty()) {
        (true, true) if optional => Ok(String::new()),
        (true, _) => bail!("the start date is required"),
        (false, true) => bail!("the end date is required: a date, or Present"),
        (false, false) => Ok(format!("{s} -- {e}")),
    }
}

/// Split stored dates into (start, end) for the editor: "January 2021 -- Present" -> ("January
/// 2021", "Present"); a single date is the start.
pub fn split_dates(d: &str) -> (String, String) {
    for sep in ["--", "\u{2013}", "\u{2014}", " - "] {
        if let Some((a, b)) = d.split_once(sep) {
            return (a.trim().to_string(), b.trim().to_string());
        }
    }
    (d.trim().to_string(), String::new())
}

/// The dates to store for an edit: the stored ones as they are when the form's start and end are
/// what [`split_dates`] showed (an older "Summer 2019 (remote)" survives a title change), else
/// the new start and end, checked.
fn dates_for_edit(t: &Table, start: &str, end: &str, optional: bool) -> Result<String> {
    let stored = t.get("dates").and_then(Item::as_str).unwrap_or_default().to_string();
    let (s, e) = split_dates(&stored);
    if s == start.trim() && e == end.trim() {
        return Ok(stored);
    }
    join_dates(start, end, optional)
}

/// Write `v` into `t[key]`, keeping the old value's decor when there was one.
fn put(t: &mut Table, key: &str, v: &str) {
    match t.get_mut(key) {
        Some(item) if item.is_value() => set_keep_decor(item, value(v)),
        _ => t[key] = value(v),
    }
}

fn entry_table(doc: &mut DocumentMut, e: Entry) -> Result<&mut Table> {
    doc.get_mut(e.key())
        .and_then(Item::as_array_of_tables_mut)
        .and_then(|a| a.get_mut(e.index()))
        .ok_or_else(|| anyhow!("no such {} ({}/{})", e.word(), id_prefix(e), e.index()))
}

fn id_prefix(e: Entry) -> &'static str {
    match e {
        Entry::Role(_) => "role",
        Entry::Edu(_) => "edu",
        Entry::Project(_) => "proj",
    }
}

impl RoleFields {
    /// (title, company, location, dates), checked.
    fn clean(&self) -> Result<[String; 4]> {
        Ok([
            clean_field(&self.title, "the title", true)?,
            clean_field(&self.company, "the company", true)?,
            clean_field(&self.location, "the location", false)?,
            join_dates(&self.start, &self.end, false)?,
        ])
    }
    /// Like [`clean`](Self::clean) for an edit of `t`: unchanged dates are kept as stored.
    fn clean_for(&self, t: &Table) -> Result<[String; 4]> {
        let dates = dates_for_edit(t, &self.start, &self.end, false)?;
        let [a, b, c, _] = Self { start: "x".into(), end: "x".into(), ..self.clone() }.clean()?;
        Ok([a, b, c, dates])
    }
}

impl EduFields {
    /// (school, degree, location, dates), checked.
    fn clean(&self) -> Result<[String; 4]> {
        Ok([
            clean_field(&self.school, "the school", true)?,
            clean_field(&self.degree, "the degree", true)?,
            clean_field(&self.location, "the location", false)?,
            join_dates(&self.start, &self.end, false)?,
        ])
    }
    /// Like [`clean`](Self::clean) for an edit of `t`: unchanged dates are kept as stored.
    fn clean_for(&self, t: &Table) -> Result<[String; 4]> {
        let dates = dates_for_edit(t, &self.start, &self.end, false)?;
        let [a, b, c, _] = Self { start: "x".into(), end: "x".into(), ..self.clone() }.clean()?;
        Ok([a, b, c, dates])
    }
}

impl ProjectFields {
    /// (name, stack, dates), checked.
    fn clean(&self) -> Result<[String; 3]> {
        Ok([clean_field(&self.name, "the name", true)?, clean_field(&self.stack, "the stack", false)?, join_dates(&self.start, &self.end, true)?])
    }
    /// Like [`clean`](Self::clean) for an edit of `t`: unchanged dates are kept as stored.
    fn clean_for(&self, t: &Table) -> Result<[String; 3]> {
        Ok([clean_field(&self.name, "the name", true)?, clean_field(&self.stack, "the stack", false)?, dates_for_edit(t, &self.start, &self.end, true)?])
    }
}

/// The optional first bullet: None when blank.
fn first_bullet(b: &str) -> Result<Option<String>> {
    if b.trim().is_empty() {
        Ok(None)
    } else {
        clean_text(b).map(Some)
    }
}

/// The longest skill-group category.
const MAX_CATEGORY: usize = 80;

/// What an id addresses.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Target {
    Summary(usize),
    Headline(usize),
    SkillGroup(usize),
    Exp(usize, usize),
    Proj(usize, usize),
}

pub fn parse_id(id: &str) -> Result<Target> {
    let parts: Vec<&str> = id.split('/').collect();
    let n = |s: &str| s.parse::<usize>().map_err(|_| anyhow!("bad id {id:?}"));
    Ok(match parts.as_slice() {
        ["summary", i] => Target::Summary(n(i)?),
        ["headline", i] => Target::Headline(n(i)?),
        ["skillgroup", i] => Target::SkillGroup(n(i)?),
        ["exp", r, "b", b] => Target::Exp(n(r)?, n(b)?),
        ["proj", p, "b", b] => Target::Proj(n(p)?, n(b)?),
        _ => bail!("unknown id {id:?}"),
    })
}

/// Text currently stored under an id (markup kept, e.g. **bold**).
pub fn text_of(p: &Profile, id: &str) -> Result<String> {
    let missing = || anyhow!("no such item {id:?}");
    Ok(match parse_id(id)? {
        Target::Summary(i) => p.summaries.get(i).ok_or_else(missing)?.text.clone(),
        Target::Headline(i) => p.headlines.get(i).ok_or_else(missing)?.clone(),
        Target::SkillGroup(g) => p.skills.get(g).ok_or_else(missing)?.items.join(", "),
        Target::Exp(r, b) => p.experience.get(r).and_then(|x| x.bullets.get(b)).ok_or_else(missing)?.text.clone(),
        Target::Proj(pi, b) => p.projects.get(pi).and_then(|x| x.bullets.get(b)).ok_or_else(missing)?.clone(),
    })
}

fn clean_category(text: &str) -> Result<String> {
    let t = text.trim();
    if t.is_empty() || t.chars().count() > MAX_CATEGORY || t.contains('\0') || t.contains('\n') {
        bail!("the category must be 1-{MAX_CATEGORY} characters on one line");
    }
    Ok(t.to_string())
}

/// The top-level array of tables `key`, created when the profile has none (its last item was deleted).
/// An empty inline list (`experience = []`, as a fresh profile has) becomes one too.
fn aot_or_new<'a>(doc: &'a mut DocumentMut, key: &str) -> Result<&'a mut ArrayOfTables> {
    crate::profile_sources::aot_in(doc.as_table_mut(), key)
}

/// Append `t` to `aot`, printed where the section's last table is and looking like it.
fn push_like_last(aot: &mut ArrayOfTables, mut t: Table) -> usize {
    if let Some(last) = aot.iter().last() {
        *t.decor_mut() = last.decor().clone();
        if let Some(p) = last.position() {
            t.set_position(p);
        }
    }
    aot.push(t);
    aot.len() - 1
}

fn clean_text(text: &str) -> Result<String> {
    let t = text.trim();
    if t.is_empty() || t.chars().count() > MAX_TEXT || t.contains('\0') {
        bail!("text must be 1-{MAX_TEXT} characters");
    }
    Ok(t.to_string())
}

/// Replace a value but keep its original surrounding whitespace/comments.
fn set_keep_decor(item: &mut Item, new: Item) {
    let decor = item.as_value().map(|v| v.decor().clone());
    *item = new;
    if let (Some(d), Some(v)) = (decor, item.as_value_mut()) {
        *v.decor_mut() = d;
    }
}

fn aot<'a>(doc: &'a mut DocumentMut, key: &str) -> Result<&'a mut ArrayOfTables> {
    doc.get_mut(key).and_then(Item::as_array_of_tables_mut).ok_or_else(|| anyhow!("profile has no [[{key}]]"))
}

fn bullets_of(doc: &mut DocumentMut, role: usize) -> Result<&mut ArrayOfTables> {
    aot(doc, "experience")?
        .get_mut(role)
        .ok_or_else(|| anyhow!("no role {role}"))?
        .get_mut("bullets")
        .and_then(Item::as_array_of_tables_mut)
        .ok_or_else(|| anyhow!("role {role} has no bullets"))
}

/// A role's bullets for an add: created when the role has none yet (profile-entry-add-delete).
fn bullets_for_add(doc: &mut DocumentMut, role: usize) -> Result<&mut ArrayOfTables> {
    let t = aot(doc, "experience")?.get_mut(role).ok_or_else(|| anyhow!("no role {role}"))?;
    crate::profile_sources::aot_in(t, "bullets")
}

fn exp_bullet(doc: &mut DocumentMut, r: usize, b: usize) -> Result<&mut Table> {
    bullets_of(doc, r)?.get_mut(b).ok_or_else(|| anyhow!("no bullet exp/{r}/b/{b}"))
}

/// Split a skill group's text into items on commas outside parentheses, so
/// "state management (Jotai, React Query, SWR)" stays one item.
fn split_skills(text: &str) -> Vec<String> {
    let (mut items, mut cur, mut depth) = (vec![], String::new(), 0i32);
    for c in text.chars() {
        match c {
            '(' | '[' => depth += 1,
            ')' | ']' => depth = (depth - 1).max(0),
            ',' if depth == 0 => {
                items.push(std::mem::take(&mut cur));
                continue;
            }
            _ => {}
        }
        cur.push(c);
    }
    items.push(cur);
    items.into_iter().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()
}

/// Set one item's text in `doc` (already cleaned). Returns the text the item must read back as.
fn set_text_in(doc: &mut DocumentMut, id: &str, text: &str) -> Result<String> {
    match parse_id(id)? {
        Target::Summary(i) => {
            let t = aot(doc, "summaries")?.get_mut(i).ok_or_else(|| anyhow!("no summary {i}"))?;
            set_keep_decor(&mut t["text"], value(text));
        }
        Target::Headline(i) => {
            let arr = doc.get_mut("headlines").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("no headlines"))?;
            let v = arr.get_mut(i).ok_or_else(|| anyhow!("no headline {i}"))?;
            let decor = v.decor().clone();
            *v = text.into();
            *v.decor_mut() = decor;
        }
        Target::SkillGroup(g) => {
            let items = split_skills(text);
            if items.is_empty() {
                bail!("a skill group needs at least one skill");
            }
            let t = aot(doc, "skills")?.get_mut(g).ok_or_else(|| anyhow!("no skill group {g}"))?;
            let mut arr = Array::new();
            for it in &items {
                arr.push(it.as_str());
            }
            set_keep_decor(&mut t["items"], value(arr));
            return Ok(items.join(", "));
        }
        Target::Exp(r, b) => {
            let t = exp_bullet(doc, r, b)?;
            set_keep_decor(&mut t["text"], value(text));
        }
        Target::Proj(pi, b) => {
            let t = aot(doc, "projects")?.get_mut(pi).ok_or_else(|| anyhow!("no project {pi}"))?;
            let arr = t.get_mut("bullets").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("project has no bullets"))?;
            let v = arr.get_mut(b).ok_or_else(|| anyhow!("no bullet proj/{pi}/b/{b}"))?;
            let decor = v.decor().clone();
            *v = text.into();
            *v.decor_mut() = decor;
        }
    }
    Ok(text.to_string())
}

/// One text change for [`ProfileDoc::apply_texts`]: `expected` is the text the change was made
/// from (compared trimmed), `text` the new text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextEdit {
    pub id: String,
    pub expected: String,
    pub text: String,
}

/// Why [`ProfileDoc::apply_texts`] wrote nothing.
#[derive(Debug)]
pub enum ApplyError {
    /// This item no longer holds the expected text.
    Stale(String),
    /// The edit is invalid, or the profile could not be read or written.
    Invalid(anyhow::Error),
}

impl std::fmt::Display for ApplyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApplyError::Stale(id) => write!(f, "{id} changed since this suggestion was made"),
            ApplyError::Invalid(e) => write!(f, "{e:#}"),
        }
    }
}

impl std::error::Error for ApplyError {}

pub struct ProfileDoc {
    path: PathBuf,
    backups: PathBuf,
}

impl ProfileDoc {
    pub fn new(path: &Path, backups: &Path) -> Self {
        ProfileDoc { path: path.to_path_buf(), backups: backups.to_path_buf() }
    }

    pub fn get_text(&self, id: &str) -> Result<String> {
        text_of(&Profile::load(&self.path)?, id)
    }

    /// Apply one edit. Returns the new item's id for `AddBullet`.
    pub fn apply(&self, op: Op) -> Result<Option<String>> {
        let raw = std::fs::read_to_string(&self.path).with_context(|| format!("reading {}", self.path.display()))?;
        let mut doc: DocumentMut = raw.parse().context("profile.toml is not valid TOML")?;
        let mut created = None;
        // What the parsed profile must look like afterwards (verifies toml_edit placed things right).
        let mut expect: Option<(String, String)> = None;
        // profile-entry-add-delete: what an entry op must read back as.
        let mut verify: Option<Verify> = None;
        match &op {
            Op::AddRole(f) => {
                let [title, company, location, dates] = f.clean()?;
                let bullet = first_bullet(&f.bullet)?;
                let list = aot_or_new(&mut doc, "experience")?;
                let mut t = crate::ai::assistant::profile::table_like_last(list);
                for (k, v) in [("title", &title), ("company", &company), ("location", &location), ("dates", &dates)] {
                    t[k] = value(v.as_str());
                }
                if let Some(b) = &bullet {
                    let mut bt = Table::new();
                    bt["text"] = value(b.as_str());
                    let mut bs = ArrayOfTables::new();
                    bs.push(bt);
                    t.insert("bullets", Item::ArrayOfTables(bs));
                }
                list.push(t);
                let i = list.len() - 1;
                created = Some(format!("role/{i}"));
                verify = Some(Box::new(move |p: &Profile| {
                    p.experience.get(i).is_some_and(|r| {
                        [&r.title, &r.company, &r.location, &r.dates] == [&title, &company, &location, &dates] && r.bullets.first().map(|b| &b.text) == bullet.as_ref()
                    })
                }));
            }
            Op::SetRole { id, fields } => {
                let Some(e @ Entry::Role(i)) = parse_entry(id) else { bail!("{id:?} is not a role") };
                let t = entry_table(&mut doc, e)?;
                let [title, company, location, dates] = fields.clean_for(t)?;
                for (k, v) in [("title", &title), ("company", &company), ("location", &location), ("dates", &dates)] {
                    put(t, k, v);
                }
                verify = Some(Box::new(move |p: &Profile| p.experience.get(i).is_some_and(|r| [&r.title, &r.company, &r.location, &r.dates] == [&title, &company, &location, &dates])));
            }
            Op::AddEducation(f) => {
                let [school, degree, location, dates] = f.clean()?;
                let list = aot_or_new(&mut doc, "education")?;
                let mut t = crate::ai::assistant::profile::table_like_last(list);
                for (k, v) in [("school", &school), ("location", &location), ("degree", &degree), ("dates", &dates)] {
                    t[k] = value(v.as_str());
                }
                t["bullets"] = value(Array::new());
                list.push(t);
                let i = list.len() - 1;
                created = Some(format!("edu/{i}"));
                verify = Some(Box::new(move |p: &Profile| p.education.get(i).is_some_and(|e| [&e.school, &e.degree, &e.location, &e.dates] == [&school, &degree, &location, &dates])));
            }
            Op::SetEducation { id, fields } => {
                let Some(e @ Entry::Edu(i)) = parse_entry(id) else { bail!("{id:?} is not an education entry") };
                let t = entry_table(&mut doc, e)?;
                let [school, degree, location, dates] = fields.clean_for(t)?;
                for (k, v) in [("school", &school), ("location", &location), ("degree", &degree), ("dates", &dates)] {
                    put(t, k, v);
                }
                verify = Some(Box::new(move |p: &Profile| p.education.get(i).is_some_and(|e| [&e.school, &e.degree, &e.location, &e.dates] == [&school, &degree, &location, &dates])));
            }
            Op::AddProject(f) => {
                let [name, stack, dates] = f.clean()?;
                let bullet = first_bullet(&f.bullet)?;
                let list = aot_or_new(&mut doc, "projects")?;
                let mut t = crate::ai::assistant::profile::table_like_last(list);
                for (k, v) in [("name", &name), ("stack", &stack), ("dates", &dates)] {
                    t[k] = value(v.as_str());
                }
                let mut arr = Array::new();
                if let Some(b) = &bullet {
                    arr.push(b.as_str());
                }
                t["bullets"] = value(arr);
                list.push(t);
                let i = list.len() - 1;
                created = Some(format!("proj/{i}"));
                verify = Some(Box::new(move |p: &Profile| {
                    p.projects.get(i).is_some_and(|x| [&x.name, &x.stack, &x.dates] == [&name, &stack, &dates] && x.bullets.first() == bullet.as_ref())
                }));
            }
            Op::SetProject { id, fields } => {
                let Some(e @ Entry::Project(i)) = parse_entry(id) else { bail!("{id:?} is not a project") };
                let t = entry_table(&mut doc, e)?;
                let [name, stack, dates] = fields.clean_for(t)?;
                for (k, v) in [("name", &name), ("stack", &stack), ("dates", &dates)] {
                    put(t, k, v);
                }
                verify = Some(Box::new(move |p: &Profile| p.projects.get(i).is_some_and(|x| [&x.name, &x.stack, &x.dates] == [&name, &stack, &dates])));
            }
            Op::AddProjectBullet { project, text } => {
                let text = clean_text(text)?;
                let t = entry_table(&mut doc, Entry::Project(*project))?;
                if !t.get("bullets").is_some_and(Item::is_array) {
                    t["bullets"] = value(Array::new());
                }
                let arr = t.get_mut("bullets").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("the project's bullets are not a list"))?;
                let decor = arr.iter().last().map(|v| v.decor().clone());
                arr.push(text.as_str());
                if let (Some(d), Some(v)) = (decor, arr.get_mut(arr.len() - 1)) {
                    *v.decor_mut() = d;
                }
                let id = format!("proj/{project}/b/{}", arr.len() - 1);
                expect = Some((id.clone(), text));
                created = Some(id);
            }
            Op::Delete { id } if parse_entry(id).is_some() => {
                let e = parse_entry(id).expect("checked");
                let list = doc.get_mut(e.key()).and_then(Item::as_array_of_tables_mut).ok_or_else(|| anyhow!("no such {} ({id})", e.word()))?;
                if e.index() >= list.len() {
                    bail!("no such {} ({id})", e.word());
                }
                list.remove(e.index());
                // The last one may go (a resume builds without the section); leave no empty array behind.
                if list.is_empty() {
                    doc.remove(e.key());
                }
            }
            Op::Move { id, up } if parse_entry(id).is_some() => {
                let e = parse_entry(id).expect("checked");
                let list = doc.get_mut(e.key()).and_then(Item::as_array_of_tables_mut).ok_or_else(|| anyhow!("no such {} ({id})", e.word()))?;
                let i = e.index();
                let other = if *up { i.checked_sub(1) } else { Some(i + 1) }.filter(|o| *o < list.len() && i < list.len());
                let Some(o) = other else { bail!("can't move {id} further") };
                crate::ai::assistant::profile::move_in_aot(list, i, o);
            }
            Op::SetText { id, text } => {
                let text = clean_text(text)?;
                expect = Some((id.clone(), set_text_in(&mut doc, id, &text)?));
            }
            Op::AddBullet { role, text } => {
                let text = clean_text(text)?;
                let bullets = bullets_for_add(&mut doc, *role)?;
                let last_pos = bullets.iter().last().and_then(Table::position);
                let decor = bullets.iter().last().map(|t| t.decor().clone());
                let mut t = Table::new();
                t["text"] = value(text.clone());
                if let Some(d) = decor {
                    *t.decor_mut() = d;
                }
                if let Some(p) = last_pos {
                    t.set_position(p);
                }
                bullets.push(t);
                let id = format!("exp/{role}/b/{}", bullets.len() - 1);
                expect = Some((id.clone(), text));
                created = Some(id);
            }
            Op::Delete { id } => match parse_id(id)? {
                Target::Exp(r, b) => {
                    let bullets = bullets_of(&mut doc, r)?;
                    if b >= bullets.len() {
                        bail!("no bullet {id}");
                    }
                    if bullets.len() == 1 {
                        bail!("a role needs at least one bullet");
                    }
                    bullets.remove(b);
                }
                Target::Proj(pi, b) => {
                    let t = aot(&mut doc, "projects")?.get_mut(pi).ok_or_else(|| anyhow!("no project {pi}"))?;
                    let arr = t.get_mut("bullets").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("project has no bullets"))?;
                    if b >= arr.len() || arr.len() == 1 {
                        bail!("can't delete {id}");
                    }
                    arr.remove(b);
                }
                Target::Headline(i) => {
                    let arr = doc.get_mut("headlines").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("no headlines"))?;
                    if i >= arr.len() {
                        bail!("no headline {id}");
                    }
                    if arr.len() == 1 {
                        bail!("your profile needs at least one headline; edit this one instead");
                    }
                    arr.remove(i);
                }
                Target::Summary(i) => {
                    let summaries = aot(&mut doc, "summaries")?;
                    if i >= summaries.len() {
                        bail!("no summary {id}");
                    }
                    // The last summary may go (finish-small-leftovers): resumes are then built
                    // without a Summary section. The last headline may not (the header prints one).
                    summaries.remove(i);
                    if summaries.is_empty() {
                        doc.remove("summaries");
                    }
                }
                Target::SkillGroup(g) => {
                    let skills = aot(&mut doc, "skills")?;
                    if g >= skills.len() {
                        bail!("no skill group {id}");
                    }
                    skills.remove(g);
                    if skills.is_empty() {
                        doc.remove("skills");
                    }
                }
            },
            Op::AddHeadline { text } => {
                let text = clean_text(text)?;
                if doc.get("headlines").is_none() {
                    doc["headlines"] = value(Array::new());
                }
                let arr = doc.get_mut("headlines").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("headlines is not a list"))?;
                let decor = arr.iter().last().map(|v| v.decor().clone());
                arr.push(text.as_str());
                if let (Some(d), Some(v)) = (decor, arr.get_mut(arr.len() - 1)) {
                    *v.decor_mut() = d;
                }
                let id = format!("headline/{}", arr.len() - 1);
                expect = Some((id.clone(), text));
                created = Some(id);
            }
            Op::AddSummary { text } => {
                let text = clean_text(text)?;
                let mut t = Table::new();
                t["text"] = value(text.clone());
                let i = push_like_last(aot_or_new(&mut doc, "summaries")?, t);
                let id = format!("summary/{i}");
                expect = Some((id.clone(), text));
                created = Some(id);
            }
            Op::AddSkillGroup { category, text } => {
                let category = clean_category(category)?;
                let items = split_skills(&clean_text(text)?);
                if items.is_empty() {
                    bail!("a skill group needs at least one skill");
                }
                let mut t = Table::new();
                t["category"] = value(category);
                let mut arr = Array::new();
                for it in &items {
                    arr.push(it.as_str());
                }
                t["items"] = value(arr);
                let i = push_like_last(aot_or_new(&mut doc, "skills")?, t);
                let id = format!("skillgroup/{i}");
                expect = Some((id.clone(), items.join(", ")));
                created = Some(id);
            }
            Op::SetCategory { id, category } => {
                let Target::SkillGroup(g) = parse_id(id)? else { bail!("only a skill group has a category") };
                let category = clean_category(category)?;
                let t = aot(&mut doc, "skills")?.get_mut(g).ok_or_else(|| anyhow!("no skill group {g}"))?;
                set_keep_decor(&mut t["category"], value(category));
            }
            Op::Move { id, up } => match parse_id(id)? {
                Target::Exp(r, b) => {
                    let bullets = bullets_of(&mut doc, r)?;
                    let other = if *up { b.checked_sub(1) } else { Some(b + 1) }.filter(|o| *o < bullets.len());
                    let Some(o) = other else { bail!("can't move {id} further") };
                    if b >= bullets.len() {
                        bail!("no bullet {id}");
                    }
                    // Swap contents, keep each slot's position so print order follows the new order.
                    let (pa, pb) = (bullets.get(b).unwrap().position(), bullets.get(o).unwrap().position());
                    let mut tables: Vec<Table> = bullets.iter().cloned().collect();
                    tables.swap(b, o);
                    if let (Some(pa), Some(pb)) = (pa, pb) {
                        tables[b].set_position(pa);
                        tables[o].set_position(pb);
                    }
                    let moved = tables[o].get("text").and_then(Item::as_str).unwrap_or_default().to_string();
                    bullets.clear();
                    for t in tables {
                        bullets.push(t);
                    }
                    expect = Some((format!("exp/{r}/b/{o}"), moved));
                }
                _ => bail!("only experience bullets can be reordered"),
            },
            Op::Pin { id, pin } => {
                let Target::Exp(r, b) = parse_id(id)? else { bail!("only experience bullets can be pinned") };
                let t = exp_bullet(&mut doc, r, b)?;
                if *pin {
                    t["pin"] = value(true);
                } else {
                    t.remove("pin");
                }
            }
            Op::Boost { id, boost } => {
                let Target::Exp(r, b) = parse_id(id)? else { bail!("only experience bullets can be boosted") };
                if !boost.is_finite() || !(-5.0..=10.0).contains(boost) {
                    bail!("boost must be between -5 and 10");
                }
                let t = exp_bullet(&mut doc, r, b)?;
                if *boost == 0.0 {
                    t.remove("boost");
                } else {
                    t["boost"] = value(*boost);
                }
            }
        }
        let new_raw = doc.to_string();
        let parsed = Profile::parse(&new_raw).context("that edit would make profile.toml invalid")?;
        if let Some((id, text)) = expect {
            if !text.is_empty() && text_of(&parsed, &id).ok().as_deref() != Some(text.as_str()) {
                bail!("edit did not land where expected; profile left unchanged");
            }
        }
        if let Some(check) = verify {
            if !check(&parsed) {
                bail!("edit did not land where expected; profile left unchanged");
            }
        }
        self.backup(&raw)?;
        write_atomic(&self.path, &new_raw)?;
        Ok(created)
    }

    /// Set several items' text in one verified write with one backup (ask-claude-improve D8):
    /// every item must still hold its `expected` text (else [`ApplyError::Stale`]), only text
    /// changes are made, and it is all or nothing. The caller holds the editor's profile-write
    /// lock (`editor_api::profile_write`), so "Undo last change" reverts the whole batch.
    pub fn apply_texts(&self, edits: &[TextEdit]) -> std::result::Result<(), ApplyError> {
        let invalid = ApplyError::Invalid;
        if edits.is_empty() {
            return Err(invalid(anyhow!("nothing to change")));
        }
        let raw = std::fs::read_to_string(&self.path).with_context(|| format!("reading {}", self.path.display())).map_err(invalid)?;
        let current = Profile::parse(&raw).context("profile.toml is not a valid profile").map_err(invalid)?;
        let mut doc: DocumentMut = raw.parse().context("profile.toml is not valid TOML").map_err(invalid)?;
        let mut expect = vec![];
        for e in edits {
            let now = text_of(&current, &e.id).map_err(invalid)?;
            if now.trim() != e.expected.trim() {
                return Err(ApplyError::Stale(e.id.clone()));
            }
            let text = clean_text(&e.text).map_err(invalid)?;
            expect.push((e.id.clone(), set_text_in(&mut doc, &e.id, &text).map_err(invalid)?));
        }
        let new_raw = doc.to_string();
        let parsed = Profile::parse(&new_raw).context("that edit would make profile.toml invalid").map_err(invalid)?;
        for (id, text) in &expect {
            if text_of(&parsed, id).ok().as_deref() != Some(text.as_str()) {
                return Err(invalid(anyhow!("edit did not land where expected; profile left unchanged")));
            }
        }
        self.backup(&raw).map_err(invalid)?;
        write_atomic(&self.path, &new_raw).map_err(invalid)
    }

    /// Replace the whole file with `new_raw`, which the caller built from `before_raw`: refuses
    /// (writing nothing) when the file no longer holds `before_raw` or `new_raw` is not a valid
    /// profile; otherwise backs up `before_raw` once, then writes atomically. Returns the backup's
    /// file name. The caller holds the editor's profile-write lock (`editor_api::profile_write`).
    pub fn write_checked(&self, before_raw: &str, new_raw: &str) -> Result<String> {
        let current = std::fs::read_to_string(&self.path).with_context(|| format!("reading {}", self.path.display()))?;
        if current != before_raw {
            bail!("profile.toml changed while this edit was prepared; nothing was written");
        }
        Profile::parse(new_raw).context("that change would make profile.toml invalid")?;
        let backup = self.backup(before_raw)?;
        write_atomic(&self.path, new_raw)?;
        Ok(backup.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
    }

    fn backup(&self, raw: &str) -> Result<PathBuf> {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        crate::store::perms::create_private_dir_all(&self.backups)?;
        let name = format!("profile.{:013}.{:06}.toml", now_ms(), SEQ.fetch_add(1, Ordering::Relaxed));
        let path = self.backups.join(name);
        std::fs::write(&path, raw)?;
        crate::store::perms::make_private(&path)?;
        let mut all = self.list_backups()?;
        while all.len() > MAX_BACKUPS {
            let old = all.remove(0);
            let _ = std::fs::remove_file(old.with_extension("overrides.json"));
            let _ = std::fs::remove_file(old);
        }
        Ok(path)
    }

    fn list_backups(&self) -> Result<Vec<PathBuf>> {
        let mut v: Vec<PathBuf> = match std::fs::read_dir(&self.backups) {
            Ok(rd) => rd.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.extension().is_some_and(|x| x == "toml")).collect(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => vec![],
            Err(e) => return Err(e).with_context(|| format!("reading {}", self.backups.display())),
        };
        v.sort();
        Ok(v)
    }

    /// Restore the most recent backup. Returns false when there is nothing to undo.
    pub fn undo(&self) -> Result<bool> {
        match self.restore_latest()? {
            Some(r) => r.finish().map(|()| true),
            None => Ok(false),
        }
    }

    /// Like [`restore_latest`](Self::restore_latest), for a caller that already looked at
    /// `backup` (and its side files): restores exactly that backup, and refuses, changing nothing,
    /// unless it is still the latest.
    pub fn restore_expecting(&self, backup: &Path) -> Result<Restored> {
        if self.list_backups()?.last().map(PathBuf::as_path) != Some(backup) {
            bail!("the profile changed again since this undo was prepared; reload and try again");
        }
        self.restore(backup.to_path_buf())
    }

    /// The first half of an undo, for callers that pair it with other state: write the most recent
    /// backup over profile.toml but keep the backup. [`Restored::finish`] then deletes it, or
    /// [`Restored::revert`] puts the profile back as it was. None when there is nothing to undo.
    pub fn restore_latest(&self) -> Result<Option<Restored>> {
        self.list_backups()?.pop().map(|last| self.restore(last)).transpose()
    }

    /// Write `backup` over profile.toml, keeping it (see [`Restored`]).
    fn restore(&self, backup: PathBuf) -> Result<Restored> {
        let raw = std::fs::read_to_string(&backup).with_context(|| format!("reading {}", backup.display()))?;
        Profile::parse(&raw).context("backup is not a valid profile")?;
        // Whatever is there now, readable or not, is what a revert puts back (None: nothing was).
        let previous = match std::fs::read(&self.path) {
            Ok(bytes) => Some(bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e).with_context(|| format!("reading {}", self.path.display())),
        };
        write_atomic(&self.path, raw.as_bytes())?;
        Ok(Restored { path: self.path.clone(), backup, previous })
    }

    /// The backup `undo` would restore next (per-edit side files sit next to it).
    pub fn latest_backup(&self) -> Option<PathBuf> {
        self.list_backups().ok().and_then(|mut v| v.pop())
    }

    pub fn can_undo(&self) -> bool {
        self.list_backups().map(|v| !v.is_empty()).unwrap_or(false)
    }
}

/// A backup written over profile.toml whose undo isn't settled yet (see [`ProfileDoc::restore_latest`]).
#[must_use = "finish or revert the restored backup"]
pub struct Restored {
    path: PathBuf,
    backup: PathBuf,
    previous: Option<Vec<u8>>,
}

impl Restored {
    /// The undo stands: the backup (and then the override snapshot saved with it) is used up. If
    /// the backup can't be removed, the error says the profile was undone and what to remove, so
    /// the step isn't applied again; its snapshot stays with it. A snapshot left without its
    /// backup is never read again, so failing to remove it is ignored.
    pub fn finish(self) -> Result<()> {
        let side = self.backup.with_extension("overrides.json");
        if let Err(e) = std::fs::remove_file(&self.backup) {
            let also = if side.exists() { format!(" and {}", side.display()) } else { String::new() };
            bail!(
                "the profile was undone, but its backup could not be removed ({e}); remove {}{also} by hand before undoing again",
                self.backup.display()
            );
        }
        let _ = std::fs::remove_file(&side);
        Ok(())
    }

    /// Call the undo off: profile.toml goes back to what it was and the backup stays.
    pub fn revert(self) -> Result<()> {
        match &self.previous {
            Some(bytes) => write_atomic(&self.path, bytes),
            None => std::fs::remove_file(&self.path).with_context(|| format!("removing {}", self.path.display())),
        }
    }
}

fn write_atomic(path: &Path, content: impl AsRef<[u8]>) -> Result<()> {
    use std::io::Write;
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let dir = path.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."));
    let tmp = dir.join(format!(".profile.{}.{}.{}.tmp", std::process::id(), now_ms(), SEQ.fetch_add(1, Ordering::Relaxed)));
    let res = (|| -> Result<()> {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(content.as_ref())?;
        f.sync_all()?;
        std::fs::rename(&tmp, path)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res.with_context(|| format!("writing {}", path.display()))
}
