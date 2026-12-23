//! Per-resume overrides: replace or hide profile lines for one job without touching profile.toml.
//! Kept in the store's `overrides` table under the job's key (see [`key`]).

use crate::profile::Profile;
use crate::profile_edit::{parse_id, Target};
use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Overrides {
    #[serde(default)]
    pub replace: BTreeMap<String, String>,
    #[serde(default)]
    pub hide: Vec<String>,
    /// Profile text each override was made against; an override whose text no longer matches is
    /// stale and skipped instead of landing on a different line.
    #[serde(default)]
    pub was: BTreeMap<String, String>,
}

/// How a profile edit shifted bullet ids.
#[derive(Clone, Debug)]
pub enum Reindex {
    /// Experience bullet `exp/role/b/index` was deleted.
    Delete { role: usize, index: usize },
    /// Experience bullets `a` and `b` of `role` swapped places.
    Swap { role: usize, a: usize, b: usize },
    /// Project bullet `proj/project/b/index` was deleted.
    ProjDelete { project: usize, index: usize },
    /// `<prefix>/index` was removed (`headline`, `summary` or `skillgroup`; add-assistant D7).
    TopDelete { prefix: &'static str, index: usize },
    /// `<prefix>/from` moved to `to`; the ones between shift by one.
    TopMove { prefix: &'static str, from: usize, to: usize },
    /// Role `role` was removed: its bullets go, later roles shift up.
    RoleDelete { role: usize },
    /// Role `from` moved to `to`.
    RoleMove { from: usize, to: usize },
    /// Bullet `from` of `role` moved to `to`.
    BulletMove { role: usize, from: usize, to: usize },
    /// Project `project` was removed.
    ProjectDelete { project: usize },
    /// Project `from` moved to `to`.
    ProjectMove { from: usize, to: usize },
    /// Bullet `from` of project `project` moved to `to`.
    ProjBulletMove { project: usize, from: usize, to: usize },
}

/// Where index `i` goes when the item at `from` moves to `to`.
pub fn moved_index(i: usize, from: usize, to: usize) -> usize {
    if i == from {
        to
    } else if from < to && i > from && i <= to {
        i - 1
    } else if to < from && i >= to && i < from {
        i + 1
    } else {
        i
    }
}

/// Where index `i` goes when `gone` is removed (None for `gone` itself).
fn after_delete(i: usize, gone: usize) -> Option<usize> {
    match i.cmp(&gone) {
        std::cmp::Ordering::Equal => None,
        std::cmp::Ordering::Greater => Some(i - 1),
        std::cmp::Ordering::Less => Some(i),
    }
}

impl Reindex {
    /// New id for `id`: Some(same or shifted) or None when its line was deleted.
    pub fn map(&self, id: &str) -> Option<String> {
        match (self, parse_id(id)) {
            (Reindex::Delete { role, index }, Ok(Target::Exp(r, b))) if r == *role => match b.cmp(index) {
                std::cmp::Ordering::Equal => None,
                std::cmp::Ordering::Greater => Some(format!("exp/{r}/b/{}", b - 1)),
                std::cmp::Ordering::Less => Some(id.to_string()),
            },
            (Reindex::Swap { role, a, b: o }, Ok(Target::Exp(r, b))) if r == *role => Some(if b == *a {
                format!("exp/{r}/b/{o}")
            } else if b == *o {
                format!("exp/{r}/b/{a}")
            } else {
                id.to_string()
            }),
            (Reindex::ProjDelete { project, index }, Ok(Target::Proj(p, b))) if p == *project => match b.cmp(index) {
                std::cmp::Ordering::Equal => None,
                std::cmp::Ordering::Greater => Some(format!("proj/{p}/b/{}", b - 1)),
                std::cmp::Ordering::Less => Some(id.to_string()),
            },
            (Reindex::TopDelete { prefix, index }, _) => match id.split_once('/') {
                Some((p, i)) if p == *prefix => i.parse::<usize>().ok().map_or(Some(id.to_string()), |i| after_delete(i, *index).map(|i| format!("{p}/{i}"))),
                _ => Some(id.to_string()),
            },
            (Reindex::TopMove { prefix, from, to }, _) => match id.split_once('/') {
                Some((p, i)) if p == *prefix => Some(i.parse::<usize>().map_or(id.to_string(), |i| format!("{p}/{}", moved_index(i, *from, *to)))),
                _ => Some(id.to_string()),
            },
            (Reindex::RoleDelete { role }, Ok(Target::Exp(r, b))) => after_delete(r, *role).map(|r| format!("exp/{r}/b/{b}")),
            (Reindex::RoleMove { from, to }, Ok(Target::Exp(r, b))) => Some(format!("exp/{}/b/{b}", moved_index(r, *from, *to))),
            (Reindex::BulletMove { role, from, to }, Ok(Target::Exp(r, b))) if r == *role => Some(format!("exp/{r}/b/{}", moved_index(b, *from, *to))),
            (Reindex::ProjectDelete { project }, Ok(Target::Proj(p, b))) => after_delete(p, *project).map(|p| format!("proj/{p}/b/{b}")),
            (Reindex::ProjectMove { from, to }, Ok(Target::Proj(p, b))) => Some(format!("proj/{}/b/{b}", moved_index(p, *from, *to))),
            (Reindex::ProjBulletMove { project, from, to }, Ok(Target::Proj(p, b))) if p == *project => Some(format!("proj/{p}/b/{}", moved_index(b, *from, *to))),
            _ => Some(id.to_string()),
        }
    }
}

/// The key a job's overrides are stored under: its lowercase slug.
pub fn key(job: &str) -> Result<String> {
    let slug = crate::engine::slugify(job).to_ascii_lowercase();
    if slug.is_empty() {
        bail!("job name has no letters or digits");
    }
    Ok(slug)
}

impl Overrides {
    /// Record the profile text an override for `id` was made against.
    pub fn remember(&mut self, id: &str, profile_text: &str) {
        self.was.insert(id.to_string(), profile_text.to_string());
    }

    /// Re-map ids after a profile edit; entries for deleted lines are dropped.
    pub fn reindex(&mut self, r: &Reindex) {
        self.replace = std::mem::take(&mut self.replace).into_iter().filter_map(|(k, v)| r.map(&k).map(|k| (k, v))).collect();
        self.was = std::mem::take(&mut self.was).into_iter().filter_map(|(k, v)| r.map(&k).map(|k| (k, v))).collect();
        self.hide = std::mem::take(&mut self.hide).into_iter().filter_map(|k| r.map(&k)).collect();
    }

    pub fn is_empty(&self) -> bool {
        self.replace.is_empty() && self.hide.is_empty()
    }

    pub fn set_text(&mut self, id: &str, text: &str) -> Result<()> {
        if matches!(parse_id(id)?, Target::Headline(_)) {
            bail!("headlines are chosen per build; edit them in the profile");
        }
        let t = text.trim();
        if t.is_empty() || t.chars().count() > 2000 || t.contains('\0') {
            bail!("text must be 1-2000 characters");
        }
        let t = if matches!(parse_id(id)?, Target::SkillGroup(_)) {
            t.split(',').map(str::trim).filter(|x| !x.is_empty()).collect::<Vec<_>>().join(", ")
        } else {
            t.to_string()
        };
        self.replace.insert(id.to_string(), t);
        Ok(())
    }

    pub fn clear_text(&mut self, id: &str) {
        self.replace.remove(id);
        self.was.remove(id);
    }

    pub fn hide(&mut self, id: &str, hidden: bool) -> Result<()> {
        if !matches!(parse_id(id)?, Target::Exp(..)) {
            bail!("only experience bullets can be hidden on a resume");
        }
        self.hide.retain(|x| x != id);
        if hidden {
            self.hide.push(id.to_string());
        }
        Ok(())
    }

    /// Apply to an in-memory profile; returns the ids that changed. Unknown and stale ids are ignored.
    pub fn apply(&self, p: &mut Profile) -> HashSet<String> {
        self.apply_report(p).0
    }

    /// Apply, returning (changed ids, stale ids skipped because the profile changed underneath them).
    pub fn apply_report(&self, p: &mut Profile) -> (HashSet<String>, Vec<String>) {
        let mut touched = HashSet::new();
        let mut stale: Vec<String> = Vec::new();
        // Only text replacements depend on wording; hides follow the bullet (ids are re-indexed).
        for (id, was) in self.was.iter().filter(|(id, _)| self.replace.contains_key(*id)) {
            match crate::profile_edit::text_of(p, id) {
                Ok(now) if now.trim() == was.trim() => {}
                _ => stale.push(id.clone()),
            }
        }
        for (id, text) in &self.replace {
            if stale.contains(id) {
                continue;
            }
            let ok = match parse_id(id) {
                Ok(Target::Summary(i)) => p.summaries.get_mut(i).map(|s| s.text = text.clone()).is_some(),
                Ok(Target::SkillGroup(g)) => p
                    .skills
                    .get_mut(g)
                    .map(|s| s.items = text.split(',').map(|x| x.trim().to_string()).filter(|x| !x.is_empty()).collect())
                    .is_some(),
                Ok(Target::Exp(r, b)) => p.experience.get_mut(r).and_then(|x| x.bullets.get_mut(b)).map(|x| x.text = text.clone()).is_some(),
                Ok(Target::Proj(pi, b)) => p.projects.get_mut(pi).and_then(|x| x.bullets.get_mut(b)).map(|x| *x = text.clone()).is_some(),
                _ => false,
            };
            if ok {
                touched.insert(id.clone());
            }
        }
        for id in &self.hide {
            if let Ok(Target::Exp(r, b)) = parse_id(id) {
                if let Some(bl) = p.experience.get_mut(r).and_then(|x| x.bullets.get_mut(b)) {
                    bl.hidden = true;
                    bl.pin = false;
                    touched.insert(id.clone());
                }
            }
        }
        (touched, stale)
    }
}
