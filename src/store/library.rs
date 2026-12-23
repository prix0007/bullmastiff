//! The documents library: one read-only query over everything the app writes for the user
//! (generated documents, recommendation letters and outreach emails). See design D3-D7, D11.
//!
//! A pure store module: no HTTP, no HUD concerns (links and labels for the HUD are built in
//! `api::library_api`), and no writes. Reached through [`super::Store::library`].
//!
//! The SQL is one `UNION ALL` of three branches (one per source table), each normalised to the
//! same columns and filtered on its own; the page is sorted and cut in SQL, and the total comes
//! from `COUNT(*) OVER ()` on the same pass (a separate `COUNT(*)` only when the page is empty).
//! The list reads only the first [`SNIPPET_CHARS`] characters of each body; `get` reads it whole.

use crate::generate::document::AnswerItem;
use anyhow::{bail, Result};
use rusqlite::types::Value as SqlValue;
use rusqlite::{Connection, Row};

/// The longest title (characters, the ellipsis included).
const TITLE_CHARS: usize = 160;
/// The excerpt's length (characters, before the ellipsis).
const EXCERPT_CHARS: usize = 140;
/// How much of each body the list reads to build the excerpt.
const SNIPPET_CHARS: usize = 600;
/// The page size bounds (`limit`).
pub const MAX_LIMIT: u32 = 200;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LibraryKind {
    CoverLetter,
    Answers,
    InterviewPrep,
    RecommendationLetter,
    OutreachEmail,
}

impl LibraryKind {
    pub const ALL: [LibraryKind; 5] = [LibraryKind::CoverLetter, LibraryKind::Answers, LibraryKind::InterviewPrep, LibraryKind::RecommendationLetter, LibraryKind::OutreachEmail];

    /// "cover_letter", "answers", "interview_prep", "recommendation_letter", "outreach_email".
    pub fn as_str(self) -> &'static str {
        match self {
            LibraryKind::CoverLetter => "cover_letter",
            LibraryKind::Answers => "answers",
            LibraryKind::InterviewPrep => "interview_prep",
            LibraryKind::RecommendationLetter => "recommendation_letter",
            LibraryKind::OutreachEmail => "outreach_email",
        }
    }

    /// "Cover letter", "Application answers", "Interview prep", "Recommendation letter", "Email".
    /// A follow-up email's label ("Follow-up email") depends on its variant, so the API builds it.
    pub fn label(self) -> &'static str {
        match self {
            LibraryKind::CoverLetter => "Cover letter",
            LibraryKind::Answers => "Application answers",
            LibraryKind::InterviewPrep => "Interview prep",
            LibraryKind::RecommendationLetter => "Recommendation letter",
            LibraryKind::OutreachEmail => "Email",
        }
    }

    /// The exact name ([`Self::as_str`]); anything else is `None`.
    #[allow(clippy::should_implement_trait)]
    pub fn from_str(s: &str) -> Option<LibraryKind> {
        LibraryKind::ALL.into_iter().find(|k| k.as_str() == s)
    }

    fn source(self) -> Source {
        match self {
            LibraryKind::CoverLetter | LibraryKind::Answers | LibraryKind::InterviewPrep => Source::Generated,
            LibraryKind::RecommendationLetter => Source::Letters,
            LibraryKind::OutreachEmail => Source::Emails,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LibraryStatus {
    Draft,
    InReview,
    Approved,
    Sent,
    Failed,
}

impl LibraryStatus {
    pub const ALL: [LibraryStatus; 5] = [LibraryStatus::Draft, LibraryStatus::InReview, LibraryStatus::Approved, LibraryStatus::Sent, LibraryStatus::Failed];

    /// "draft", "in_review", "approved", "sent", "failed".
    pub fn as_str(self) -> &'static str {
        match self {
            LibraryStatus::Draft => "draft",
            LibraryStatus::InReview => "in_review",
            LibraryStatus::Approved => "approved",
            LibraryStatus::Sent => "sent",
            LibraryStatus::Failed => "failed",
        }
    }

    /// "Draft", "In review", "Approved", "Sent", "Not sent".
    pub fn label(self) -> &'static str {
        match self {
            LibraryStatus::Draft => "Draft",
            LibraryStatus::InReview => "In review",
            LibraryStatus::Approved => "Approved",
            LibraryStatus::Sent => "Sent",
            LibraryStatus::Failed => "Not sent",
        }
    }

    /// The exact name ([`Self::as_str`]); anything else is `None`.
    #[allow(clippy::should_implement_trait)]
    pub fn from_str(s: &str) -> Option<LibraryStatus> {
        LibraryStatus::ALL.into_iter().find(|k| k.as_str() == s)
    }
}

