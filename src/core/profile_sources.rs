//! Profile writes for the sources API (add-onboarding-sources D7, D8, D12 steps 9-10): typed
//! details and links, then accepted import proposals, merged into `profile.toml` with
//! `toml_edit` (comments and order kept), re-parsed and verified before anything is written.

use crate::profile::{Link, Profile};
use crate::resume_import::{is_stand_in, ws_norm, Candidate, Fields, Proposal, Section, Status};
use crate::sources::{classify_links, links_to_write, normalise_url, LinkKind, SourcesInput};
use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use toml_edit::{value, Array, ArrayOfTables, DocumentMut, InlineTable, Item, Table, TableLike, Value};

/// What a write added or changed, per section (D24 `applied`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Applied {
    pub basics: usize,
    pub links: usize,
    pub roles: usize,
    pub bullets: usize,
    pub education: usize,
    pub skills: usize,
    pub headlines: usize,
    pub summaries: usize,
    #[serde(default)]
    pub projects: usize,
    #[serde(default)]
    pub certifications: usize,
}

impl Applied {
    pub fn total(&self) -> usize {
        self.basics + self.links + self.roles + self.bullets + self.education + self.skills + self.headlines + self.summaries + self.projects + self.certifications
    }
}

/// The new profile text and what it changed.
#[derive(Clone, Debug)]
pub struct Plan {
    pub new_raw: String,
    pub applied: Applied,
    /// False when the result equals the input (nothing to write).
    pub changed: bool,
}

/// Profile text and a value are the same: whitespace-normalised and case-insensitive, after
/// stripping the profile's markup.
fn same_text(profile_value: &str, value: &str) -> bool {
    ws_norm(&crate::latex::plain(profile_value)).to_lowercase() == ws_norm(value).to_lowercase()
}

/// Set a string in a table, keeping the old value's surrounding whitespace and comments.
pub(crate) fn set_str(t: &mut dyn TableLike, key: &str, v: &str) {
    match t.get_mut(key) {
        Some(Item::Value(old)) => {
            let decor = old.decor().clone();
            *old = Value::from(v);
            *old.decor_mut() = decor;
        }
        _ => {
            t.insert(key, value(v));
        }
    }
}

/// Push onto an inline array, formatted like its last element (after the first, which has no
/// leading space on a one-line array).
pub(crate) fn push_like_last(arr: &mut Array, v: &str) {
    let mut new = Value::from(v);
    match arr.len() {
        0 => new.decor_mut().clear(),
        1 => {
            let first = arr.get(0).map(|f| f.decor().clone()).unwrap_or_default();
            let multiline = first.prefix().and_then(|p| p.as_str()).is_some_and(|p| p.contains('\n'));
            if multiline {
                *new.decor_mut() = first;
            } else {
                new.decor_mut().set_prefix(" ");
                new.decor_mut().set_suffix("");
            }
        }
        _ => *new.decor_mut() = arr.get(arr.len() - 1).map(|l| l.decor().clone()).unwrap_or_default(),
    }
    arr.push_formatted(new);
}

pub(crate) fn basics_table(doc: &mut DocumentMut) -> Result<&mut dyn TableLike> {
    doc.get_mut("basics").and_then(Item::as_table_like_mut).ok_or_else(|| anyhow!("profile has no [basics]"))
}

/// The array of tables under `key` in `t`, made one when it is missing or an empty inline array
/// (`experience = []`).
pub(crate) fn aot_in<'a>(t: &'a mut dyn TableLike, key: &str) -> Result<&'a mut ArrayOfTables> {
    let empty_inline = matches!(t.get(key), Some(Item::Value(Value::Array(a))) if a.is_empty());
    if t.get(key).is_none() || empty_inline {
        t.remove(key);
        t.insert(key, Item::ArrayOfTables(ArrayOfTables::new()));
    }
    t.get_mut(key).and_then(Item::as_array_of_tables_mut).ok_or_else(|| anyhow!("{key} is not a list of tables"))
}

/// Replace `basics.links` with `links`, in the form the file already uses.
pub(crate) fn write_links(doc: &mut DocumentMut, links: &[Link]) -> Result<()> {
    let basics = basics_table(doc)?;
    if let Some(aot) = basics.get_mut("links").and_then(Item::as_array_of_tables_mut) {
        aot.clear();
        for l in links {
            let mut t = Table::new();
            t["label"] = value(l.label.as_str());
            t["url"] = value(l.url.as_str());
            aot.push(t);
        }
        return Ok(());
    }
    let mut arr = Array::new();
    for l in links {
        let mut it = InlineTable::new();
        it.insert("label", l.label.as_str().into());
        it.insert("url", l.url.as_str().into());
        it.fmt();
        let mut v = Value::InlineTable(it);
        v.decor_mut().set_prefix("\n  ");
        v.decor_mut().set_suffix("");
        arr.push_formatted(v);
    }
    if !links.is_empty() {
        arr.set_trailing_comma(true);
        arr.set_trailing("\n");
    }
    let mut new = Value::Array(arr);
    if let Some(Item::Value(old)) = basics.get("links") {
        *new.decor_mut() = old.decor().clone();
    }
    match basics.get_mut("links") {
        Some(item) => *item = Item::Value(new),
        None => {
            basics.insert("links", Item::Value(new));
        }
    }
    Ok(())
}

