use anyhow::{Context, Result};
use serde::Deserialize;
use std::path::Path;

#[derive(Debug, Deserialize)]
pub struct Profile {
    pub basics: Basics,
    #[serde(default)]
    pub layout: Layout,
    pub headlines: Vec<String>,
    /// May be empty (finish-small-leftovers): the resume then has no Summary section.
    #[serde(default)]
    pub summaries: Vec<Summary>,
    #[serde(default)]
    pub skills: Vec<SkillGroup>,
    /// May be empty (a fresh profile): the resume then leaves the section out.
    #[serde(default)]
    pub experience: Vec<Role>,
    #[serde(default)]
    pub projects: Vec<Project>,
    #[serde(default)]
    pub education: Vec<Education>,
    #[serde(default)]
    pub certifications: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Basics {
    pub name: String,
    pub first_name: String,
    pub phone: String,
    pub email: String,
    /// Stored only; not printed on the resume yet (add-onboarding-sources D8).
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub links: Vec<Link>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Link {
    pub label: String,
    pub url: String,
}

#[derive(Debug, Deserialize)]
pub struct Layout {
    #[serde(default = "one")]
    pub max_pages: u32,
    #[serde(default = "three")]
    pub max_projects: usize,
}

impl Default for Layout {
    fn default() -> Self {
        Layout { max_pages: 1, max_projects: 3 }
    }
}

fn one() -> u32 {
    1
}
fn three() -> usize {
    3
}

#[derive(Debug, Deserialize)]
pub struct Summary {
    pub text: String,
}

#[derive(Debug, Deserialize)]
pub struct SkillGroup {
    pub category: String,
    pub items: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct Role {
    pub title: String,
    pub company: String,
    pub location: String,
    pub dates: String,
    #[serde(default = "four")]
    pub max_bullets: usize,
    #[serde(default)]
    pub tech: Vec<String>,
    /// May be empty: a role added in Settings → Profile without a first bullet.
    #[serde(default)]
    pub bullets: Vec<Bullet>,
}

fn four() -> usize {
    4
}

#[derive(Debug, Deserialize)]
pub struct Bullet {
    pub text: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pin: bool,
    /// Base score added to keyword relevance: keeps headline achievements in when a JD is short.
    #[serde(default)]
    pub boost: f64,
    /// Set by a per-resume override: never selected for that job.
    #[serde(default)]
    pub hidden: bool,
}

#[derive(Debug, Deserialize)]
pub struct Project {
    pub name: String,
    pub stack: String,
    pub dates: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub bullets: Vec<String>,
    /// The project's link (`https://...`), stored only: set by the resume import; not printed on
    /// the resume yet.
    #[serde(default)]
    pub link: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Education {
    pub school: String,
    pub location: String,
    pub degree: String,
    pub dates: String,
    #[serde(default)]
    pub bullets: Vec<String>,
}

impl Profile {
    pub fn load(path: &Path) -> Result<Self> {
        let raw = std::fs::read_to_string(path)
            .with_context(|| format!("reading profile {}", path.display()))?;
        Self::parse(&raw).with_context(|| format!("parsing profile {}", path.display()))
    }

    /// Parse and sanity-check profile TOML.
    pub fn parse(raw: &str) -> Result<Self> {
        let p: Profile = toml::from_str(raw)?;
        // The header always prints a headline line, so a profile needs one; a summary is optional.
        anyhow::ensure!(!p.headlines.is_empty(), "profile needs at least one headline");
        Ok(p)
    }

    /// Every skill string, used to extend the lexicon so all profile skills are recognised.
    pub fn all_skill_items(&self) -> Vec<String> {
        let mut v: Vec<String> = self.skills.iter().flat_map(|g| g.items.clone()).collect();
        for r in &self.experience {
            v.extend(r.tech.iter().cloned());
        }
        v
    }

    /// All text the profile could ever print. A JD keyword absent from here is a true gap.
    pub fn full_plain_text(&self) -> String {
        let mut out = String::new();
        let mut push = |s: &str| {
            out.push_str(&crate::latex::plain(s));
            out.push('\n');
        };
        for h in &self.headlines {
            push(h);
        }
        for s in &self.summaries {
            push(&s.text);
        }
        for g in &self.skills {
            push(&format!("{}: {}", g.category, g.items.join(", ")));
        }
        for r in &self.experience {
            push(&r.title);
            push(&r.tech.join(", "));
            for b in &r.bullets {
                push(&b.text);
            }
        }
        for p in &self.projects {
            push(&p.name);
            push(&p.stack);
            for b in &p.bullets {
                push(b);
            }
        }
        for e in &self.education {
            push(&e.degree);
            for b in &e.bullets {
                push(b);
            }
        }
        if let Some(c) = &self.certifications {
            push(c);
        }
        out
    }
}

/// A profile bullet with a stable id, for evidence pickers and editors.
#[derive(Clone, Debug, serde::Serialize)]
pub struct CatalogBullet {
    /// `exp/<role>/b/<n>` or `proj/<project>/b/<n>`.
    pub id: String,
    /// "Senior Data Analyst · Northwind Analytics" or "Tidepool (project)".
    pub section: String,
    /// Plain text (markup stripped).
    pub text: String,
}

impl Profile {
    pub fn bullet_catalog(&self) -> Vec<CatalogBullet> {
        let mut out = vec![];
        for (i, r) in self.experience.iter().enumerate() {
            for (j, b) in r.bullets.iter().enumerate() {
                out.push(CatalogBullet {
                    id: format!("exp/{i}/b/{j}"),
                    section: format!("{} · {}", r.title, r.company),
                    text: crate::latex::plain(&b.text),
                });
            }
        }
        for (i, p) in self.projects.iter().enumerate() {
            for (j, b) in p.bullets.iter().enumerate() {
                out.push(CatalogBullet { id: format!("proj/{i}/b/{j}"), section: format!("{} (project)", p.name), text: crate::latex::plain(b) });
            }
        }
        out
    }

    pub fn bullet_text(&self, id: &str) -> Option<String> {
        self.bullet_catalog().into_iter().find(|b| b.id == id).map(|b| b.text)
    }
}