/// A stored status in one source table, mapped to the library's vocabulary, and whether the
/// item still needs approval (design D5, `contract/status-map.json`). `source` is
/// `generated_documents`, `letters` or `emails`. The SQL branches below apply the same table.
pub fn map_status(source: &str, stored: &str) -> Option<(LibraryStatus, bool)> {
    use LibraryStatus::*;
    Some(match (source, stored) {
        ("generated_documents", "draft") => (Draft, true),
        ("generated_documents", "approved") => (Approved, false),
        ("letters", "draft") => (Draft, true),
        ("letters", "sent_for_review") => (InReview, true),
        ("letters", "approved") => (Approved, false),
        ("emails", "draft") => (Draft, false),
        ("emails", "sent") => (Sent, false),
        ("emails", "failed") => (Failed, false),
        _ => return None,
    })
}

/// Whether an item of `kind` in `status` still needs approval: it has an approval flow (every
/// kind but emails) and is not approved yet.
fn needs_approval(kind: LibraryKind, status: LibraryStatus) -> bool {
    kind != LibraryKind::OutreachEmail && matches!(status, LibraryStatus::Draft | LibraryStatus::InReview)
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LibrarySort {
    /// Newest first (the default).
    #[default]
    UpdatedDesc,
    UpdatedAsc,
    /// Title A to Z, ignoring case.
    Title,
    /// Job A to Z ignoring case, items without a job last, newest first within a job.
    Job,
}

impl LibrarySort {
    pub const ALL: [LibrarySort; 4] = [LibrarySort::UpdatedDesc, LibrarySort::UpdatedAsc, LibrarySort::Title, LibrarySort::Job];

    /// "updated_desc", "updated_asc", "title", "job".
    pub fn as_str(self) -> &'static str {
        match self {
            LibrarySort::UpdatedDesc => "updated_desc",
            LibrarySort::UpdatedAsc => "updated_asc",
            LibrarySort::Title => "title",
            LibrarySort::Job => "job",
        }
    }

    #[allow(clippy::should_implement_trait)]
    pub fn from_str(s: &str) -> Option<LibrarySort> {
        LibrarySort::ALL.into_iter().find(|k| k.as_str() == s)
    }

    /// The ORDER BY clause. Ties break by kind, then id, so pages are stable.
    fn order_by(self) -> &'static str {
        match self {
            LibrarySort::UpdatedDesc => "updated_ms DESC, kind, id",
            LibrarySort::UpdatedAsc => "updated_ms ASC, kind, id",
            LibrarySort::Title => "title COLLATE NOCASE, kind, id",
            LibrarySort::Job => "job IS NULL, job COLLATE NOCASE, updated_ms DESC, kind, id",
        }
    }
}

/// What to list. Empty `kinds` or `statuses` mean all; `job` is an exact match ignoring case;
/// `q` is a case-insensitive substring of the title, job, company, counterpart, subject or body
/// (trimmed; blank is ignored; LIKE wildcards match literally).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LibraryQuery {
    pub kinds: Vec<LibraryKind>,
    pub statuses: Vec<LibraryStatus>,
    pub mission_id: Option<String>,
    pub job: Option<String>,
    pub q: Option<String>,
    pub sort: LibrarySort,
    /// 1..=200.
    pub limit: u32,
    pub offset: u32,
}

