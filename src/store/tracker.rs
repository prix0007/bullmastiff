//! Application tracker: one record per tailored job, kept in memory and written through to the
//! store (`applications` and `application_events`) one record per change, in a transaction.

use crate::engine::Report;
use crate::learning::feedback::FeedbackKind;
use crate::mail::company::By;
use crate::store::SharedStore;
use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::str::FromStr;
use std::time::{SystemTime, UNIX_EPOCH};

/// Per-application event history limit (the "built" event is always kept).
pub const MAX_EVENTS: usize = 100;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Generated,
    Applied,
    Interview,
    Offer,
    Rejected,
    Archived,
}

impl Status {
    pub const ALL: [Status; 6] =
        [Status::Generated, Status::Applied, Status::Interview, Status::Offer, Status::Rejected, Status::Archived];

    pub fn as_str(self) -> &'static str {
        match self {
            Status::Generated => "generated",
            Status::Applied => "applied",
            Status::Interview => "interview",
            Status::Offer => "offer",
            Status::Rejected => "rejected",
            Status::Archived => "archived",
        }
    }
}

impl FromStr for Status {
    type Err = anyhow::Error;
    fn from_str(s: &str) -> Result<Self> {
        Status::ALL.into_iter().find(|x| x.as_str() == s).ok_or_else(|| anyhow!("unknown status {s:?}"))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Event {
    pub at_ms: u64,
    pub kind: String,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Application {
    pub id: String,
    pub job: String,
    pub slug: String,
    pub status: Status,
    #[serde(default)]
    pub notes: String,
    pub created_ms: u64,
    pub updated_ms: u64,
    pub builds: u32,
    #[serde(default)]
    pub downloads: u32,
    #[serde(default)]
    pub last_download_ms: Option<u64>,
    pub jd_file: PathBuf,
    pub pdf: PathBuf,
    pub tex: PathBuf,
    pub report: Report,
    #[serde(default)]
    pub events: Vec<Event>,
    /// The hiring company (gmail-match-company): None when unknown, or cleared by the user. The
    /// three company fields are left out of the JSON while unset (the legacy shape).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub company: Option<String>,
    /// Where `company` came from (`mail::company::By`): None until derived.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub company_by: Option<String>,
    /// Whether the Claude fallback was asked for this mission (at most once).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub company_ai: bool,
    /// The mission's clean role title (jd-title-headline): the job's own role words, None when
    /// unknown or cleared by the user. The three role fields are left out of the JSON while unset.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// Where `role` came from: `source`, `text`, `claude`, `user` or `none`; None until derived.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_by: Option<String>,
    /// Whether Claude was asked for this mission's role (at most once).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub role_ai: bool,
}

impl Application {
    /// The mission's stable key (mission-rename D1): the slug of its first build's job name. The
    /// build's file stem, its build directory and the per-resume overrides use it; `job` is only
    /// the display name and may be renamed. Falls back to the id for a record with no slug.
    pub fn key(&self) -> &str {
        if self.slug.trim().is_empty() {
            &self.id
        } else {
            &self.slug
        }
    }
}

/// Longest mission name (characters), as the build's job name.
pub const MAX_JOB_CHARS: usize = 120;

/// What a mission name must be (mission-rename D3).
pub const JOB_NAME_RULE: &str = "a mission name is 1 to 120 characters on one line, with a letter or digit";

/// A mission name, trimmed: 1-120 characters, an ASCII letter or digit, no control characters.
pub fn check_job_name(name: &str) -> Result<String, String> {
    let t = name.trim();
    let n = t.chars().count();
    if n == 0 || n > MAX_JOB_CHARS || t.chars().any(char::is_control) || !t.chars().any(|c| c.is_ascii_alphanumeric()) {
        return Err(JOB_NAME_RULE.into());
    }
    Ok(t.to_string())
}

/// What a finished build hands to the tracker.
#[derive(Clone, Debug)]
pub struct BuildRecord {
    pub job: String,
    pub slug: String,
    pub jd_file: PathBuf,
    pub pdf: PathBuf,
    pub tex: PathBuf,
    pub report: Report,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Stats {
    pub total: usize,
    pub by_status: BTreeMap<String, usize>,
    pub avg_match: f64,
    pub downloads: u32,
    /// (skill, number of JDs that asked for it and the profile lacks), most frequent first.
    pub top_gaps: Vec<(String, usize)>,
}

pub struct Tracker {
    store: SharedStore,
    apps: Vec<Application>,
}

/// Ids are lowercase slugs: safe in URLs and never usable as paths.
pub fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 120
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !id.starts_with('-')
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

impl Tracker {
    /// Load every application from the store.
    pub fn load(store: SharedStore) -> Result<Self> {
        let apps = store.with(|s| s.applications().list())?;
        let mut t = Tracker { store, apps };
        t.sort();
        Ok(t)
    }

    /// Reload from the store, so applications another process recorded on the same data
    /// directory (e.g. `resume mcp`) are seen, and never overwritten with an older copy.
    pub fn refresh(&mut self) -> Result<()> {
        self.apps = self.store.with(|s| s.applications().list())?;
        self.sort();
        Ok(())
    }

    pub fn list(&self) -> &[Application] {
        &self.apps
    }

    pub fn get(&self, id: &str) -> Option<&Application> {
        self.apps.iter().find(|a| a.id == id)
    }

    fn get_mut(&mut self, id: &str) -> Result<&mut Application> {
        self.apps.iter_mut().find(|a| a.id == id).ok_or_else(|| anyhow!("no application {id:?}"))
    }

    /// Insert a new application, or update the one with the same slug. Returns its id.
    pub fn record_build(&mut self, b: BuildRecord) -> Result<String> {
        let id = b.slug.to_ascii_lowercase();
        if !valid_id(&id) {
            bail!("job name produces an invalid id {id:?}");
        }
        let now = now_ms();
        let snapshot = self.apps.clone();
        match self.apps.iter_mut().find(|a| a.id == id) {
            Some(a) => {
                a.job = b.job;
                a.jd_file = b.jd_file;
                a.pdf = b.pdf;
                a.tex = b.tex;
                a.builds += 1;
                a.updated_ms = now;
                let detail = format!("{:.1}% -> {:.1}%", a.report.match_pct, b.report.match_pct);
                push_event(a, Event { at_ms: now, kind: "rebuilt".into(), detail });
                a.report = b.report;
                // A weak or missing company is derived again from the new build (never the user's).
                if a.company_by.as_deref().is_none_or(|b| matches!(b, "guess" | "none")) {
                    a.company_by = None;
                    derive_company(a);
                }
                // The role is derived again from the new build unless the user or Claude set it.
                if !matches!(a.role_by.as_deref(), Some("user" | "claude")) {
                    a.role_by = None;
                    derive_role(a);
                }
            }
            None => {
                let detail = format!("{:.1}% match", b.report.match_pct);
                self.apps.push(Application {
                    id: id.clone(),
                    job: b.job,
                    slug: b.slug,
                    status: Status::Generated,
                    notes: String::new(),
                    created_ms: now,
                    updated_ms: now,
                    builds: 1,
                    downloads: 0,
                    last_download_ms: None,
                    jd_file: b.jd_file,
                    pdf: b.pdf,
                    tex: b.tex,
                    report: b.report,
                    events: vec![Event { at_ms: now, kind: "built".into(), detail }],
                    company: None,
                    company_by: None,
                    company_ai: false,
                    role: None,
                    role_by: None,
                    role_ai: false,
                });
                if let Some(a) = self.apps.last_mut() {
                    derive_company(a);
                    derive_role(a);
                }
            }
        }
        self.commit(snapshot, &id)?;
        // A brief describes a resume, not a job: there is no taste to learn from it.
        if !self.get(&id).is_some_and(|a| a.report.from_brief) {
            self.feedback(&id, FeedbackKind::Build);
        }
        Ok(id)
    }

    pub fn set_status(&mut self, id: &str, status: Status) -> Result<()> {
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        let changed = a.status != status;
        if changed {
            let now = now_ms();
            let detail = format!("{} -> {}", a.status.as_str(), status.as_str());
            push_event(a, Event { at_ms: now, kind: "status".into(), detail });
            a.status = status;
            a.updated_ms = now;
        }
        self.commit(snapshot, id)?;
        if let Some(kind) = crate::learning::feedback::kind_for_status(status).filter(|_| changed) {
            self.feedback(id, kind);
        }
        Ok(())
    }

    /// A status change made from an application email (track-applications-from-gmail D9): the
    /// same `status` event as [`Tracker::set_status`] plus a `gmail` event with `note` at the same
    /// moment (so it never counts as the user's own change), in one write.
    pub fn set_status_from_gmail(&mut self, id: &str, status: Status, note: &str) -> Result<()> {
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        let changed = a.status != status;
        // Strictly after every earlier event, so "the user's last change" stays well defined.
        let now = now_ms().max(a.events.iter().map(|e| e.at_ms + 1).max().unwrap_or(0));
        if changed {
            let detail = format!("{} -> {}", a.status.as_str(), status.as_str());
            push_event(a, Event { at_ms: now, kind: "status".into(), detail });
            a.status = status;
        }
        a.updated_ms = now;
        push_event(a, Event { at_ms: now, kind: "gmail".into(), detail: note.chars().take(300).collect() });
        self.commit(snapshot, id)?;
        if let Some(kind) = crate::learning::feedback::kind_for_status(status).filter(|_| changed) {
            self.feedback(id, kind);
        }
        Ok(())
    }

    /// An auto-apply submission was confirmed (add-auto-apply D20): the status becomes `applied`
    /// through the same status change as [`Tracker::set_status`] (its `status` event and learning
    /// feedback), unless the mission is already further on (`interview`, `offer`, `rejected`).
    /// Either way an `apply` event "<ats> <listing_url> <attempt_id>" is added, in one write.
    pub fn record_applied(&mut self, id: &str, ats: &str, listing_url: &str, attempt_id: &str, at_ms: u64) -> Result<()> {
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        let keep = matches!(a.status, Status::Applied | Status::Interview | Status::Offer | Status::Rejected);
        let now = now_ms();
        if !keep {
            let detail = format!("{} -> {}", a.status.as_str(), Status::Applied.as_str());
            push_event(a, Event { at_ms: now, kind: "status".into(), detail });
            a.status = Status::Applied;
        }
        a.updated_ms = now;
        push_event(a, Event { at_ms: at_ms.max(a.created_ms), kind: "apply".into(), detail: format!("{ats} {listing_url} {attempt_id}") });
        self.commit(snapshot, id)?;
        if !keep {
            if let Some(kind) = crate::learning::feedback::kind_for_status(Status::Applied) {
                self.feedback(id, kind);
            }
        }
        Ok(())
    }

    /// Record the feedback event a build or a status change implies, linked to the listing the
    /// resume was built from when that listing is a stored job. Best effort: the tracker change
    /// is what matters, so a failed event is reported on stderr and never undoes it.
    fn feedback(&self, id: &str, kind: FeedbackKind) {
        let Some(a) = self.get(id) else { return };
        let listing = a.report.source.as_ref().map(|s| crate::jobsearch::listing_id(&s.url));
        let recorded = self.store.with(|s| {
            let job = match listing {
                Some(j) if s.jobs().get(&j)?.is_some() => Some(j),
                _ => None,
            };
            crate::learning::feedback::record(s, job.as_deref(), Some(id), kind, now_ms())
        });
        if let Err(e) = recorded {
            eprintln!("feedback {kind:?} for {id} not recorded: {e:#}");
        }
    }

    pub fn set_notes(&mut self, id: &str, notes: &str) -> Result<()> {
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        a.notes = notes.to_string();
        a.updated_ms = now_ms();
        self.commit(snapshot, id)
    }

    /// Whether another mission than `id` is already called `name` (case-insensitive).
    pub fn name_taken(&self, id: &str, name: &str) -> bool {
        let want = name.trim().to_lowercase();
        self.apps.iter().any(|a| a.id != id && a.job.trim().to_lowercase() == want)
    }

    /// Rename a mission (mission-rename): its display name only, with a `renamed` event. The id,
    /// slug, files, overrides and history stay. Returns false when the name is already that.
    pub fn rename(&mut self, id: &str, name: &str) -> Result<bool> {
        let name = check_job_name(name).map_err(|e| anyhow!(e))?;
        if self.get(id).is_none() {
            bail!("no application {id:?}");
        }
        if self.name_taken(id, &name) {
            bail!("another mission is already called {name:?}");
        }
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        if a.job == name {
            return Ok(false);
        }
        let now = now_ms().max(a.created_ms);
        let detail = format!("{} -> {}", a.job, name);
        push_event(a, Event { at_ms: now, kind: "renamed".into(), detail });
        a.job = name;
        a.updated_ms = now;
        self.commit(snapshot, id)?;
        Ok(true)
    }

    /// Derive the company of every mission that never had one derived (gmail-match-company):
    /// idempotent, one write per mission changed. Returns how many were derived.
    pub fn derive_companies(&mut self) -> Result<usize> {
        let ids: Vec<String> = self.apps.iter().filter(|a| a.company_by.is_none()).map(|a| a.id.clone()).collect();
        for id in &ids {
            let snapshot = self.apps.clone();
            let a = self.get_mut(id)?;
            derive_company(a);
            self.commit(snapshot, id)?;
        }
        Ok(ids.len())
    }

    /// The user's own company for a mission (None clears it); never derived over afterwards.
    pub fn set_company(&mut self, id: &str, company: Option<String>) -> Result<()> {
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        a.company = company;
        a.company_by = Some(By::User.as_str().into());
        a.updated_ms = now_ms().max(a.updated_ms);
        self.commit(snapshot, id)
    }

    /// Record the Claude fallback for a mission: its accepted company, if any. Only a guess or an
    /// unknown company is replaced (the user may have set one meanwhile); either way it is asked once.
    pub fn set_company_from_claude(&mut self, id: &str, company: Option<String>) -> Result<()> {
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        a.company_ai = true;
        let weak = a.company_by.as_deref().and_then(By::parse).is_none_or(By::needs_claude);
        if let Some(c) = company.filter(|_| weak) {
            a.company = Some(c);
            a.company_by = Some(By::Claude.as_str().into());
        }
        self.commit(snapshot, id)
    }

    /// Derive the role of every mission that never had one derived (jd-title-headline D1, the
    /// one-time backfill): idempotent, never over `user`. Returns how many were derived.
    ///
    /// Owner: the `derive` stream (contract.md).
    pub fn derive_roles(&mut self) -> Result<usize> {
        let ids: Vec<String> = self.apps.iter().filter(|a| a.role_by.is_none()).map(|a| a.id.clone()).collect();
        for id in &ids {
            let snapshot = self.apps.clone();
            let a = self.get_mut(id)?;
            derive_role(a);
            self.commit(snapshot, id)?;
        }
        Ok(ids.len())
    }

    /// The user's own role for a mission (None clears it); `role_by` becomes `user`, so it is never
    /// derived over afterwards. Nothing else changes.
    ///
    /// Owner: the `derive` stream (contract.md).
    pub fn set_role(&mut self, id: &str, role: Option<String>) -> Result<()> {
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        a.role = role;
        a.role_by = Some("user".into());
        a.updated_ms = now_ms().max(a.updated_ms);
        self.commit(snapshot, id)
    }

    /// Record Claude's role read for a mission (jd-title-headline D4): its accepted role, if any
    /// (`role_by` = `claude`), only while the role is still `none` or unset; `role_ai` becomes true
    /// either way, so a mission is never asked twice.
    ///
    /// Owner: the `claude` stream (contract.md).
    pub fn set_role_from_claude(&mut self, id: &str, role: Option<String>) -> Result<()> {
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        a.role_ai = true;
        let unknown = a.role.is_none() && a.role_by.as_deref().is_none_or(|b| b == "none");
        if let Some(r) = role.filter(|_| unknown) {
            a.role = Some(r);
            a.role_by = Some("claude".into());
        }
        self.commit(snapshot, id)
    }

    /// Count a download. Returns the new total for that application.
    pub fn record_download(&mut self, id: &str) -> Result<u32> {
        let snapshot = self.apps.clone();
        let a = self.get_mut(id)?;
        let now = now_ms().max(a.created_ms);
        a.downloads += 1;
        a.last_download_ms = Some(now);
        let detail = format!("#{}", a.downloads);
        push_event(a, Event { at_ms: now, kind: "download".into(), detail });
        let n = a.downloads;
        self.commit(snapshot, id)?;
        Ok(n)
    }

    pub fn delete(&mut self, id: &str) -> Result<()> {
        let snapshot = self.apps.clone();
        self.apps.retain(|a| a.id != id);
        if self.apps.len() == snapshot.len() {
            bail!("no application {id:?}");
        }
        self.commit(snapshot, id)
    }

    pub fn stats(&self) -> Stats {
        let mut by_status: BTreeMap<String, usize> = BTreeMap::new();
        let mut gaps: HashMap<String, usize> = HashMap::new();
        for a in &self.apps {
            *by_status.entry(a.status.as_str().into()).or_default() += 1;
            for g in &a.report.gaps {
                *gaps.entry(g.term.clone()).or_default() += 1;
            }
        }
        let mut top_gaps: Vec<(String, usize)> = gaps.into_iter().collect();
        top_gaps.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
        top_gaps.truncate(15);
        let total = self.apps.len();
        Stats {
            total,
            by_status,
            avg_match: if total == 0 { 0.0 } else { self.apps.iter().map(|a| a.report.match_pct).sum::<f64>() / total as f64 },
            downloads: self.apps.iter().map(|a| a.downloads).sum(),
            top_gaps,
        }
    }

    fn sort(&mut self) {
        self.apps.sort_by(|a, b| b.updated_ms.cmp(&a.updated_ms).then(b.created_ms.cmp(&a.created_ms)));
    }

    /// Write application `id` as it now is in memory (or its deletion) to the store, in one
    /// transaction; on failure restore `snapshot` so memory never disagrees with the database.
    fn commit(&mut self, snapshot: Vec<Application>, id: &str) -> Result<()> {
        let current = self.apps.iter().find(|a| a.id == id);
        let written = self.store.with(|s| match current {
            Some(a) => s.applications().upsert(a),
            None => s.applications().delete(id).map(drop),
        });
        if written.is_err() {
            self.apps = snapshot;
        }
        self.sort();
        written
    }
}

/// The start of a mission's JD file ("" when it cannot be read): what the company heuristics read.
pub fn read_jd(path: &std::path::Path) -> String {
    use std::io::Read;
    let mut buf = Vec::new();
    let read = std::fs::File::open(path).and_then(|f| f.take(64 * 1024).read_to_end(&mut buf));
    if read.is_err() {
        return String::new();
    }
    String::from_utf8_lossy(&buf).chars().take(crate::mail::company::JD_SCAN).collect()
}

/// Derive a mission's company from its listing, its name and its JD (gmail-match-company), unless
/// it was derived already or the user set it.
fn derive_company(a: &mut Application) {
    if a.company_by.is_some() {
        return;
    }
    let jd = read_jd(&a.jd_file);
    let g = crate::mail::company::derive(&a.job, a.report.source.as_ref().and_then(|s| s.company.as_deref()), &jd);
    a.company = g.company;
    a.company_by = Some(g.by.as_str().into());
}

/// The longest role a mission keeps (the V23 check).
pub const MAX_ROLE: usize = 80;

/// The user's own role (`PATCH {role}`): one line, trimmed, at most [`MAX_ROLE`] characters;
/// "" clears it (None).
pub fn check_role(s: &str) -> Result<Option<String>, String> {
    if s.chars().any(char::is_control) {
        return Err("a role is one line".into());
    }
    let t = s.trim();
    if t.chars().count() > MAX_ROLE {
        return Err(format!("a role is at most {MAX_ROLE} characters"));
    }
    Ok((!t.is_empty()).then(|| t.to_string()))
}

/// A role from a listing title, then a JD's title line, each cleaned against the company
/// (jd-title-headline D1): the role and where it came from (`source`, `text` or `none`).
pub fn role_of(title: Option<&str>, company: Option<&str>, jd: &str) -> (Option<String>, &'static str) {
    use crate::jobs::clean;
    if let Some(r) = title.and_then(|t| clean::role_title(t, company)) {
        return (Some(r), "source");
    }
    match clean::metadata(jd, None, None).title.and_then(|t| clean::role_title(&t, company)) {
        Some(r) => (Some(r), "text"),
        None => (None, "none"),
    }
}

/// The role a build of a mission hands the engine for its headline (`TailorOpts.role`): the
/// mission's own when the user or Claude set it, else the role of this build's listing and JD.
/// A brief has no role.
pub fn build_role(app: Option<&Application>, job: &str, source: Option<&crate::engine::Source>, jd: &str, from_brief: bool) -> Option<String> {
    if let Some(a) = app.filter(|a| matches!(a.role_by.as_deref(), Some("user" | "claude"))) {
        return a.role.clone();
    }
    if from_brief {
        return None;
    }
    let jd: String = jd.chars().take(crate::mail::company::JD_SCAN).collect();
    let listed = source.and_then(|s| s.company.as_deref());
    let company = app.and_then(|a| a.company.clone()).or_else(|| crate::mail::company::derive(job, listed, &jd).company);
    role_of(source.and_then(|s| s.title.as_deref()), company.as_deref(), &jd).0
}

/// Derive a mission's role from its listing title, then its JD's title line (jd-title-headline
/// D1), unless it was derived already or the user set it. A brief has no role.
fn derive_role(a: &mut Application) {
    if a.role_by.is_some() {
        return;
    }
    let (role, by) = if a.report.from_brief {
        (None, "none")
    } else {
        let jd = read_jd(&a.jd_file);
        role_of(a.report.source.as_ref().and_then(|s| s.title.as_deref()), a.company.as_deref(), &jd)
    };
    a.role = role;
    a.role_by = Some(by.into());
}

/// Append an event, keeping the first ("built") event and the most recent ones.
fn push_event(a: &mut Application, e: Event) {
    a.events.push(e);
    if a.events.len() > MAX_EVENTS {
        let excess = a.events.len() - MAX_EVENTS;
        a.events.drain(1..1 + excess);
    }
}