/// Merge one link proposal (D7): LinkedIn, GitHub and X replace the link of their kind or are
/// added after the earlier known kinds; others are added at the end. False when already there.
fn merge_link(working: &mut Vec<Link>, kind: LinkKind, url: &str, label: &str) -> bool {
    let key = normalise_url(url);
    if working.iter().any(|l| normalise_url(&l.url) == key) {
        return false;
    }
    let link = Link { label: label.to_string(), url: url.to_string() };
    const ORDER: [LinkKind; 3] = [LinkKind::Linkedin, LinkKind::Github, LinkKind::X];
    let Some(mine) = ORDER.iter().position(|k| *k == kind) else {
        working.push(link);
        return true;
    };
    let classified = classify_links(working);
    let index_of = |url: &str| working.iter().position(|l| l.url == url);
    if let Some(i) = classified.get(kind).and_then(|s| index_of(&s.url)) {
        working[i] = link;
    } else {
        let at = ORDER[..mine].iter().filter_map(|k| classified.get(*k)).filter_map(|s| index_of(&s.url)).max().map_or(0, |i| i + 1);
        working.insert(at, link);
    }
    true
}

/// A new project as it must be read back: (name, stack, dates, link, bullets).
type NewProject = (String, String, String, Option<String>, Vec<String>);