impl Default for LibraryQuery {
    fn default() -> Self {
        LibraryQuery { kinds: vec![], statuses: vec![], mission_id: None, job: None, q: None, sort: LibrarySort::UpdatedDesc, limit: 50, offset: 0 }
    }
}

/// One listed item (design D3). Strings are derived (D4) and cleaned to one line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LibraryItem {
    /// The source row's id.
    pub id: String,
    pub kind: LibraryKind,
    /// `initial` or `follow_up` for emails; `None` otherwise.
    pub variant: Option<String>,
    pub title: String,
    /// The application id, when the item was made for one (it may since have been deleted).
    pub mission_id: Option<String>,
    pub job: Option<String>,
    pub company: Option<String>,
    /// The recommender (letters) or the contact (emails).
    pub counterpart: Option<String>,
    pub status: LibraryStatus,
    pub needs_approval: bool,
    /// Epoch ms; for emails `COALESCE(sent_ms, created_ms)`.
    pub updated_ms: u64,
    pub has_pdf: bool,
    /// The first 140 characters of the plain text on one line, with "…" when cut.
    pub excerpt: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LibraryPage {
    pub items: Vec<LibraryItem>,
    /// Every match, not only this page.
    pub total: u64,
}

/// One item with its full text.
#[derive(Clone, Debug, PartialEq)]
pub struct LibraryDoc {
    pub item: LibraryItem,
    /// The stored body, cleaned by [`plain_text`]: what Copy writes.
    pub text: String,
    /// The email subject; `None` for other kinds.
    pub subject: Option<String>,
    /// Answers only: the questions, answered or not.
    pub items: Vec<AnswerItem>,
    /// The source's version for its approval flow (`updated_ms`); `None` for emails.
    pub version: Option<u64>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Source {
    Generated,
    Letters,
    Emails,
}

impl Source {
    const ALL: [Source; 3] = [Source::Generated, Source::Letters, Source::Emails];

