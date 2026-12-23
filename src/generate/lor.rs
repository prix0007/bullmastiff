//! Letters of recommendation. The candidate drafts; the recommender reviews, edits and signs.
//! Letters only state evidence the candidate selected (real profile bullets) and their own notes,
//! and every PDF is watermarked DRAFT until the recommender's approval is recorded.

use crate::latex::escape;
use crate::outreach::valid_email;
use crate::profile::Profile;
use crate::store::{changes, SharedStore, Store};
use crate::tracker::now_ms;
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Recommender {
    pub id: String,
    pub name: String,
    pub title: String,
    pub org: String,
    pub email: String,
    pub relationship: String,
    pub known_since: String,
    #[serde(default)]
    pub notes: String,
    /// Profile bullet ids this person witnessed.
    #[serde(default)]
    pub evidence: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize)]
pub struct NewRecommender {
    pub name: String,
    pub title: String,
    pub org: String,
    pub email: String,
    pub relationship: String,
    pub known_since: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub evidence: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LetterStatus {
    Draft,
    SentForReview,
    Approved,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Letter {
    pub id: String,
    pub recommender_id: String,
    pub app_id: Option<String>,
    pub addressee: String,
    pub body: String,
    pub status: LetterStatus,
    pub created_ms: u64,
    pub updated_ms: u64,
    #[serde(default)]
    pub sent_for_review_ms: Option<u64>,
    #[serde(default)]
    pub approved_ms: Option<u64>,
    #[serde(default)]
    pub polished: bool,
    /// Last rendered PDF (inside output/letters/).
    #[serde(default)]
    pub pdf: Option<PathBuf>,
}

/// An accepted improvement: the letter after it, and its status before (for the toast).
#[derive(Clone, Debug)]
pub struct Applied {
    pub letter: Letter,
    pub previous_status: LetterStatus,
}

/// Why an improvement could not be written.
#[derive(Debug)]
pub enum ImproveWriteError {
    NotFound,
    /// The letter changed since the version the caller saw.
    Stale,
    /// The new body is not a valid letter body.
    Invalid(String),
    Store(anyhow::Error),
}

impl std::fmt::Display for ImproveWriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ImproveWriteError::NotFound => f.write_str("no such letter"),
            ImproveWriteError::Stale => f.write_str("the letter changed since this suggestion was made"),
            ImproveWriteError::Invalid(m) => f.write_str(m),
            ImproveWriteError::Store(e) => write!(f, "{e:#}"),
        }
    }
}

impl std::error::Error for ImproveWriteError {}

#[derive(Clone, Default)]
struct Book {
    recommenders: Vec<Recommender>,
    letters: Vec<Letter>,
}

/// Recommenders and letters, kept in memory and written through to the store (`recommenders`,
/// `letters`): every change writes only the records it touched, in one transaction.
pub struct Lor {
    store: SharedStore,
    data: Book,
    seq: u64,
}

fn one_line(s: &str, what: &str, max: usize, required: bool) -> Result<String> {
    let s = s.trim();
    if required && s.is_empty() {
        bail!("{what} is required");
    }
    if s.chars().count() > max || s.chars().any(char::is_control) {
        bail!("{what} must be one line of at most {max} characters");
    }
    Ok(s.to_string())
}

impl Lor {
    /// Load every recommender and letter from the store.
    pub fn load(store: SharedStore) -> Result<Self> {
        let data = store.with(|s| Ok(Book { recommenders: s.letters().recommenders()?, letters: s.letters().letters()? }))?;
        Ok(Lor { store, data, seq: 0 })
    }

    fn new_id(&mut self, prefix: &str) -> String {
        self.seq += 1;
        format!("{prefix}-{}-{}", now_ms(), self.seq)
    }