/// What the re-parsed profile must hold afterwards (D12 step 10).
#[derive(Default)]
struct Expect {
    basics: Vec<(&'static str, Option<String>)>,
    headlines: Vec<String>,
    summaries: Vec<String>,
    links: Option<Vec<Link>>,
    /// New roles: (title, company, dates, location, bullets).
    roles: Vec<(String, String, String, String, Vec<String>)>,
    /// Bullets added to an existing role: (role index, text).
    bullets: Vec<(usize, String)>,
    education: Vec<(String, String, String, String)>,
    skills: Vec<(String, Vec<String>)>,
    projects: Vec<NewProject>,
    /// Bullets added to an existing project: (project index, text).
    project_bullets: Vec<(usize, String)>,
    certifications: Vec<String>,
}

impl Expect {
    fn holds(&self, p: &Profile) -> bool {
        let b = &p.basics;
        let basics_ok = self.basics.iter().all(|(k, v)| match *k {
            "name" => Some(&b.name) == v.as_ref(),
            "first_name" => Some(&b.first_name) == v.as_ref(),
            "email" => Some(&b.email) == v.as_ref(),
            "phone" => Some(&b.phone) == v.as_ref(),
            _ => b.location == *v,
        });
        let new_roles = p.experience.len() >= self.roles.len()
            && p.experience[p.experience.len() - self.roles.len()..].iter().zip(&self.roles).all(|(r, (t, c, d, l, bs))| {
                (&r.title, &r.company, &r.dates, &r.location) == (t, c, d, l) && r.bullets.iter().map(|b| &b.text).eq(bs.iter())
            });
        let new_projects = p.projects.len() >= self.projects.len()
            && p.projects[p.projects.len() - self.projects.len()..]
                .iter()
                .zip(&self.projects)
                .all(|(q, (n, s, d, l, bs))| (&q.name, &q.stack, &q.dates, &q.link, &q.bullets) == (n, s, d, l, bs));
        let certs = p.certifications.as_deref().unwrap_or_default();
        basics_ok
            && new_projects
            && self.project_bullets.iter().all(|(i, t)| p.projects.get(*i).is_some_and(|q| q.bullets.contains(t)))
            && self.certifications.iter().all(|c| certs.split(" | ").any(|have| have == c))
            && self.headlines.iter().all(|h| p.headlines.contains(h))
            && self.summaries.iter().all(|t| p.summaries.iter().any(|s| s.text == *t))
            && self.links.as_ref().is_none_or(|l| b.links == *l)
            && new_roles
            && self.bullets.iter().all(|(i, t)| p.experience.get(*i).is_some_and(|r| r.bullets.iter().any(|b| b.text == *t)))
            && self.education.iter().all(|(s, d, y, l)| p.education.iter().any(|e| (&e.school, &e.degree, &e.dates, &e.location) == (s, d, y, l)))
            && self.skills.iter().all(|(c, items)| p.skills.iter().any(|g| g.category == *c && items.iter().all(|i| g.items.contains(i))))
    }
}

/// Build the new `profile.toml` from `raw`: first `sources` (D8 basics, D7 links), then the
/// proposals whose ids are in `write` (all of `proposals` are given, so a bullet can find its
/// role). The caller has already validated the input and refused conflicts. The result is
/// re-parsed and every written value checked; any failure is an error and nothing changes.
pub fn plan(raw: &str, sources: Option<&SourcesInput>, proposals: &[Proposal], write: &BTreeSet<String>) -> Result<Plan> {
    let current = Profile::parse(raw).context("profile.toml is not a valid profile")?;
    let mut doc: DocumentMut = raw.parse().context("profile.toml is not valid TOML")?;
    let mut applied = Applied::default();
    let mut expect = Expect::default();

    // Typed details (D8).
    let set_basic = |doc: &mut DocumentMut, key: &'static str, v: &str, applied: &mut Applied, expect: &mut Expect| -> Result<()> {
        set_str(basics_table(doc)?, key, v);
        expect.basics.push((key, Some(v.to_string())));
        if key == "name" {
            let first = v.split_whitespace().next().unwrap_or_default().to_string();
            set_str(basics_table(doc)?, "first_name", &first);
            expect.basics.push(("first_name", Some(first)));
        }
        applied.basics += 1;
        Ok(())
    };
    if let Some(b) = sources.and_then(|s| s.basics.as_ref()) {
        if let Some(name) = &b.name {
            let name = ws_norm(name);
            if name != current.basics.name {
                set_basic(&mut doc, "name", &name, &mut applied, &mut expect)?;
            }
        }
        if let Some(email) = &b.email {
            let email = email.trim().to_lowercase();
            if email != current.basics.email {
                set_basic(&mut doc, "email", &email, &mut applied, &mut expect)?;
            }
        }
        if let Some(phone) = &b.phone {
            let phone = phone.as_deref().unwrap_or_default().trim().to_string();
            if phone != current.basics.phone {
                set_basic(&mut doc, "phone", &phone, &mut applied, &mut expect)?;
            }
        }
        if let Some(loc) = &b.location {
            match loc.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
                None if current.basics.location.is_some() => {
                    basics_table(&mut doc)?.remove("location");
                    expect.basics.push(("location", None));
                    applied.basics += 1;
                }
                None => {}
                Some(l) if current.basics.location.as_deref() != Some(l) => set_basic(&mut doc, "location", l, &mut applied, &mut expect)?,
                Some(_) => {}
            }
        }
        if let Some(h) = b.headline.as_ref().and_then(|h| h.as_deref()).map(str::trim).filter(|h| !h.is_empty()) {
            let same = |x: &String| ws_norm(x).to_lowercase() == ws_norm(h).to_lowercase();
            if !current.headlines.iter().any(same) {
                let arr = doc.get_mut("headlines").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("headlines is not a list"))?;
                push_like_last(arr, h);
                expect.headlines.push(h.to_string());
                applied.headlines += 1;
            }
        }
    }

    // Typed links replace the whole array (D7); link proposals merge into the result.
    let mut working = current.basics.links.clone();
    if let Some(l) = sources.and_then(|s| s.links.as_ref()) {
        let new = links_to_write(l, &working);
        applied.links += new.iter().filter(|n| !working.iter().any(|w| normalise_url(&w.url) == normalise_url(&n.url))).count();
        working = new;
    }

    let chosen: Vec<&Proposal> = proposals.iter().filter(|p| write.contains(&p.candidate.id) && p.status != Status::Same).collect();
    let mut new_certs: Vec<&str> = vec![];
    for p in &chosen {
        let c = &p.candidate;
        match (&c.section, &c.fields) {
            (Section::Basics, _) => {
                let key = match c.field.as_str() {
                    "name" => "name",
                    "email" => "email",
                    "phone" => "phone",
                    "location" => "location",
                    other => bail!("unknown basics field {other}"),
                };
                set_basic(&mut doc, key, &c.value, &mut applied, &mut expect)?;
            }
            (Section::Headline, None) => {
                let arr = doc.get_mut("headlines").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("headlines is not a list"))?;
                // Replacing the blank profile's stand-in, or added next to the headlines there.
                let stand_in = (p.status == Status::Replaces).then(|| arr.iter().position(|v| v.as_str().is_some_and(is_stand_in))).flatten();
                match stand_in {
                    Some(at) => {
                        let old = arr.get_mut(at).ok_or_else(|| anyhow!("no headline {at}"))?;
                        let decor = old.decor().clone();
                        *old = Value::from(c.value.as_str());
                        *old.decor_mut() = decor;
                    }
                    None => push_like_last(arr, &c.value),
                }
                expect.headlines.push(c.value.clone());
                applied.headlines += 1;
            }
            (Section::Summary, None) => {
                let list = aot_in(doc.as_table_mut(), "summaries")?;
                let stand_in = (p.status == Status::Replaces).then(|| current.summaries.iter().position(|s| is_stand_in(&s.text))).flatten();
                match stand_in.and_then(|at| list.get_mut(at)) {
                    Some(t) => set_str(t, "text", &c.value),
                    None => {
                        let mut t = Table::new();
                        t["text"] = value(c.value.as_str());
                        list.push(t);
                    }
                }
                expect.summaries.push(c.value.clone());
                applied.summaries += 1;
            }
            (Section::Links, Some(Fields::Link { url, label })) => {
                let kind = LinkKind::parse(&c.field).unwrap_or(LinkKind::Other);
                if merge_link(&mut working, kind, url, label) {
                    applied.links += 1;
                }
            }
            (Section::Roles, Some(Fields::Role { title, company, dates, location })) => {
                let bullets: Vec<String> =
                    chosen.iter().filter(|b| b.candidate.parent.as_deref() == Some(c.id.as_str())).map(|b| b.candidate.value.clone()).collect();
                if bullets.is_empty() {
                    bail!("a new role needs at least one bullet");
                }
                let mut t = Table::new();
                t["title"] = value(title.as_str());
                t["company"] = value(company.as_str());
                t["location"] = value(location.as_str());
                t["dates"] = value(dates.as_str());
                let mut bs = ArrayOfTables::new();
                for text in &bullets {
                    let mut bt = Table::new();
                    bt["text"] = value(text.as_str());
                    bs.push(bt);
                }
                t.insert("bullets", Item::ArrayOfTables(bs));
                aot_in(doc.as_table_mut(), "experience")?.push(t);
                applied.roles += 1;
                applied.bullets += bullets.len();
                expect.roles.push((title.clone(), company.clone(), dates.clone(), location.clone(), bullets));
            }
            (Section::Roles, None) => {
                // A bullet of a new role is written with it; here only bullets of an existing role.
                let parent = proposals.iter().find(|r| Some(r.candidate.id.as_str()) == c.parent.as_deref());
                let Some(Proposal { status: Status::Same, candidate: Candidate { fields: Some(Fields::Role { title, company, dates, .. }), .. }, .. }) = parent else { continue };
                let at = current
                    .experience
                    .iter()
                    .position(|r| same_text(&r.title, title) && same_text(&r.company, company) && same_text(&r.dates, dates))
                    .ok_or_else(|| anyhow!("the role for a bullet is no longer in the profile"))?;
                let role = aot_in(doc.as_table_mut(), "experience")?.get_mut(at).ok_or_else(|| anyhow!("no role {at}"))?;
                let bullets = aot_in(role, "bullets")?;
                let last = bullets.iter().last().map(|t| (t.position(), t.decor().clone()));
                let mut bt = Table::new();
                bt["text"] = value(c.value.as_str());
                if let Some((pos, decor)) = last {
                    *bt.decor_mut() = decor;
                    if let Some(pos) = pos {
                        bt.set_position(pos);
                    }
                }
                bullets.push(bt);
                applied.bullets += 1;
                expect.bullets.push((at, c.value.clone()));
            }
            (Section::Education, Some(Fields::Entry { school, degree, dates, location })) => {
                let mut t = Table::new();
                t["school"] = value(school.as_str());
                t["location"] = value(location.as_str());
                t["degree"] = value(degree.as_str());
                t["dates"] = value(dates.as_str());
                t["bullets"] = value(Array::new());
                aot_in(doc.as_table_mut(), "education")?.push(t);
                applied.education += 1;
                expect.education.push((school.clone(), degree.clone(), dates.clone(), location.clone()));
            }
            (Section::Skills, Some(Fields::Group { category, items })) => {
                let existing = current.skills.iter().position(|g| same_text(&g.category, category));
                match existing {
                    Some(at) => {
                        let missing: Vec<&String> = items.iter().filter(|i| !current.skills[at].items.iter().any(|have| same_text(have, i))).collect();
                        if missing.is_empty() {
                            continue;
                        }
                        let group = aot_in(doc.as_table_mut(), "skills")?.get_mut(at).ok_or_else(|| anyhow!("no skill group {at}"))?;
                        let arr = group.get_mut("items").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("a skill group has no items list"))?;
                        for m in &missing {
                            push_like_last(arr, m);
                        }
                        expect.skills.push((current.skills[at].category.clone(), missing.into_iter().cloned().collect()));
                    }
                    None => {
                        let mut t = Table::new();
                        t["category"] = value(category.as_str());
                        let mut arr = Array::new();
                        for i in items {
                            arr.push(i.as_str());
                        }
                        t["items"] = value(arr);
                        aot_in(doc.as_table_mut(), "skills")?.push(t);
                        expect.skills.push((category.clone(), items.clone()));
                    }
                }
                applied.skills += 1;
            }
            (Section::Projects, Some(Fields::Project { name, stack, dates, link })) => {
                let bullets: Vec<String> =
                    chosen.iter().filter(|b| b.candidate.parent.as_deref() == Some(c.id.as_str())).map(|b| b.candidate.value.clone()).collect();
                // A bare link is saved with https:// in front (as links are, D13).
                if bullets.is_empty() {
                    bail!("a new project needs at least one bullet");
                }
                let link = (!link.is_empty()).then(|| if link.starts_with("https://") { link.clone() } else { format!("https://{link}") });
                let mut t = Table::new();
                t["name"] = value(name.as_str());
                t["stack"] = value(stack.as_str());
                t["dates"] = value(dates.as_str());
                if let Some(l) = &link {
                    t["link"] = value(l.as_str());
                }
                let mut arr = Array::new();
                for b in &bullets {
                    arr.push(b.as_str());
                }
                t["bullets"] = value(arr);
                aot_in(doc.as_table_mut(), "projects")?.push(t);
                applied.projects += 1;
                applied.bullets += bullets.len();
                expect.projects.push((name.clone(), stack.clone(), dates.clone(), link, bullets));
            }
            (Section::Projects, None) => {
                // A bullet of a new project is written with it; here only bullets of an existing one.
                let parent = proposals.iter().find(|r| Some(r.candidate.id.as_str()) == c.parent.as_deref());
                let Some(Proposal { status: Status::Same, candidate: Candidate { fields: Some(Fields::Project { name, .. }), .. }, .. }) = parent else { continue };
                let at = current.projects.iter().position(|p| same_text(&p.name, name)).ok_or_else(|| anyhow!("the project for a bullet is no longer in the profile"))?;
                let project = aot_in(doc.as_table_mut(), "projects")?.get_mut(at).ok_or_else(|| anyhow!("no project {at}"))?;
                if project.get("bullets").is_none() {
                    project["bullets"] = value(Array::new());
                }
                let arr = project.get_mut("bullets").and_then(Item::as_array_mut).ok_or_else(|| anyhow!("a project's bullets are not a list"))?;
                push_like_last(arr, &c.value);
                applied.bullets += 1;
                expect.project_bullets.push((at, c.value.clone()));
            }
            (Section::Certifications, None) => {
                new_certs.push(&c.value);
                applied.certifications += 1;
                expect.certifications.push(c.value.clone());
            }
            _ => bail!("proposal {} has the wrong shape", c.id),
        }
    }
    // Certifications are one text in the profile, joined with " | " (as the profile writes them).
    if !new_certs.is_empty() {
        let have = current.certifications.as_deref().map(str::trim).filter(|c| !c.is_empty());
        let joined = have.into_iter().chain(new_certs).collect::<Vec<_>>().join(" | ");
        set_str(doc.as_table_mut(), "certifications", &joined);
    }
    if working != current.basics.links {
        write_links(&mut doc, &working)?;
        expect.links = Some(working);
    }

    let new_raw = doc.to_string();
    let parsed = Profile::parse(&new_raw).context("the result would not be a valid profile")?;
    if !expect.holds(&parsed) {
        bail!("the result did not hold every written value");
    }
    let changed = new_raw != raw;
    Ok(Plan { new_raw: if changed { new_raw } else { raw.to_string() }, applied, changed })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profile::Profile;
    use crate::sources::{BasicsInput, LinksInput, OtherInput};
    use std::path::PathBuf;

    fn fixture(rel: &str) -> String {
        std::fs::read_to_string(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(rel)).unwrap()
    }

    fn blank() -> String {
        fixture("sources/blank-profile.toml")
    }

    fn demo(raw: &str) -> Vec<Proposal> {
        let lex = crate::keywords::Lexicon::load(&PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/lexicon.txt"), &[]).unwrap();
        let c = crate::resume_import::propose(&fixture("sources/demo-resume.txt"), &lex);
        crate::resume_import::with_status(&c.proposals, &Profile::parse(raw).unwrap())
    }

    fn ids(list: &[&str]) -> BTreeSet<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn links(p: &Profile) -> Vec<(String, String)> {
        p.basics.links.iter().map(|l| (l.label.clone(), l.url.clone())).collect()
    }

    fn typed_links(linkedin: Option<&str>, portfolio: Option<&str>) -> LinksInput {
        LinksInput { linkedin: linkedin.map(String::from), github: None, x: Some(String::new()), portfolio: portfolio.map(String::from), other: vec![] }
    }

    #[test]
    fn sources_write_details_links_and_a_headline() {
        let raw = blank();
        let input = SourcesInput {
            basics: Some(BasicsInput {
                phone: Some(Some("+1 555 010 0199".into())),
                location: Some(Some("Springfield, Illinois".into())),
                headline: Some(Some("Data Analyst".into())),
                ..Default::default()
            }),
            links: Some(LinksInput {
                other: vec![OtherInput { label: "Blog".into(), url: "https://blog.example.com".into() }],
                ..typed_links(Some("https://www.linkedin.com/in/demo-jordan-sample/"), Some("https://jordan.example.com"))
            }),
        };
        let plan = plan(&raw, Some(&input), &[], &BTreeSet::new()).unwrap();
        assert!(plan.changed);
        assert_eq!(plan.applied, Applied { basics: 2, links: 3, headlines: 1, ..Default::default() });
        let p = Profile::parse(&plan.new_raw).unwrap();
        assert_eq!(p.basics.phone, "+1 555 010 0199");
        assert_eq!(p.basics.location.as_deref(), Some("Springfield, Illinois"));
        assert_eq!(p.headlines, vec!["Your headline".to_string(), "Data Analyst".to_string()]);
        assert!(plan.new_raw.contains("headlines = [\"Your headline\", \"Data Analyst\"]"), "{}", plan.new_raw);
        assert_eq!(
            links(&p),
            vec![
                ("linkedin.com/in/demo-jordan-sample".into(), "https://www.linkedin.com/in/demo-jordan-sample/".into()),
                ("jordan.example.com".into(), "https://jordan.example.com".into()),
                ("Blog".into(), "https://blog.example.com".into()),
            ]
        );
        assert!(plan.new_raw.starts_with("# A minimal, fictional profile"), "comments are kept");
        assert_eq!(p.basics.name, "Your Name", "untouched");
    }

    #[test]
    fn d13_first_name_is_the_first_word_of_the_name() {
        let input = SourcesInput { basics: Some(BasicsInput { name: Some("  Jordan   Q. Sample ".into()), ..Default::default() }), links: None };
        let p = Profile::parse(&plan(&blank(), Some(&input), &[], &BTreeSet::new()).unwrap().new_raw).unwrap();
        assert_eq!((p.basics.name.as_str(), p.basics.first_name.as_str()), ("Jordan Q. Sample", "Jordan"));
        // Applying the name proposal does the same.
        let raw = blank();
        let ps = demo(&raw);
        let p = Profile::parse(&plan(&raw, None, &ps, &ids(&["p1"])).unwrap().new_raw).unwrap();
        assert_eq!((p.basics.name.as_str(), p.basics.first_name.as_str()), ("Jordan Sample", "Jordan"));
    }

    /// wizard-w2 (d10-2): the name and email typed in step 1 go into the same plan as the ticked
    /// proposals, with first_name from the name; the resume's own name and email are not used.
    #[test]
    fn wizard_w2_step_one_name_and_email_join_the_proposals_in_one_plan() {
        let raw = blank();
        let ps = demo(&raw);
        let input = SourcesInput {
            basics: Some(BasicsInput { name: Some("Jordan Sample".into()), email: Some(" Jordan.Sample@Example.com ".into()), phone: Some(Some("+1 555 010 0199".into())), ..Default::default() }),
            links: None,
        };
        let plan = plan(&raw, Some(&input), &ps, &ids(&["p15"])).unwrap();
        assert_eq!(plan.applied, Applied { basics: 3, education: 1, ..Default::default() });
        let p = Profile::parse(&plan.new_raw).unwrap();
        assert_eq!((p.basics.name.as_str(), p.basics.first_name.as_str(), p.basics.email.as_str()), ("Jordan Sample", "Jordan", "jordan.sample@example.com"));
        assert_eq!(p.basics.phone, "+1 555 010 0199");
        assert!(plan.new_raw.starts_with("# A minimal, fictional profile"), "comments are kept");
        // The same name and email again: nothing to write.
        let again = super::plan(&plan.new_raw, Some(&input), &[], &BTreeSet::new()).unwrap();
        assert!(!again.changed, "{}", again.new_raw);
    }

    #[test]
    fn clearing_phone_and_location() {
        let raw = blank().replace("phone = \"\"", "phone = \"+1 555 010 0199\"\nlocation = \"Springfield, Illinois\"");
        let input = SourcesInput { basics: Some(BasicsInput { phone: Some(None), location: Some(Some(String::new())), ..Default::default() }), links: None };
        let plan = plan(&raw, Some(&input), &[], &BTreeSet::new()).unwrap();
        let p = Profile::parse(&plan.new_raw).unwrap();
        assert_eq!((p.basics.phone.as_str(), p.basics.location.clone()), ("", None));
        assert!(!plan.new_raw.contains("location"));
    }

    #[test]
    fn equal_input_changes_nothing() {
        let raw = blank().replace("links = []", "links = [{ label = \"My site\", url = \"https://jordan.example.com\" }]");
        let input = SourcesInput {
            basics: Some(BasicsInput { name: Some("Your Name".into()), headline: Some(Some(" your   HEADLINE ".into())), ..Default::default() }),
            links: Some(typed_links(None, Some("https://jordan.example.com"))),
        };
        let plan = plan(&raw, Some(&input), &[], &BTreeSet::new()).unwrap();
        assert!(!plan.changed, "{}", plan.new_raw);
        assert_eq!(plan.new_raw, raw);
        assert_eq!(plan.applied.total(), 0);
    }

    #[test]
    fn demo_proposals_on_the_blank_profile() {
        let raw = blank();
        let ps = demo(&raw);
        let write = ids(&["p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10", "p11", "p15", "p16", "p17"]);
        let plan = plan(&raw, None, &ps, &write).unwrap();
        assert_eq!(plan.applied, Applied { basics: 2, links: 4, roles: 1, bullets: 2, education: 1, skills: 2, headlines: 0, summaries: 0, projects: 0, certifications: 0 });
        let p = Profile::parse(&plan.new_raw).unwrap();
        assert_eq!(p.basics.phone, "+1 555 010 0199");
        assert_eq!(p.basics.location.as_deref(), Some("Springfield, Illinois"));
        assert_eq!(
            links(&p),
            vec![
                ("linkedin.com/in/demo-jordan-sample".into(), "https://linkedin.com/in/demo-jordan-sample".into()),
                ("github.com/demo-jordan-sample".into(), "https://github.com/demo-jordan-sample".into()),
                ("x.com/demo_jsample".into(), "https://x.com/demo_jsample".into()),
                ("jordan.example.com".into(), "https://jordan.example.com".into()),
            ]
        );
        assert_eq!(p.experience.len(), 1);
        let r = &p.experience[0];
        assert_eq!((r.title.as_str(), r.company.as_str(), r.dates.as_str(), r.location.as_str()), ("Data Analyst", "Example Analytics", "Jan 2021 – Present", ""));
        assert_eq!(
            r.bullets.iter().map(|b| b.text.as_str()).collect::<Vec<_>>(),
            vec!["Built a weekly sales dashboard in SQL and Python used by 4 regional teams", "Cleaned and merged 3 legacy customer lists into one reviewed table"]
        );
        assert!(r.tech.is_empty() && r.bullets.iter().all(|b| b.tags.is_empty()));
        assert_eq!(p.education.len(), 1);
        assert_eq!((p.education[0].school.as_str(), p.education[0].degree.as_str(), p.education[0].dates.as_str()), ("Sample State University", "B.S. in Statistics", "2014 – 2018"));
        assert!(p.education[0].bullets.is_empty());
        assert_eq!(p.skills.iter().map(|g| (g.category.as_str(), g.items.join(", "))).collect::<Vec<_>>(), vec![("Languages", "Python, SQL, R".to_string()), ("Tools", "Excel, Tableau, Git".to_string())]);
        assert!(!plan.new_raw.contains("experience = []") && !plan.new_raw.contains("skills = []"));
    }

    #[test]
    fn typed_values_then_proposals_in_one_write() {
        let raw = blank();
        let ps = demo(&raw);
        let input = SourcesInput {
            basics: Some(BasicsInput { headline: Some(Some("Data Analyst".into())), ..Default::default() }),
            links: Some(LinksInput { x: Some("https://x.com/demo_jsample".into()), portfolio: Some("https://jordan.example.com".into()), ..Default::default() }),
        };
        let write = ids(&["p3", "p4", "p5", "p6", "p9", "p10", "p11", "p15", "p16", "p17"]);
        let plan = plan(&raw, Some(&input), &ps, &write).unwrap();
        assert_eq!(plan.applied, Applied { basics: 2, links: 4, roles: 1, bullets: 2, education: 1, skills: 2, headlines: 1, summaries: 0, projects: 0, certifications: 0 });
        let p = Profile::parse(&plan.new_raw).unwrap();
        let urls: Vec<String> = p.basics.links.iter().map(|l| l.url.clone()).collect();
        assert_eq!(urls, vec!["https://linkedin.com/in/demo-jordan-sample", "https://github.com/demo-jordan-sample", "https://x.com/demo_jsample", "https://jordan.example.com"]);
    }

    #[test]
    fn merging_into_a_full_profile_keeps_comments_order_and_ids() {
        let raw = fixture("profile.toml");
        let before = Profile::parse(&raw).unwrap();
        let ps = demo(&raw);
        let id = |field: &str, value: &str| ps.iter().find(|p| p.candidate.field == field && p.candidate.value.starts_with(value)).unwrap().candidate.id.clone();
        let languages = ps.iter().find(|p| p.candidate.value.starts_with("Languages")).unwrap();
        assert_eq!(serde_json::to_value(languages.status).unwrap(), "merges");
        let write: BTreeSet<String> = [id("role", "Junior"), id("bullet", "Prepared"), id("group", "Languages"), id("group", "Tools"), id("entry", "Sample"), id("portfolio", "https")].into_iter().collect();
        let plan = plan(&raw, None, &ps, &write).unwrap();
        let after = Profile::parse(&plan.new_raw).unwrap();
        // Existing roles keep their order and bullets (so exp/<i>/b/<j> ids stay valid); the new one is last.
        assert_eq!(after.experience.len(), before.experience.len() + 1);
        for (a, b) in before.experience.iter().zip(&after.experience) {
            assert_eq!((&a.title, &a.company, a.bullets.len()), (&b.title, &b.company, b.bullets.len()));
        }
        let last = after.experience.last().unwrap();
        assert_eq!((last.title.as_str(), last.bullets.len()), ("Junior Analyst", 1));
        let langs = after.skills.iter().find(|g| g.category == "Languages").unwrap();
        let before_langs = before.skills.iter().find(|g| g.category == "Languages").unwrap();
        assert!(langs.items.starts_with(&before_langs.items));
        assert!(langs.items.contains(&"Python".to_string()) && langs.items.contains(&"R".to_string()));
        assert_eq!(after.skills.last().unwrap().category, "Tools");
        assert_eq!(after.education.last().unwrap().school, "Sample State University");
        assert_eq!(after.basics.links.len(), before.basics.links.len() + 1);
        assert_eq!(after.basics.links.last().unwrap().url, "https://jordan.example.com");
        // Comments survive.
        for line in raw.lines().filter(|l| l.trim_start().starts_with('#')) {
            assert!(plan.new_raw.contains(line), "lost comment line");
        }
        assert_eq!(after.projects.len(), before.projects.len());
        assert_eq!(after.summaries.len(), before.summaries.len());
    }

    #[test]
    fn bullets_join_an_existing_equal_role() {
        let raw = blank().replace("experience = []\n", "")
            + "\n[[experience]]\ntitle = \"Junior Analyst\"\ncompany = \"Sample Retail Co\"\nlocation = \"\"\ndates = \"Jun 2018 – Dec 2020\"\n\n[[experience.bullets]]\ntext = \"Prepared monthly inventory reports in Excel\"\n";
        let ps = demo(&raw);
        let p14 = ps.iter().find(|p| p.candidate.value.starts_with("Answered")).unwrap();
        assert_eq!(p14.candidate.parent.as_deref(), Some("p12"));
        let plan = plan(&raw, None, &ps, &ids(&[&p14.candidate.id])).unwrap();
        assert_eq!(plan.applied, Applied { bullets: 1, ..Default::default() });
        let p = Profile::parse(&plan.new_raw).unwrap();
        assert_eq!(p.experience.len(), 1);
        assert_eq!(p.experience[0].bullets.iter().map(|b| b.text.as_str()).collect::<Vec<_>>(), vec!["Prepared monthly inventory reports in Excel", "Answered ad-hoc data questions from store managers"]);
    }

    #[test]
    fn a_replacing_link_proposal_takes_the_place_of_its_kind() {
        let raw = blank().replace(
            "links = []",
            "links = [\n  { label = \"Blog\", url = \"https://blog.example.com\" },\n  { label = \"github.com/someone-else\", url = \"https://github.com/someone-else\" },\n]",
        );
        let ps = demo(&raw);
        let gh = ps.iter().find(|p| p.candidate.field == "github").unwrap();
        assert_eq!(serde_json::to_value(gh.status).unwrap(), "replaces");
        let li = ps.iter().find(|p| p.candidate.field == "linkedin").unwrap();
        let plan = plan(&raw, None, &ps, &ids(&[&gh.candidate.id, &li.candidate.id])).unwrap();
        let p = Profile::parse(&plan.new_raw).unwrap();
        assert_eq!(
            p.basics.links.iter().map(|l| l.url.as_str()).collect::<Vec<_>>(),
            vec!["https://linkedin.com/in/demo-jordan-sample", "https://blog.example.com", "https://github.com/demo-jordan-sample"]
        );
    }
}