    /// The branch, normalised to the columns every branch shares. `full_body` is the whole
    /// body (searched, and read by `get`); `items_json` is the answers' questions.
    fn branch(self) -> String {
        let src = match self {
            Source::Generated => {
                "SELECT g.kind AS kind, g.id AS id, NULL AS variant,
                        CASE g.kind WHEN 'cover_letter' THEN 'Cover letter' WHEN 'answers' THEN 'Application answers' ELSE 'Interview prep' END
                          || COALESCE(' · ' || NULLIF({job_g}, ''), '') AS title,
                        g.app_id AS mission_id,
                        NULLIF({job_g}, '') AS job,
                        COALESCE(NULLIF(trim(json_extract(g.inputs, '$.company')), ''),
                                 a.company) AS company,
                        NULL AS counterpart,
                        CASE g.status WHEN 'approved' THEN 'approved' ELSE 'draft' END AS status,
                        g.updated_ms AS updated_ms,
                        g.kind = 'cover_letter' AS has_pdf,
                        NULL AS subject,
                        g.body AS full_body,
                        g.items AS items_json
                 FROM generated_documents g LEFT JOIN library_apps a ON a.id = g.app_id"
            }
            Source::Letters => {
                "SELECT 'recommendation_letter' AS kind, l.id AS id, NULL AS variant,
                        'Recommendation from ' || COALESCE(trim(r.name), '') || COALESCE(' · ' || a.job, '') AS title,
                        l.app_id AS mission_id,
                        a.job AS job,
                        a.company AS company,
                        NULLIF(trim(r.name), '') AS counterpart,
                        CASE l.status WHEN 'sent_for_review' THEN 'in_review' WHEN 'approved' THEN 'approved' ELSE 'draft' END AS status,
                        l.updated_ms AS updated_ms,
                        NULLIF(l.pdf, '') IS NOT NULL AS has_pdf,
                        NULL AS subject,
                        l.body AS full_body,
                        NULL AS items_json
                 FROM letters l LEFT JOIN recommenders r ON r.id = l.recommender_id LEFT JOIN library_apps a ON a.id = l.app_id"
            }
            Source::Emails => {
                "SELECT 'outreach_email' AS kind, e.id AS id, e.kind AS variant,
                        CASE WHEN {subject} = '' THEN '(no subject)' ELSE {subject} END AS title,
                        NULLIF(e.app_id, '') AS mission_id,
                        a.job AS job,
                        a.company AS company,
                        NULLIF(trim(c.name), '') AS counterpart,
                        CASE e.status WHEN 'sent' THEN 'sent' WHEN 'failed' THEN 'failed' ELSE 'draft' END AS status,
                        COALESCE(e.sent_ms, e.created_ms) AS updated_ms,
                        0 AS has_pdf,
                        e.subject AS subject,
                        e.body AS full_body,
                        NULL AS items_json
                 FROM emails e LEFT JOIN contacts c ON c.id = e.contact_id LEFT JOIN library_apps a ON a.id = e.app_id"
            }
        };
        src.replace("{job_g}", &one_line_sql("g.job")).replace("{subject}", &one_line_sql("e.subject"))
    }
}

/// Each application's job and company, computed once per query (not once per item: a report
/// is several KB of JSON). Every statement that uses a branch starts with this.
fn apps_cte() -> String {
    format!(
        "WITH library_apps AS MATERIALIZED (SELECT id, NULLIF({}, '') AS job, NULLIF(trim(json_extract(report_json, '$.source.company')), '') AS company FROM applications) ",
        one_line_sql("job")
    )
}

/// SQL for `expr` on one line: line breaks and tabs become spaces, runs of up to 16 spaces
/// collapse to one, and the ends are trimmed. Filters and sorts on the job then see the job as
/// [`one_line`] shows it (control and zero-width characters aside, which stored jobs don't have).
fn one_line_sql(expr: &str) -> String {
    let mut e = format!("replace(replace(replace({expr}, char(13), ' '), char(10), ' '), char(9), ' ')");
    for _ in 0..4 {
        e = format!("replace({e}, '  ', ' ')");
    }
    format!("trim({e})")
}

/// The columns every outer SELECT reads, in [`read_row`]'s order; `{body}` is the body
/// expression and `{items}` the answers' questions (only `get` reads them).
const OUTER_COLUMNS: &str = "kind, id, variant, title, mission_id, job, company, counterpart, status, updated_ms, has_pdf, subject, {body} AS body, length(full_body) AS body_len, {items} AS items_json";

/// Escape LIKE's wildcards (`\` is the escape character) and wrap in `%…%`.
fn like_pattern(q: &str) -> String {
    let mut out = String::with_capacity(q.len() + 2);
    out.push('%');
    for c in q.chars() {
        if matches!(c, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

/// A row as read by [`read_row`], before it becomes an item.
struct RawRow {
    item: LibraryItem,
    subject: Option<String>,
    body: String,
    items_json: Option<String>,
}

fn read_row(r: &Row, truncated_list: bool) -> rusqlite::Result<RawRow> {
    let kind_name: String = r.get(0)?;
    let status_name: String = r.get(8)?;
    let bad = |what: &str, v: &str| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, format!("unknown {what} {v:?}").into());
    let kind = LibraryKind::from_str(&kind_name).ok_or_else(|| bad("kind", &kind_name))?;
    let status = LibraryStatus::from_str(&status_name).ok_or_else(|| bad("status", &status_name))?;
    let body: String = r.get(12)?;
    let body_len: i64 = r.get(13)?;
    let cut = truncated_list && body_len > SNIPPET_CHARS as i64;
    let opt_line = |s: Option<String>| s.map(|s| one_line(&s, usize::MAX)).filter(|s| !s.is_empty());
    let item = LibraryItem {
        id: r.get(1)?,
        kind,
        variant: r.get(2)?,
        title: Some(one_line(&r.get::<_, String>(3)?, TITLE_CHARS)).filter(|t| !t.is_empty()).unwrap_or_else(|| "(no subject)".into()),
        mission_id: r.get::<_, Option<String>>(4)?.filter(|s| !s.is_empty()),
        job: opt_line(r.get(5)?),
        company: opt_line(r.get(6)?),
        counterpart: opt_line(r.get(7)?),
        status,
        needs_approval: needs_approval(kind, status),
        updated_ms: r.get(9)?,
        has_pdf: r.get(10)?,
        excerpt: excerpt(&body, cut),
    };
    Ok(RawRow { item, subject: r.get(11)?, body, items_json: r.get(14)? })
}

pub struct Library<'a> {
    conn: &'a Connection,
}

impl<'a> Library<'a> {
    pub(crate) fn new(conn: &'a Connection) -> Self {
        Library { conn }
    }

    /// One page of matching items, sorted, and the number of every match.
    pub fn query(&self, q: &LibraryQuery) -> Result<LibraryPage> {
        if !(1..=MAX_LIMIT).contains(&q.limit) {
            bail!("limit must be between 1 and {MAX_LIMIT}");
        }
        let q = &LibraryQuery { kinds: dedup(&q.kinds), statuses: dedup(&q.statuses), ..q.clone() };
        let mut params: Vec<(String, SqlValue)> = vec![];
        let mut conds: Vec<String> = vec![];
        if !q.statuses.is_empty() {
            let names: Vec<String> = q.statuses.iter().enumerate().map(|(i, s)| bind(&mut params, &format!(":s{i}"), s.as_str())).collect();
            conds.push(format!("status IN ({})", names.join(", ")));
        }
        if let Some(m) = &q.mission_id {
            conds.push(format!("mission_id = {}", bind(&mut params, ":mission", m)));
        }
        if let Some(job) = q.job.as_deref().map(str::trim).filter(|j| !j.is_empty()) {
            conds.push(format!("job = {} COLLATE NOCASE", bind(&mut params, ":job", job)));
        }
        if let Some(text) = q.q.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
            let p = bind(&mut params, ":q", &like_pattern(text));
            let cols = ["title", "job", "company", "counterpart", "subject", "full_body"];
            conds.push(format!("({})", cols.iter().map(|c| format!("{c} LIKE {p} ESCAPE '\\'")).collect::<Vec<_>>().join(" OR ")));
        }
        let mut branches = vec![];
        for src in Source::ALL {
            let wanted: Vec<LibraryKind> = q.kinds.iter().copied().filter(|k| k.source() == src).collect();
            if !q.kinds.is_empty() && wanted.is_empty() {
                continue;
            }
            let mut c = conds.clone();
            if src == Source::Generated && !q.kinds.is_empty() {
                let names: Vec<String> = wanted.iter().enumerate().map(|(i, k)| bind(&mut params, &format!(":k{i}"), k.as_str())).collect();
                c.push(format!("kind IN ({})", names.join(", ")));
            }
            let filter = if c.is_empty() { String::new() } else { format!(" WHERE {}", c.join(" AND ")) };
            let cols = OUTER_COLUMNS.replace("{body}", &format!("substr(full_body, 1, {SNIPPET_CHARS})")).replace("{items}", "NULL");
            branches.push(format!("SELECT {cols} FROM ({}){filter}", src.branch()));
        }
        let union = branches.join(" UNION ALL ");
        if branches.is_empty() {
            return Ok(LibraryPage { items: vec![], total: 0 });
        }
        params.push((":limit".into(), SqlValue::Integer(q.limit.into())));
        params.push((":offset".into(), SqlValue::Integer(q.offset.into())));
        let cte = apps_cte();
        let sql = format!("{cte}SELECT *, COUNT(*) OVER () AS total FROM ({union}) ORDER BY {} LIMIT :limit OFFSET :offset", q.sort.order_by());
        super::snapshot(self.conn, || {
            let mut stmt = self.conn.prepare(&sql)?;
            let named: Vec<(&str, &dyn rusqlite::ToSql)> = params.iter().map(|(n, v)| (n.as_str(), v as &dyn rusqlite::ToSql)).collect();
            let mut total = 0u64;
            let rows = stmt.query_map(named.as_slice(), |r| {
                total = r.get(15)?;
                Ok(read_row(r, true)?.item)
            })?;
            let items: Vec<LibraryItem> = rows.collect::<rusqlite::Result<_>>()?;
            if items.is_empty() && q.offset > 0 {
                // Past the end: the window gave no row to read the total from.
                let named: Vec<(&str, &dyn rusqlite::ToSql)> =
                    params.iter().filter(|(n, _)| n != ":limit" && n != ":offset").map(|(n, v)| (n.as_str(), v as &dyn rusqlite::ToSql)).collect();
                total = self.conn.query_row(&format!("{cte}SELECT COUNT(*) FROM ({union})"), named.as_slice(), |r| r.get(0))?;
            }
            Ok(LibraryPage { items, total })
        })
    }

    /// One item with its full text, or `None` when there is no row of that kind with that id.
    pub fn get(&self, kind: LibraryKind, id: &str) -> Result<Option<LibraryDoc>> {
        let src = kind.source();
        let cols = OUTER_COLUMNS.replace("{body}", "full_body").replace("{items}", "items_json");
        let sql = format!("{}SELECT {cols} FROM ({}) WHERE id = :id AND kind = :kind", apps_cte(), src.branch());
        let mut stmt = self.conn.prepare(&sql)?;
        let mut rows = stmt.query_map(rusqlite::named_params! { ":id": id, ":kind": kind.as_str() }, |r| read_row(r, false))?;
        let Some(row) = rows.next().transpose()? else { return Ok(None) };
        let items: Vec<AnswerItem> = match (kind, row.items_json.as_deref()) {
            // An unreadable list (an older or damaged row) must not hide the text.
            (LibraryKind::Answers, Some(raw)) => serde_json::from_str(raw).unwrap_or_default(),
            _ => vec![],
        };
        let version = (src != Source::Emails).then_some(row.item.updated_ms);
        let subject = if src == Source::Emails { row.subject.map(|s| one_line(&s, usize::MAX)) } else { None };
        Ok(Some(LibraryDoc { text: plain_text(&row.body), subject, items, version, item: row.item }))
    }

    /// The newest approved document of `kind` for a mission (for add-auto-apply).
    ///
    /// Never a draft: a generated document edited after its approval is a draft again (V6), so
    /// it is skipped, and emails (which have no approval) always give `None`.
    pub fn approved_for_mission(&self, mission_id: &str, kind: LibraryKind) -> Result<Option<LibraryDoc>> {
        let q = LibraryQuery {
            kinds: vec![kind],
            statuses: vec![LibraryStatus::Approved],
            mission_id: Some(mission_id.to_string()),
            sort: LibrarySort::UpdatedDesc,
            limit: 1,
            ..LibraryQuery::default()
        };
        super::snapshot(self.conn, || {
            let Some(top) = self.query(&q)?.items.into_iter().next() else { return Ok(None) };
            // Read again in the same snapshot: still approved, and the same kind.
            Ok(self.get(kind, &top.id)?.filter(|d| d.item.status == LibraryStatus::Approved))
        })
    }
}

/// `v` without repeats, in first-seen order.
fn dedup<T: PartialEq + Copy>(v: &[T]) -> Vec<T> {
    let mut out: Vec<T> = Vec::with_capacity(v.len());
    for x in v {
        if !out.contains(x) {
            out.push(*x);
        }
    }
    out
}

/// Bind `value` under `name` and return the name.
fn bind(params: &mut Vec<(String, SqlValue)>, name: &str, value: &str) -> String {
    params.push((name.to_string(), SqlValue::Text(value.to_string())));
    name.to_string()
}

/// Zero-width characters the plain text drops (U+200B-U+200D, U+FEFF).
fn zero_width(c: char) -> bool {
    matches!(c, '\u{200B}'..='\u{200D}' | '\u{FEFF}')
}

/// The clean plain text Copy writes (design D6, `contract/plain-text-cases.json`):
/// 1. CRLF and CR become LF;
/// 2. NUL, zero-width characters and every other C0 control except LF and TAB are removed;
/// 3. trailing spaces and tabs are trimmed from each line;
/// 4. runs of 3 or more newlines collapse to 2;
/// 5. the whole text is trimmed.
pub fn plain_text(raw: &str) -> String {
    let unified = raw.replace("\r\n", "\n").replace('\r', "\n");
    let kept: String = unified.chars().filter(|&c| !zero_width(c) && !(c.is_ascii_control() && c != '\n' && c != '\t' && c != '\u{7F}')).collect();
    let mut out = String::with_capacity(kept.len());
    let mut newlines = 0;
    for (i, line) in kept.split('\n').enumerate() {
        if i > 0 {
            newlines += 1;
        }
        let line = line.trim_end_matches([' ', '\t']);
        if line.is_empty() {
            continue;
        }
        if !out.is_empty() {
            out.push_str(if newlines >= 2 { "\n\n" } else { "\n" });
        }
        newlines = 0;
        out.push_str(line);
    }
    // Leading blank lines were skipped above; trim leading spaces and tabs of the first line too.
    out.trim().to_string()
}

/// One clean line: control and zero-width characters dropped (line breaks and tabs become
/// spaces), whitespace collapsed, trimmed, and cut to `max` characters with "…".
fn one_line(s: &str, max: usize) -> String {
    let spaced: String = s.chars().filter(|&c| !zero_width(c)).map(|c| if c.is_whitespace() { ' ' } else { c }).filter(|c| !c.is_control()).collect();
    let line = spaced.split_whitespace().collect::<Vec<_>>().join(" ");
    cut(&line, max)
}

/// `s` cut to at most `max` characters, the last being "…" when it was cut.
fn cut(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let kept: String = s.chars().take(max.saturating_sub(1)).collect();
    format!("{}…", kept.trim_end())
}

/// The first [`EXCERPT_CHARS`] characters of the plain text on one line, with "…" when cut
/// (or when the body was longer than the part the list read).
fn excerpt(body: &str, truncated: bool) -> String {
    let line = plain_text(body).split_whitespace().collect::<Vec<_>>().join(" ");
    if line.is_empty() {
        return line;
    }
    if line.chars().count() > EXCERPT_CHARS {
        let kept: String = line.chars().take(EXCERPT_CHARS).collect();
        format!("{}…", kept.trim_end())
    } else if truncated {
        format!("{line}…")
    } else {
        line
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn like_pattern_escapes_every_wildcard() {
        assert_eq!(like_pattern("a%b_c\\d"), "%a\\%b\\_c\\\\d%");
    }

    #[test]
    fn cut_keeps_short_text_and_ends_long_text_with_an_ellipsis() {
        assert_eq!(cut("short", 10), "short");
        let long = cut(&"x".repeat(200), 160);
        assert_eq!(long.chars().count(), 160);
        assert!(long.ends_with('…'));
    }

    #[test]
    fn plain_text_keeps_del_out_and_inner_tabs_in() {
        assert_eq!(plain_text("a\u{7F}b"), "a\u{7F}b", "DEL is not a C0 control");
        assert_eq!(plain_text("\tindented\n"), "indented");
        assert_eq!(plain_text("a\n \nb"), "a\n\nb", "a line of spaces is blank");
    }
}