    fn validate(r: NewRecommender, profile: &Profile) -> Result<NewRecommender> {
        let email = r.email.trim().to_ascii_lowercase();
        if !valid_email(&email) {
            bail!("not a valid email address");
        }
        if r.evidence.len() > 50 {
            bail!("pick at most 50 evidence bullets");
        }
        let known: std::collections::HashSet<String> = profile.bullet_catalog().into_iter().map(|b| b.id).collect();
        let mut evidence: Vec<String> = vec![];
        for id in r.evidence {
            if !known.contains(&id) {
                bail!("unknown evidence bullet {id:?}");
            }
            if !evidence.contains(&id) {
                evidence.push(id);
            }
        }
        let r = NewRecommender { evidence, ..r };
        if r.notes.chars().count() > 3000 || r.notes.contains('\0') {
            bail!("notes are too long");
        }
        Ok(NewRecommender {
            name: one_line(&r.name, "name", 120, true)?,
            title: one_line(&r.title, "title", 120, true)?,
            org: one_line(&r.org, "organization", 120, true)?,
            email,
            relationship: one_line(&r.relationship, "relationship", 200, true)?,
            known_since: one_line(&r.known_since, "known since", 60, true)?,
            notes: r.notes.trim().to_string(),
            evidence: r.evidence,
        })
    }

    pub fn add_recommender(&mut self, r: NewRecommender, profile: &Profile) -> Result<Recommender> {
        let r = Self::validate(r, profile)?;
        let rec = Recommender {
            id: self.new_id("rec"),
            name: r.name,
            title: r.title,
            org: r.org,
            email: r.email,
            relationship: r.relationship,
            known_since: r.known_since,
            notes: r.notes,
            evidence: r.evidence,
        };
        let out = rec.clone();
        self.mutate(|d| d.recommenders.push(rec))?;
        Ok(out)
    }

    pub fn update_recommender(&mut self, id: &str, r: NewRecommender, profile: &Profile) -> Result<Recommender> {
        let r = Self::validate(r, profile)?;
        if self.recommender(id).is_none() {
            bail!("no recommender {id:?}");
        }
        let header_changed = self
            .recommender(id)
            .is_some_and(|x| x.name != r.name || x.title != r.title || x.org != r.org || x.email != r.email);
        self.mutate(|d| {
            // The letterhead is part of what was approved: changing it revokes approval.
            if header_changed {
                for l in d.letters.iter_mut().filter(|l| l.recommender_id == id) {
                    if l.status == LetterStatus::Approved {
                        l.status = LetterStatus::Draft;
                        l.approved_ms = None;
                    }
                    l.pdf = None;
                }
            }
            if let Some(x) = d.recommenders.iter_mut().find(|x| x.id == id) {
                x.name = r.name;
                x.title = r.title;
                x.org = r.org;
                x.email = r.email;
                x.relationship = r.relationship;
                x.known_since = r.known_since;
                x.notes = r.notes;
                x.evidence = r.evidence;
            }
        })?;
        Ok(self.recommender(id).cloned().unwrap())
    }

    /// What a send for review of `l` to `r` sends: the text, its version, the recommender and
    /// whether it was sent before (assistant-full-coverage, review round 1).
    pub fn send_digest(l: &Letter, r: &Recommender) -> String {
        crate::outreach::digest(&[&l.body, &l.addressee, &l.updated_ms.to_string(), &r.name, &r.email, &format!("{:?}", l.sent_for_review_ms)])
    }

    /// Take back a recommender the assistant added (its Undo, assistant-full-coverage C2): only
    /// while they are exactly as added and have no letters.
    pub fn take_back_recommender(&mut self, id: &str, name: &str, email: &str) -> Result<()> {
        if !self.recommender(id).is_some_and(|r| r.name == name && r.email == email) {
            bail!("that recommender changed since");
        }
        if self.data.letters.iter().any(|l| l.recommender_id == id) {
            bail!("that recommender has letters now");
        }
        self.mutate(|d| d.recommenders.retain(|x| x.id != id))
    }

    pub fn remove_recommender(&mut self, id: &str) -> Result<()> {
        if self.recommender(id).is_none() {
            bail!("no recommender {id:?}");
        }
        self.mutate(|d| {
            d.recommenders.retain(|x| x.id != id);
            d.letters.retain(|l| l.recommender_id != id);
        })
    }

    pub fn recommender(&self, id: &str) -> Option<&Recommender> {
        self.data.recommenders.iter().find(|r| r.id == id)
    }
    pub fn recommenders(&self) -> &[Recommender] {
        &self.data.recommenders
    }
    pub fn letter(&self, id: &str) -> Option<&Letter> {
        self.data.letters.iter().find(|l| l.id == id)
    }
    pub fn letters(&self) -> &[Letter] {
        &self.data.letters
    }

    fn check_text(addressee: &str, body: &str) -> Result<(String, String)> {
        let a = one_line(addressee, "addressee", 200, true)?;
        if body.trim().is_empty() || body.chars().count() > 20_000 || body.contains('\0') {
            bail!("letter body must be 1-20000 characters");
        }
        Ok((a, body.to_string()))
    }

    pub fn create_letter(&mut self, rec_id: &str, app_id: Option<&str>, addressee: &str, body: &str) -> Result<Letter> {
        if self.recommender(rec_id).is_none() {
            bail!("no recommender {rec_id:?}");
        }
        let (addressee, body) = Self::check_text(addressee, body)?;
        let now = now_ms();
        let letter = Letter {
            id: self.new_id("lor"),
            recommender_id: rec_id.into(),
            app_id: app_id.map(str::to_string),
            addressee,
            body,
            status: LetterStatus::Draft,
            created_ms: now,
            updated_ms: now,
            sent_for_review_ms: None,
            approved_ms: None,
            polished: false,
            pdf: None,
        };
        let out = letter.clone();
        self.mutate(|d| d.letters.push(letter))?;
        Ok(out)
    }

    /// Edit text. Any change to an approved letter revokes the approval: the recommender approved
    /// specific words, not whatever the letter says now.
    pub fn update_letter(&mut self, id: &str, addressee: &str, body: &str) -> Result<Letter> {
        self.update_letter_with(id, addressee, body, false)
    }

    pub fn update_letter_with(&mut self, id: &str, addressee: &str, body: &str, polished: bool) -> Result<Letter> {
        let (addressee, body) = Self::check_text(addressee, body)?;
        let cur = self.letter(id).ok_or_else(|| anyhow!("no letter {id:?}"))?;
        let changed = cur.addressee != addressee || cur.body != body;
        self.mutate(|d| {
            if let Some(l) = d.letters.iter_mut().find(|l| l.id == id) {
                if changed {
                    l.addressee = addressee;
                    l.body = body;
                    l.updated_ms = now_ms().max(l.updated_ms + 1);
                    l.polished = polished;
                    l.pdf = None; // the old PDF no longer matches the text
                    if l.status == LetterStatus::Approved {
                        l.status = LetterStatus::Draft;
                        l.approved_ms = None;
                    }
                }
            }
        })?;
        Ok(self.letter(id).cloned().unwrap())
    }

    /// Accept an Ask Claude improvement (ask-claude-improve D7): only when the letter is still at
    /// `base_version`. The letter becomes a Draft from any status (an approval is cleared; a
    /// sent-for-review time is kept as history), its PDF is dropped and it is marked polished.
    pub fn apply_improvement(&mut self, id: &str, base_version: u64, new_body: &str) -> Result<Applied, ImproveWriteError> {
        let cur = self.letter(id).ok_or(ImproveWriteError::NotFound)?;
        if cur.updated_ms != base_version {
            return Err(ImproveWriteError::Stale);
        }
        let previous_status = cur.status;
        let (_, body) = Self::check_text(&cur.addressee.clone(), new_body).map_err(|e| ImproveWriteError::Invalid(e.to_string()))?;
        self.rewrite_as_draft(id, body)?;
        Ok(Applied { letter: self.letter(id).cloned().ok_or(ImproveWriteError::NotFound)?, previous_status })
    }

    /// Undo an accepted improvement: restore `previous_body` when the letter is still at
    /// `expected_version` (the version the accept produced). The letter stays a Draft: an
    /// approval is never restored.
    pub fn undo_improvement(&mut self, id: &str, expected_version: u64, previous_body: &str) -> Result<Letter, ImproveWriteError> {
        let cur = self.letter(id).ok_or(ImproveWriteError::NotFound)?;
        if cur.updated_ms != expected_version {
            return Err(ImproveWriteError::Stale);
        }
        let (_, body) = Self::check_text(&cur.addressee.clone(), previous_body).map_err(|e| ImproveWriteError::Invalid(e.to_string()))?;
        self.rewrite_as_draft(id, body)?;
        self.letter(id).cloned().ok_or(ImproveWriteError::NotFound)
    }

    fn rewrite_as_draft(&mut self, id: &str, body: String) -> Result<(), ImproveWriteError> {
        self.mutate(|d| {
            if let Some(l) = d.letters.iter_mut().find(|l| l.id == id) {
                l.body = body;
                l.updated_ms = now_ms().max(l.updated_ms + 1);
                l.pdf = None;
                l.polished = true;
                l.status = LetterStatus::Draft;
                l.approved_ms = None;
            }
        })
        .map_err(ImproveWriteError::Store)
    }

    pub fn mark_sent_for_review(&mut self, id: &str, at: u64) -> Result<()> {
        self.letter(id).ok_or_else(|| anyhow!("no letter {id:?}"))?;
        self.mutate(|d| {
            if let Some(l) = d.letters.iter_mut().find(|l| l.id == id) {
                if l.status == LetterStatus::Draft {
                    l.status = LetterStatus::SentForReview;
                }
                l.sent_for_review_ms = Some(at);
            }
        })
    }

    pub fn approve(&mut self, id: &str, at: u64) -> Result<()> {
        self.letter(id).ok_or_else(|| anyhow!("no letter {id:?}"))?;
        self.mutate(|d| {
            if let Some(l) = d.letters.iter_mut().find(|l| l.id == id) {
                l.status = LetterStatus::Approved;
                l.approved_ms = Some(at);
            }
        })
    }

    pub fn set_pdf(&mut self, id: &str, pdf: &Path) -> Result<()> {
        let p = pdf.to_path_buf();
        self.mutate(|d| {
            if let Some(l) = d.letters.iter_mut().find(|l| l.id == id) {
                l.pdf = Some(p);
            }
        })
    }

    pub fn delete_letter(&mut self, id: &str) -> Result<()> {
        self.letter(id).ok_or_else(|| anyhow!("no letter {id:?}"))?;
        self.mutate(|d| d.letters.retain(|l| l.id != id))
    }

    /// Apply `f` in memory, then write what it changed; on failure memory is restored, so it
    /// never disagrees with the database.
    fn mutate(&mut self, f: impl FnOnce(&mut Book)) -> Result<()> {
        let before = self.data.clone();
        f(&mut self.data);
        let after = &self.data;
        let written = self.store.with(|s| s.transaction(|s| write_changes(s, &before, after)));
        if written.is_err() {
            self.data = before;
        }
        written
    }
}

fn write_changes(s: &Store, before: &Book, after: &Book) -> Result<()> {
    let l = s.letters();
    let recs = changes(&before.recommenders, &after.recommenders, |r| &r.id)?;
    let letters = changes(&before.letters, &after.letters, |l| &l.id)?;
    for id in letters.removed {
        l.delete_letter(id)?;
    }
    // Removing a recommender removes their letters too (foreign key cascade), as in memory.
    for id in recs.removed {
        l.delete_recommender(id)?;
    }
    for r in recs.added {
        l.insert_recommender(r)?;
    }
    for r in recs.changed {
        l.update_recommender(r)?;
    }
    for x in letters.added {
        l.insert_letter(x)?;
    }
    for x in letters.changed {
        l.update_letter(x)?;
    }
    Ok(())
}

pub struct LetterContext {
    pub candidate_name: String,
    pub recommender: Recommender,
    /// Plain-text bullets the recommender witnessed (verbatim from the profile).
    pub evidence: Vec<String>,
    pub role: Option<String>,
    pub company: Option<String>,
    pub addressee: String,
}

/// First-person draft in the recommender's voice, built only from the context's facts.
pub fn compose_letter(c: &LetterContext) -> Result<String> {
    let r = &c.recommender;
    if c.evidence.is_empty() && r.notes.trim().is_empty() {
        bail!("pick at least one piece of evidence (work this recommender saw) or add notes; a letter needs something true to say");
    }
    let first = c.candidate_name.split_whitespace().next().unwrap_or(&c.candidate_name).to_string();
    let target = match (&c.role, &c.company) {
        (Some(role), Some(co)) => format!(" for the {role} role at {co}"),
        (Some(role), None) => format!(" for the {role} role"),
        (None, Some(co)) => format!(" for a role at {co}"),
        (None, None) => String::new(),
    };
    let mut s = format!("{},\n\n", c.addressee.trim().trim_end_matches(','));
    s += &format!(
        "I am writing to recommend {}{target}. I am {} at {}, and I have known {first} since {} as {}.\n\n",
        c.candidate_name, r.title, r.org, r.known_since, r.relationship
    );
    if !c.evidence.is_empty() {
        s += &format!("I saw {first}'s work first-hand, including:\n\n");
        for e in &c.evidence {
            s += &format!("- {e}\n");
        }
        s += "\n";
    }
    if !r.notes.trim().is_empty() {
        s += &format!("{}\n\n", r.notes.trim());
    }
    s += &format!(
        "I recommend {first} highly{}. Please feel free to contact me at {} if you would like more detail.\n\nSincerely,\n{}\n{}, {}",
        if c.role.is_some() { " for this role" } else { "" },
        r.email,
        r.name,
        r.title,
        r.org
    );
    Ok(s)
}

/// LaTeX for a letter. Unapproved letters carry a DRAFT watermark in the footer.
pub fn render_tex(letter: &Letter, r: &Recommender, candidate_name: &str, date: &str, approved: bool) -> String {
    let mut body = String::new();
    for para in letter.body.split("\n\n").map(str::trim).filter(|p| !p.is_empty()) {
        let lines: Vec<&str> = para.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        if lines.iter().all(|l| l.starts_with("- ")) {
            body += "\\begin{itemize}[leftmargin=1.4em, itemsep=2pt]\n";
            for l in lines {
                body += &format!("  \\item {}\n", escape(l.trim_start_matches("- ")));
            }
            body += "\\end{itemize}\n\n";
        } else {
            body += &lines.iter().map(|l| escape(l)).collect::<Vec<_>>().join(" \\\\\n");
            body += "\n\n";
        }
    }
    let footer = if approved {
        String::new()
    } else {
        format!(
            "\\fancyfoot[C]{{\\footnotesize\\color{{gray}} DRAFT prepared by {} for {}'s review. Not signed.}}\n",
            escape(candidate_name),
            escape(&r.name)
        )
    };
    format!(
        r#"\documentclass[11pt]{{article}}
\usepackage{{iftex}}
\ifXeTeX\usepackage{{fontspec}}\else\usepackage[T1]{{fontenc}}\usepackage{{lmodern}}\fi
\usepackage[margin=1in]{{geometry}}
\usepackage{{enumitem}}
\usepackage{{xcolor}}
\usepackage{{fancyhdr}}
\usepackage[hidelinks]{{hyperref}}
\hyphenpenalty=10000
\exhyphenpenalty=10000
\newcommand{{\resumepages}}[1]{{}}
\makeatletter
\AtEndDocument{{\immediate\write\@mainaux{{\string\resumepages{{\thepage}}}}}}
\makeatother
\setlength{{\parindent}}{{0pt}}
\setlength{{\parskip}}{{0.8em}}
\pagestyle{{fancy}}
\fancyhf{{}}
\renewcommand{{\headrulewidth}}{{0pt}}
{footer}
\begin{{document}}
{{\large\textbf{{{name}}}}}\\
{title}, {org}\\
{email}

\vspace{{0.5em}}
{date}

\vspace{{0.5em}}
{body}
\end{{document}}
"#,
        name = escape(&r.name),
        title = escape(&r.title),
        org = escape(&r.org),
        email = escape(&r.email),
        date = escape(date),
    )
}
