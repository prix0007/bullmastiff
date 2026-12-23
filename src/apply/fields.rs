//! Form fields (add-auto-apply D9-D17): what `scan.js` reads, how each field is classified, where
//! its value comes from, and the honesty rules (never invent, never guess a qualification, consent
//! or self-identification answer, and fact-guard every free-text value).

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Control {
    Text,
    Email,
    Tel,
    Url,
    Number,
    Textarea,
    Select,
    Radio,
    Checkbox,
    File,
    Combobox,
    /// `<input type=date>`: an ISO `YYYY-MM-DD` value only (apply-agent A2).
    Date,
    Unknown,
}

impl Control {
    /// Typed into: text-like inputs and textareas.
    pub fn is_text(self) -> bool {
        matches!(self, Control::Text | Control::Email | Control::Tel | Control::Url | Control::Number | Control::Textarea)
    }

    /// Picked from the site's options.
    pub fn is_choice(self) -> bool {
        matches!(self, Control::Select | Control::Radio | Control::Combobox)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SelectOption {
    pub value: String,
    pub label: String,
}

/// One field as `scan.js` reads it (D9).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScannedField {
    pub selector: String,
    pub control: Control,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub id: Option<String>,
    pub label: String,
    pub required: bool,
    #[serde(default)]
    pub autocomplete: Option<String>,
    #[serde(default)]
    pub max_length: Option<u32>,
    #[serde(default)]
    pub accept: Option<String>,
    #[serde(default)]
    pub options: Option<Vec<SelectOption>>,
    #[serde(default)]
    pub value: String,
    #[serde(default = "yes")]
    pub visible: bool,
    /// The field's hint or description text (apply-agent A2), page text: data only.
    #[serde(default)]
    pub help: Option<String>,
    /// The nearest section heading or legend before the field (apply-agent A2).
    #[serde(default)]
    pub section: Option<String>,
    /// The site's validation message shown for the field (apply-agent-context B), page text.
    #[serde(default)]
    pub error: Option<String>,
}

fn yes() -> bool {
    true
}

// ------------------------------------------------------------------ keys and classification (D10)

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FieldKey {
    FullName,
    FirstName,
    LastName,
    Email,
    Phone,
    Location,
    CurrentCompany,
    CurrentTitle,
    Linkedin,
    Github,
    X,
    Portfolio,
    OtherLink,
    Resume,
    CoverLetterFile,
    CoverLetterText,
    WorkAuthorized,
    NeedsSponsorship,
    NoticePeriod,
    SalaryExpectation,
    EeoGender,
    EeoRace,
    EeoHispanicLatino,
    EeoVeteran,
    EeoDisability,
    EeoOther,
    /// Privacy notice, certification and data-retention checkboxes.
    Consent,
    /// Free text (text-like or textarea) not matched above.
    CustomQuestion,
    /// A select, radio or checkbox not matched above (yes/no qualification questions included).
    CustomChoice,
    /// `control == unknown`.
    Unknown,
}

/// The review card's groups, in display order (D18.4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FieldGroup {
    About,
    Links,
    Documents,
    Questions,
    Eligibility,
    SelfId,
    Unrecognised,
}

impl FieldKey {
    pub fn as_str(self) -> &'static str {
        use FieldKey::*;
        match self {
            FullName => "full_name",
            FirstName => "first_name",
            LastName => "last_name",
            Email => "email",
            Phone => "phone",
            Location => "location",
            CurrentCompany => "current_company",
            CurrentTitle => "current_title",
            Linkedin => "linkedin",
            Github => "github",
            X => "x",
            Portfolio => "portfolio",
            OtherLink => "other_link",
            Resume => "resume",
            CoverLetterFile => "cover_letter_file",
            CoverLetterText => "cover_letter_text",
            WorkAuthorized => "work_authorized",
            NeedsSponsorship => "needs_sponsorship",
            NoticePeriod => "notice_period",
            SalaryExpectation => "salary_expectation",
            EeoGender => "eeo_gender",
            EeoRace => "eeo_race",
            EeoHispanicLatino => "eeo_hispanic_latino",
            EeoVeteran => "eeo_veteran",
            EeoDisability => "eeo_disability",
            EeoOther => "eeo_other",
            Consent => "consent",
            CustomQuestion => "custom_question",
            CustomChoice => "custom_choice",
            Unknown => "unknown",
        }
    }

    pub fn group(self) -> FieldGroup {
        use FieldKey::*;
        match self {
            FullName | FirstName | LastName | Email | Phone | Location | CurrentCompany | CurrentTitle => FieldGroup::About,
            Linkedin | Github | X | Portfolio | OtherLink => FieldGroup::Links,
            Resume | CoverLetterFile | CoverLetterText => FieldGroup::Documents,
            CustomQuestion | CustomChoice | Consent => FieldGroup::Questions,
            WorkAuthorized | NeedsSponsorship | NoticePeriod | SalaryExpectation => FieldGroup::Eligibility,
            EeoGender | EeoRace | EeoHispanicLatino | EeoVeteran | EeoDisability | EeoOther => FieldGroup::SelfId,
            Unknown => FieldGroup::Unrecognised,
        }
    }

    pub fn is_eeo(self) -> bool {
        self.group() == FieldGroup::SelfId
    }

    /// The application-default keys (D14).
    pub fn is_default(self) -> bool {
        self.group() == FieldGroup::Eligibility
    }

    /// Free text the fact guard checks (D17).
    pub fn is_guarded(self) -> bool {
        matches!(self, FieldKey::CustomQuestion | FieldKey::CoverLetterText)
    }
}

use regex::Regex;
use std::sync::LazyLock;

/// Where a label pattern may apply.
#[derive(Clone, Copy, PartialEq)]
enum On {
    /// Text-like controls (and a few choices: location).
    Text,
    TextOrChoice,
    Any,
    Checkbox,
}

static LABEL_PATTERNS: LazyLock<Vec<(Regex, On, FieldKey)>> = LazyLock::new(|| {
    use FieldKey::*;
    let rows: &[(&str, On, FieldKey)] = &[
        (r"^(full )?name$", On::Text, FullName),
        (r"first name|given name", On::Text, FirstName),
        (r"last name|surname|family name", On::Text, LastName),
        (r"^e-?mail", On::Text, Email),
        (r"phone|mobile", On::Text, Phone),
        (r"^(current )?(location|city)\b|where are you (based|located)", On::TextOrChoice, Location),
        (r"current (company|employer)", On::Text, CurrentCompany),
        (r"current (title|role|position)", On::Text, CurrentTitle),
        (r"linkedin", On::Text, Linkedin),
        (r"github", On::Text, Github),
        (r"twitter|\bx\b(\.com)? (profile|handle|url)", On::Text, X),
        (r"portfolio|personal (site|website)|^website$", On::Text, Portfolio),
        (r"other (website|link|url)", On::Text, OtherLink),
        (r"cover letter", On::Text, CoverLetterText),
        (r"(legally )?authori[sz]ed to work|right to work|work authori[sz]ation", On::Any, WorkAuthorized),
        (r"sponsor", On::Any, NeedsSponsorship),
        (r"notice period|when can you start|earliest start", On::Any, NoticePeriod),
        (r"salary|compensation expectation|expected (pay|compensation)", On::Any, SalaryExpectation),
        (r"gender|pronoun", On::Any, EeoGender),
        (r"hispanic|latin[oa]", On::Any, EeoHispanicLatino),
        (r"\brace\b|ethnicit", On::Any, EeoRace),
        (r"veteran", On::Any, EeoVeteran),
        (r"disabilit", On::Any, EeoDisability),
        (r"sexual orientation|transgender|lgbt", On::Any, EeoOther),
        (r"agree|consent|certify|acknowledge|privacy", On::Checkbox, Consent),
    ];
    rows.iter().map(|(p, on, k)| (Regex::new(&format!("(?i){p}")).expect("a valid label pattern"), *on, *k)).collect()
});

static COVER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)cover").expect("valid"));
static RESUME_CV: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)resume|r[ée]sum[ée]|\bcv\b").expect("valid"));

/// The key of a scanned field (D10): the adapter's own table, then `autocomplete`, then the
/// control type, then the shared label patterns, then the control's fallback.
pub fn classify(adapter: &dyn super::adapters::AtsAdapter, f: &ScannedField) -> FieldKey {
    use FieldKey::*;
    if f.control == Control::Unknown {
        return Unknown;
    }
    if let Some(k) = adapter.classify(f) {
        return k;
    }
    let by_autocomplete = match f.autocomplete.as_deref().map(str::trim).unwrap_or("") {
        "given-name" => Some(FirstName),
        "family-name" => Some(LastName),
        "name" => Some(FullName),
        "email" => Some(Email),
        "tel" => Some(Phone),
        "address-level2" | "street-address" => Some(Location),
        "organization" => Some(CurrentCompany),
        "organization-title" => Some(CurrentTitle),
        _ => None,
    };
    if let Some(k) = by_autocomplete {
        return k;
    }
    match f.control {
        Control::Email => return Email,
        Control::Tel => return Phone,
        Control::File if COVER.is_match(&f.label) => return CoverLetterFile,
        Control::File if RESUME_CV.is_match(&f.label) => return Resume,
        Control::File => return Unknown,
        _ => {}
    }
    let label = f.label.trim();
    for (re, on, key) in LABEL_PATTERNS.iter() {
        let applies = match on {
            On::Text => f.control.is_text(),
            On::TextOrChoice => f.control.is_text() || f.control.is_choice(),
            On::Any => true,
            On::Checkbox => f.control == Control::Checkbox,
        };
        if applies && re.is_match(label) {
            return *key;
        }
    }
    if f.control.is_text() {
        CustomQuestion
    } else {
        CustomChoice
    }
}

// ------------------------------------------------------------------ sources and statuses (D11)

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FieldSource {
    /// profile.toml basics, links or experience.
    Profile,
    /// The mission's tailored PDF.
    Resume,
    /// An APPROVED cover letter (file or text).
    CoverLetter,
    /// An item of an APPROVED answers document.
    ApprovedAnswer,
    /// An item of a DRAFT answers document: needs review (D13).
    DraftAnswer,
    /// Application defaults (D14, D15).
    Preference,
    /// Typed or chosen in the review card.
    You,
    /// Changed by the user in the auto-apply window (seen on a re-check).
    Browser,
    /// No true source: the user must fill it.
    NeedsYou,
    /// Optional, intentionally left empty.
    Skipped,
    /// Self-identification: "Decline to self-identify" chosen.
    Declined,
    /// Drafted or chosen by Claude (apply-agent A3): always needs the user's review first.
    ClaudeDraft,
}

impl FieldSource {
    pub fn as_str(self) -> &'static str {
        match self {
            FieldSource::Profile => "profile",
            FieldSource::Resume => "resume",
            FieldSource::CoverLetter => "cover_letter",
            FieldSource::ApprovedAnswer => "approved_answer",
            FieldSource::DraftAnswer => "draft_answer",
            FieldSource::Preference => "preference",
            FieldSource::You => "you",
            FieldSource::Browser => "browser",
            FieldSource::NeedsYou => "needs_you",
            FieldSource::Skipped => "skipped",
            FieldSource::Declined => "declined",
            FieldSource::ClaudeDraft => "claude_draft",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FieldStatus {
    Filled,
    NeedsInput,
    NeedsReview,
    Skipped,
    LeftForYou,
    FillFailed,
    SiteError,
}

impl FieldStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            FieldStatus::Filled => "filled",
            FieldStatus::NeedsInput => "needs_input",
            FieldStatus::NeedsReview => "needs_review",
            FieldStatus::Skipped => "skipped",
            FieldStatus::LeftForYou => "left_for_you",
            FieldStatus::FillFailed => "fill_failed",
            FieldStatus::SiteError => "site_error",
        }
    }

    /// D26: `required && status in {needs_input, needs_review, fill_failed, site_error}`, or
    /// `status == needs_review`.
    pub fn blocks(self, required: bool) -> bool {
        self == FieldStatus::NeedsReview || (required && matches!(self, FieldStatus::NeedsInput | FieldStatus::FillFailed | FieldStatus::SiteError))
    }

    /// Counted under "need you" in the summary (D18.4).
    pub fn needs_you(self) -> bool {
        matches!(self, FieldStatus::NeedsInput | FieldStatus::NeedsReview | FieldStatus::LeftForYou | FieldStatus::FillFailed | FieldStatus::SiteError)
    }
}

// ------------------------------------------------------------------ approved documents (D12, D13, D31)
//
// Approved cover letters and answers come only from add-documents-library's
// `Library::approved_for_mission` (D31), which never returns a document edited after its
// approval. Auto-apply adds no approved-document query of its own.

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum CoverState {
    #[default]
    None,
    Draft {
        id: String,
        version: u64,
    },
    Approved {
        id: String,
        version: Option<u64>,
        text: String,
        /// The approved PDF (rendered when missing); None when it couldn't be prepared.
        pdf: Option<PathBuf>,
    },
}

/// The approved answers document, split into (question, answer) blocks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApprovedAnswers {
    pub id: String,
    pub blocks: Vec<(String, String)>,
}

impl ApprovedAnswers {
    pub fn new(id: &str, body: &str) -> Self {
        ApprovedAnswers { id: id.to_string(), blocks: split_answers(body) }
    }

    fn find(&self, label: &str) -> Option<&str> {
        let want = normalise_question(label);
        self.blocks.iter().find(|(q, _)| normalise_question(q) == want).map(|(_, a)| a.as_str())
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DraftItem {
    pub text: String,
    pub answered: bool,
    pub note: Option<String>,
    /// Skills the question asks about that the profile doesn't show.
    pub gaps: Vec<String>,
}

/// The session's DRAFT answers document (D13 step 3).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DraftAnswers {
    pub id: String,
    pub version: u64,
    pub items: Vec<(String, DraftItem)>,
}

impl DraftAnswers {
    fn find(&self, label: &str) -> Option<&DraftItem> {
        let want = normalise_question(label);
        self.items.iter().find(|(q, _)| normalise_question(q) == want).map(|(_, i)| i)
    }
}

/// Everything document-shaped a session fills from.
#[derive(Clone, Debug, Default)]
pub struct Docs {
    pub cover: CoverState,
    pub answers: Option<ApprovedAnswers>,
    pub drafts: Option<DraftAnswers>,
    /// Drafting failed or timed out: unanswered questions say so.
    pub drafts_failed: bool,
}

/// Split an answers body into (question, answer) blocks: blocks start with `Q: `, the question
/// is the first line and the answer the rest, trimmed.
pub fn split_answers(body: &str) -> Vec<(String, String)> {
    let body = body.trim();
    let body = body.strip_prefix("Q: ").unwrap_or(body);
    body.split("\n\nQ: ")
        .filter_map(|block| {
            let (q, a) = block.split_once('\n').unwrap_or((block, ""));
            let q = q.trim();
            (!q.is_empty()).then(|| (q.to_string(), a.trim().to_string()))
        })
        .collect()
}

/// Lowercase, whitespace collapsed, trailing `?`, `*`, `:` and spaces removed.
pub fn normalise_question(s: &str) -> String {
    let lower = s.to_lowercase();
    let collapsed = lower.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.trim_end_matches(['?', '*', ':', ' ']).to_string()
}

/// Load the mission's cover letter state and approved answers. The approved ones come only from
/// `Library::approved_for_mission`; a draft cover letter is looked up with the documents repository's list.
/// `cover_pdf` returns the approved letter's PDF (rendering it when missing).
pub fn load_docs(store: &crate::store::Store, app_id: &str, cover_pdf: &dyn Fn(&str) -> anyhow::Result<PathBuf>) -> anyhow::Result<Docs> {
    use crate::generate::document::{DocKind, DocStatus};
    use crate::store::library::LibraryKind;
    let lib = store.library();
    let cover = match lib.approved_for_mission(app_id, LibraryKind::CoverLetter)? {
        Some(d) => CoverState::Approved { pdf: cover_pdf(&d.item.id).ok(), id: d.item.id, version: d.version, text: d.text },
        None => match store.documents().list(Some(DocKind::CoverLetter), Some(app_id))?.into_iter().find(|d| d.status == DocStatus::Draft) {
            Some(d) => CoverState::Draft { id: d.id, version: d.updated_ms },
            None => CoverState::None,
        },
    };
    let answers = lib.approved_for_mission(app_id, LibraryKind::Answers)?.map(|d| ApprovedAnswers::new(&d.item.id, &d.text));
    Ok(Docs { cover, answers, drafts: None, drafts_failed: false })
}

/// Skills `question` asks about that the profile doesn't show (the answers generator's rule).
pub fn question_gaps(question: &str, profile: &Profile, lex: &Lexicon) -> Vec<String> {
    let have = profile.full_plain_text();
    let mut out: Vec<String> = vec![];
    for t in crate::keywords::JdAnalysis::new(question, lex).terms {
        let term = &lex.terms[t.term];
        if !crate::keywords::term_in(&have, term) && !out.contains(&term.canonical) {
            out.push(term.canonical.clone());
        }
    }
    out
}

/// Most questions drafted in one go (D13).
pub const MAX_DRAFTED: usize = 20;

/// Draft answers for `questions` (at most [`MAX_DRAFTED`]) with the deterministic answers
/// generator (no model call), check them with the document guard and store ONE draft answers
/// document for the mission. A draft for the same questions that is still a draft is reused.
#[allow(clippy::too_many_arguments)]
pub fn create_drafts(
    store: &crate::store::SharedStore,
    profile: &Profile,
    lex: &Lexicon,
    profile_raw: &str,
    app_id: &str,
    job: &str,
    input: &GenInput,
    questions: &[String],
) -> anyhow::Result<DraftAnswers> {
    use crate::generate::document::{self as gd, DocKind, DocStatus, GeneratedDocument, PolishOutcome};
    let questions: Vec<String> = questions.iter().take(MAX_DRAFTED).cloned().collect();
    let mut input = input.clone();
    input.questions = questions.clone();
    let input = gd::validate(DocKind::Answers, &input).map_err(|e| anyhow::anyhow!("{}", e.message))?;
    let to_items = |d: &GeneratedDocument| -> Vec<(String, DraftItem)> {
        let blocks = split_answers(&d.body);
        d.items
            .iter()
            .enumerate()
            .map(|(i, it)| {
                let text = blocks.get(i).map(|(_, a)| a.clone()).unwrap_or_default();
                let answered = it.answered && text.trim() != crate::generate::answers::NOT_IN_PROFILE;
                let gaps = if answered { vec![] } else { question_gaps(&it.question, profile, lex) };
                (it.question.clone(), DraftItem { text, answered, note: it.note.clone(), gaps })
            })
            .collect()
    };
    let reuse = store.with(|s| {
        Ok(s.documents().list(Some(DocKind::Answers), Some(app_id))?.into_iter().find(|d| d.status == DocStatus::Draft && d.edited_ms.is_none() && d.inputs.questions == input.questions))
    })?;
    if let Some(d) = reuse {
        return Ok(DraftAnswers { id: d.id.clone(), version: d.updated_ms, items: to_items(&d) });
    }
    let generated = gd::generate(DocKind::Answers, profile, lex, &input, None, false)?;
    let mut draft = generated.draft;
    let (guard, _) = gd::check_facts(DocKind::Answers, &mut draft, None, PolishOutcome::NotRequested, false, profile, lex, &input)
        .map_err(|problem| anyhow::anyhow!("the drafted answers failed the fact guard ({problem})"))?;
    let now = crate::tracker::now_ms();
    let id = format!("doc-{now}-{}", super::random_hex(6));
    let hash = gd::inputs_hash(DocKind::Answers, &input, profile_raw);
    let d = GeneratedDocument::new_draft(id, Some(app_id.to_string()), job.to_string(), hash, input.clone(), &draft, guard, now);
    store.with(|s| s.documents().insert(&d))?;
    Ok(DraftAnswers { id: d.id.clone(), version: d.updated_ms, items: to_items(&d) })
}

// ------------------------------------------------------------------ resolution (D11-D17)

use crate::generate::document::GenInput;
use crate::keywords::Lexicon;
use crate::profile::Profile;
use std::path::{Path, PathBuf};

/// What a session fills from.
pub struct ResolveCtx<'a> {
    pub profile: &'a Profile,
    pub lex: &'a Lexicon,
    /// The mission's JD, company and role (the fact guard's source, D17).
    pub input: &'a GenInput,
    pub defaults: &'a super::defaults::ApplyDefaults,
    /// The mission's tailored PDF (checked to be under `output/` by the runner).
    pub resume: &'a Path,
    pub docs: &'a Docs,
    source: String,
}

impl<'a> ResolveCtx<'a> {
    pub fn new(
        profile: &'a Profile,
        lex: &'a Lexicon,
        input: &'a GenInput,
        defaults: &'a super::defaults::ApplyDefaults,
        resume: &'a Path,
        docs: &'a Docs,
    ) -> Self {
        let source = fact_source_for(profile, lex, input);
        ResolveCtx { profile, lex, input, defaults, resume, docs, source }
    }

    /// With the fact-guard source already computed ([`fact_source_for`]): the session runner
    /// computes it once, since the evidence selection is the expensive part.
    pub fn with_source(
        profile: &'a Profile,
        lex: &'a Lexicon,
        input: &'a GenInput,
        defaults: &'a super::defaults::ApplyDefaults,
        resume: &'a Path,
        docs: &'a Docs,
        source: String,
    ) -> Self {
        ResolveCtx { profile, lex, input, defaults, resume, docs, source }
    }
}

/// The text a free-text value may draw on (D17): `document::fact_source` over the mission's
/// input and the requirements the profile covers.
pub fn fact_source_for(profile: &Profile, lex: &Lexicon, input: &GenInput) -> String {
    let sel = crate::generate::select::select(profile, lex, &input.jd, input.role.as_deref());
    let covered: Vec<String> = sel.covered.iter().map(|r| r.term.clone()).collect();
    crate::generate::document::fact_source(profile, input, &covered)
}

/// The central fact guard on a free-text value (D17): the problem, or None when it adds nothing
/// the profile and the listing don't support.
pub fn guard(value: &str, ctx: &ResolveCtx) -> Option<String> {
    crate::assist::text_fact_problem(value, &ctx.source, ctx.lex)
        .or_else(|| crate::compose::link_problem((&ctx.source, "your profile"), value))
}

/// "<Problem>. Remove that claim, or add it to your profile first if it is true."
pub fn guard_note(problem: &str) -> String {
    let p = problem.trim().trim_end_matches('.');
    let mut c = p.chars();
    let cap = c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default();
    format!("{cap}. Remove that claim, or add it to your profile first if it is true.")
}

/// A field's value, where it came from and what to do with it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Resolved {
    /// The text, option value, `"true"`/`"false"` or file name; "" when empty.
    pub value: String,
    /// Write `value` into the page (false: shown in the card only).
    pub fill: bool,
    /// Upload this file instead of typing (resume, approved cover letter PDF).
    pub upload: Option<PathBuf>,
    pub source: FieldSource,
    pub status: FieldStatus,
    pub note: Option<String>,
    pub draft_doc_id: Option<String>,
    pub draft_version: Option<u64>,
    /// Filled only because "Let Claude fill every field" is on (apply-agent A7).
    pub by_setting: bool,
}

impl Resolved {
    pub(crate) fn filled(value: String, source: FieldSource) -> Self {
        Resolved { value, fill: true, upload: None, source, status: FieldStatus::Filled, note: None, draft_doc_id: None, draft_version: None, by_setting: false }
    }

    pub(crate) fn empty(source: FieldSource, status: FieldStatus, note: Option<String>) -> Self {
        Resolved { value: String::new(), fill: false, upload: None, source, status, note, draft_doc_id: None, draft_version: None, by_setting: false }
    }

    /// No true source: needs you when required, else skipped.
    fn missing(required: bool, note: Option<String>) -> Self {
        if required {
            Self::empty(FieldSource::NeedsYou, FieldStatus::NeedsInput, note)
        } else {
            Self::empty(FieldSource::Skipped, FieldStatus::Skipped, None)
        }
    }

    pub(crate) fn needs(note: impl Into<String>) -> Self {
        Self::empty(FieldSource::NeedsYou, FieldStatus::NeedsInput, Some(note.into()))
    }

    pub fn blocking(&self, required: bool) -> bool {
        self.status.blocks(required)
    }
}

const DECLINE: &str = r"(?i)decline|prefer not|don't wish|don’t wish|do not wish|not to (say|disclose|answer)";
static DECLINE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(DECLINE).expect("valid"));
static YES_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*yes\b").expect("valid"));
static NO_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*no\b").expect("valid"));

/// The site's "Decline to self-identify" option, if it has one (D15).
pub fn decline_option(options: &[SelectOption]) -> Option<&SelectOption> {
    options.iter().find(|o| DECLINE_RE.is_match(&o.label))
}

/// The first option whose label starts with yes (`true`) or no (`false`) (D14).
pub fn yes_no_option(options: &[SelectOption], yes: bool) -> Option<&SelectOption> {
    let re: &Regex = if yes { &YES_RE } else { &NO_RE };
    options.iter().find(|o| re.is_match(&o.label))
}

/// An option whose label equals `label` (case-insensitive, trimmed): the only way a text value
/// goes into a choice (D11).
pub fn option_by_label<'o>(options: &'o [SelectOption], label: &str) -> Option<&'o SelectOption> {
    let want = label.trim().to_lowercase();
    options.iter().find(|o| o.label.trim().to_lowercase() == want && !o.value.is_empty())
}

/// Put a known text into a field: typed into text controls (never cut: too long needs review),
/// matched to an exact option label on choices, never into checkboxes or files.
fn place(f: &ScannedField, text: &str, source: FieldSource) -> Resolved {
    if f.control.is_text() {
        let n = text.chars().count();
        if let Some(max) = f.max_length.filter(|m| n > *m as usize) {
            let mut r = Resolved::filled(text.to_string(), source);
            r.fill = false;
            r.status = FieldStatus::NeedsReview;
            r.note = Some(format!("Too long for this field ({n} of {max} characters). Shorten it here."));
            return r;
        }
        return Resolved::filled(text.to_string(), source);
    }
    // A combobox with no options yet (Ashby's location): type it, and fill.js picks the site's
    // matching suggestion or reports failure (never a near match).
    if f.control == Control::Combobox && f.options.as_deref().is_none_or(|o| o.is_empty()) {
        return Resolved::filled(text.to_string(), source);
    }
    if f.control.is_choice() {
        if let Some(o) = f.options.as_deref().and_then(|o| option_by_label(o, text)) {
            return Resolved::filled(o.value.clone(), source);
        }
        return Resolved::needs("Choose one of the site's options.");
    }
    Resolved::needs("Fill this one yourself.")
}

/// Free text that must pass the fact guard first (D17).
fn place_guarded(f: &ScannedField, text: &str, source: FieldSource, ctx: &ResolveCtx) -> Resolved {
    match guard(text, ctx) {
        Some(problem) => Resolved::needs(guard_note(&problem)),
        None => place(f, text, source),
    }
}

fn link(ctx: &ResolveCtx, key: FieldKey) -> Option<String> {
    let links = crate::sources::classify_links(&ctx.profile.basics.links);
    let pick = match key {
        FieldKey::Linkedin => links.linkedin,
        FieldKey::Github => links.github,
        FieldKey::X => links.x,
        FieldKey::Portfolio => links.portfolio,
        FieldKey::OtherLink => links.other.into_iter().find(|l| l.valid),
        _ => None,
    };
    pick.filter(|l| l.valid).map(|l| l.url)
}

fn non_empty(s: &str) -> Option<String> {
    let t = s.trim();
    (!t.is_empty()).then(|| t.to_string())
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// The profile's value for a contact or link key.
pub fn profile_value(key: FieldKey, ctx: &ResolveCtx) -> Option<String> {
    let b = &ctx.profile.basics;
    let first_role = ctx.profile.experience.first();
    match key {
        FieldKey::FullName => non_empty(&b.name),
        FieldKey::FirstName => non_empty(&b.first_name),
        FieldKey::LastName => {
            let first = b.first_name.trim();
            let rest = b.name.trim().strip_prefix(first).filter(|r| !first.is_empty() && r.starts_with(' '))?;
            non_empty(rest)
        }
        FieldKey::Email => non_empty(&b.email),
        FieldKey::Phone => non_empty(&b.phone),
        FieldKey::Location => b.location.as_deref().and_then(non_empty),
        FieldKey::CurrentCompany => first_role.and_then(|r| non_empty(&r.company)),
        FieldKey::CurrentTitle => first_role.and_then(|r| non_empty(&r.title)),
        FieldKey::Linkedin | FieldKey::Github | FieldKey::X | FieldKey::Portfolio | FieldKey::OtherLink => link(ctx, key),
        _ => None,
    }
}

const NO_COVER: &str = "No approved cover letter for this mission. Generate one in Resumes → Generate, approve it, then press Re-check.";
const COVER_DRAFT: &str = "Your cover letter is a draft.";
const NO_PDF: &str = "Couldn't prepare the approved cover letter's PDF. Open it once in Resumes → Generate, then press Re-check.";
const DRAFTS_LATE: &str = "Couldn't draft an answer in time. Write your own.";

fn cover(f: &ScannedField, key: FieldKey, ctx: &ResolveCtx) -> Resolved {
    match &ctx.docs.cover {
        CoverState::Approved { pdf, text, .. } => {
            if key == FieldKey::CoverLetterFile {
                match pdf {
                    Some(p) => Resolved { upload: Some(p.clone()), ..Resolved::filled(file_name(p), FieldSource::CoverLetter) },
                    None => Resolved::missing(f.required, Some(NO_PDF.into())),
                }
            } else {
                place_guarded(f, text, FieldSource::CoverLetter, ctx)
            }
        }
        CoverState::Draft { id, version } => Resolved { draft_doc_id: Some(id.clone()), draft_version: Some(*version), ..Resolved::needs(COVER_DRAFT) },
        CoverState::None => Resolved::missing(f.required, Some(NO_COVER.into())),
    }
}

/// Whether a custom question may get a drafted answer: free text only. A number field ("How
/// many years ...") is a qualification question and is never drafted or filled (D16).
pub fn draftable(f: &ScannedField) -> bool {
    f.control.is_text() && f.control != Control::Number
}

fn custom_question(f: &ScannedField, ctx: &ResolveCtx) -> Resolved {
    if !draftable(f) {
        return Resolved::missing(f.required, None);
    }
    if let Some(a) = ctx.docs.answers.as_ref().and_then(|a| a.find(&f.label)) {
        return place_guarded(f, a, FieldSource::ApprovedAnswer, ctx);
    }
    let drafts = ctx.docs.drafts.as_ref();
    let Some(item) = drafts.and_then(|d| d.find(&f.label)) else {
        let note = if ctx.docs.drafts_failed { Some(DRAFTS_LATE.to_string()) } else { None };
        return if f.required || note.is_some() { Resolved::empty(FieldSource::NeedsYou, FieldStatus::NeedsInput, note) } else { Resolved::missing(false, None) };
    };
    let d = drafts.expect("an item implies drafts");
    let with_doc = |r: Resolved| Resolved { draft_doc_id: Some(d.id.clone()), draft_version: Some(d.version), ..r };
    if !item.answered || item.text.trim() == crate::generate::answers::NOT_IN_PROFILE || item.text.trim().is_empty() {
        let note = if item.gaps.is_empty() { item.note.clone() } else { Some(format!("Your profile doesn't show {}. Answer it yourself, honestly.", crate::generate::select::list(&item.gaps.iter().map(String::as_str).collect::<Vec<_>>()))) };
        return with_doc(Resolved::empty(FieldSource::NeedsYou, FieldStatus::NeedsInput, note));
    }
    let r = place_guarded(f, &item.text, FieldSource::DraftAnswer, ctx);
    if r.source != FieldSource::DraftAnswer {
        return with_doc(r);
    }
    let note = if r.status == FieldStatus::NeedsReview { r.note.clone() } else { item.note.clone() };
    with_doc(Resolved { status: FieldStatus::NeedsReview, note, ..r })
}

fn yes_no(f: &ScannedField, v: Option<bool>) -> Resolved {
    let Some(b) = v else { return Resolved::missing(f.required, None) };
    if f.control.is_choice() {
        return match f.options.as_deref().and_then(|o| yes_no_option(o, b)) {
            Some(o) => Resolved::filled(o.value.clone(), FieldSource::Preference),
            None => Resolved::needs("Choose an answer: your stored one doesn't match the site's options."),
        };
    }
    if f.control.is_text() {
        return Resolved::filled(if b { "Yes" } else { "No" }.into(), FieldSource::Preference);
    }
    Resolved::needs("Fill this one yourself.")
}

/// The defaults key (`gender`, ...) of an EEO field key.
pub fn eeo_default_key(key: FieldKey) -> Option<&'static str> {
    match key {
        FieldKey::EeoGender => Some("gender"),
        FieldKey::EeoRace => Some("race"),
        FieldKey::EeoHispanicLatino => Some("hispanic_latino"),
        FieldKey::EeoVeteran => Some("veteran"),
        FieldKey::EeoDisability => Some("disability"),
        _ => None,
    }
}

fn eeo(f: &ScannedField, key: FieldKey, ctx: &ResolveCtx) -> Resolved {
    use super::defaults::EeoChoice;
    let left = || if f.required { Resolved::empty(FieldSource::NeedsYou, FieldStatus::NeedsInput, None) } else { Resolved::empty(FieldSource::NeedsYou, FieldStatus::LeftForYou, None) };
    let choice = eeo_default_key(key).and_then(|k| ctx.defaults.eeo.get(k));
    let options = f.options.as_deref().filter(|_| f.control.is_choice());
    match (choice, options) {
        (Some(EeoChoice::Decline), Some(o)) => match decline_option(o) {
            Some(d) => Resolved::filled(d.value.clone(), FieldSource::Declined),
            None => left(),
        },
        (Some(EeoChoice::Label(l)), Some(o)) => match option_by_label(o, l) {
            Some(x) => Resolved::filled(x.value.clone(), FieldSource::Preference),
            None => left(),
        },
        _ => left(),
    }
}

// ------------------------------------------------------------------ protected fields (apply-agent A4)

/// A category of question Claude never answers on its own (A4); with the fill-all setting on, only
/// `Qualification` (with quoted evidence), `Consent` and `SelfId` (decline or the saved choice) may
/// be filled, and `LegalAttestation` and `BackgroundCheck` always need the user.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Protection {
    SelfId,
    Consent,
    LegalAttestation,
    BackgroundCheck,
    Pay,
    Qualification,
}

static BACKGROUND_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)background check|criminal|convict|felony|drug (test|screen)|credit check|fingerprint").expect("valid"));
static LEGAL_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)penalty of perjury|\battest|sworn|arbitration|non-?compete|legally binding|e-?sign|\bsignature\b|\bsign (here|below|by)\b|type your (full )?name|certify|true and complete").expect("valid"));
static SELF_ID_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)gender|pronoun|\brace\b|ethnic|hispanic|latin[oa]|veteran|disabilit|sexual orientation|transgender|lgbt|self-identif|identify as|protected class").expect("valid"));
static CONSENT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)agree|consent|acknowledge|privacy|terms|accurate|\bi confirm\b").expect("valid"));
static PAY_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)salary|compensation|pay expectation|expected pay|notice period|start date|when can you start|earliest start").expect("valid"));
static QUALIFICATION_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)years of|how many years|do you have|have you (ever )?(worked|used|led|managed)|are you (able|willing|eligible|licensed|certified|authori[sz]ed|comfortable)|relocat|clearance|degree|certif|licen[sc]e|at least \d|minimum|\brequire|sponsor|authori[sz]ed|proficien|fluent").expect("valid")
});

/// The protection that applies to a field (A4), from its key and its label and help (and, for
/// self-identification, its section). Background checks and legal attestations win over
/// everything; a contact, link or document field is otherwise never protected.
pub fn protection(f: &ScannedField, key: FieldKey) -> Option<Protection> {
    let text = format!("{} {}", f.label, f.help.as_deref().unwrap_or(""));
    let section = f.section.as_deref().unwrap_or("");
    if BACKGROUND_RE.is_match(&text) || BACKGROUND_RE.is_match(section) {
        return Some(Protection::BackgroundCheck);
    }
    if LEGAL_RE.is_match(&text) || LEGAL_RE.is_match(section) {
        return Some(Protection::LegalAttestation);
    }
    if key.is_eeo() || SELF_ID_RE.is_match(&text) || f.section.as_deref().is_some_and(|s| SELF_ID_RE.is_match(s)) {
        return Some(Protection::SelfId);
    }
    if matches!(key.group(), FieldGroup::About | FieldGroup::Links | FieldGroup::Documents) {
        return None;
    }
    if key == FieldKey::Consent || (f.control == Control::Checkbox && CONSENT_RE.is_match(&text)) {
        return Some(Protection::Consent);
    }
    if key.is_default() || PAY_RE.is_match(&text) {
        return Some(Protection::Pay);
    }
    let yes_no = f.options.as_deref().is_some_and(|o| yes_no_option(o, true).is_some() && yes_no_option(o, false).is_some());
    if f.control == Control::Number || yes_no || QUALIFICATION_RE.is_match(&text) {
        return Some(Protection::Qualification);
    }
    None
}

const NEVER_AUTO: &str = "Answer this one yourself: Bullmastiff never answers background checks or legal attestations.";

/// Resolve one field (D11) with the fill-all setting (A7). Off: [`resolve`]. On, deterministically:
/// a consent checkbox is ticked, self-identification takes the saved choice or else the site's
/// decline option (never an inferred one), and background checks and legal attestations need
/// the user. Qualification questions are answered only through Claude with quoted evidence
/// (`agent::Judge`). Everything else is [`resolve`]'s.
pub fn resolve_opts(f: &ScannedField, key: FieldKey, ctx: &ResolveCtx, fill_all: bool) -> Resolved {
    let base = resolve(f, key, ctx);
    if !fill_all {
        return base;
    }
    match protection(f, key) {
        Some(Protection::BackgroundCheck | Protection::LegalAttestation) => Resolved::needs(NEVER_AUTO),
        Some(Protection::Consent) if f.control == Control::Checkbox => Resolved { by_setting: true, ..Resolved::filled("true".into(), FieldSource::Preference) },
        Some(Protection::SelfId) if !matches!(base.source, FieldSource::Preference | FieldSource::Declined) => {
            match f.options.as_deref().filter(|_| f.control.is_choice()).and_then(decline_option).filter(|o| !o.value.is_empty()) {
                Some(d) => Resolved { by_setting: true, ..Resolved::filled(d.value.clone(), FieldSource::Declined) },
                None => base,
            }
        }
        _ => base,
    }
}

/// Resolve one field (D11). Never invents: a key without a true source needs you (required) or
/// is skipped (optional); qualification, consent and unknown choices are never filled.
pub fn resolve(f: &ScannedField, key: FieldKey, ctx: &ResolveCtx) -> Resolved {
    use FieldKey::*;
    match key {
        FullName | FirstName | LastName | Email | Phone | Location | CurrentCompany | CurrentTitle | Linkedin | Github | X | Portfolio | OtherLink => match profile_value(key, ctx) {
            Some(v) => place(f, &v, FieldSource::Profile),
            None => Resolved::missing(f.required, None),
        },
        Resume => {
            if f.control != Control::File {
                return Resolved::missing(f.required, Some("Fill this one yourself.".into()));
            }
            Resolved { upload: Some(ctx.resume.to_path_buf()), ..Resolved::filled(file_name(ctx.resume), FieldSource::Resume) }
        }
        CoverLetterFile | CoverLetterText => cover(f, key, ctx),
        CustomQuestion => custom_question(f, ctx),
        WorkAuthorized => yes_no(f, ctx.defaults.work_authorized),
        NeedsSponsorship => yes_no(f, ctx.defaults.needs_sponsorship),
        NoticePeriod | SalaryExpectation => {
            let v = if key == NoticePeriod { &ctx.defaults.notice_period } else { &ctx.defaults.salary_expectation };
            match v {
                Some(t) => place(f, t, FieldSource::Preference),
                None => Resolved::missing(f.required, None),
            }
        }
        EeoGender | EeoRace | EeoHispanicLatino | EeoVeteran | EeoDisability | EeoOther => eeo(f, key, ctx),
        Consent => {
            let mut r = Resolved::missing(f.required, None);
            if f.required {
                r.note = Some("Tick it on the form".into());
            }
            r
        }
        CustomChoice => Resolved::missing(f.required, None),
        Unknown => Resolved::empty(if f.required { FieldSource::NeedsYou } else { FieldSource::Skipped }, FieldStatus::Skipped, Some("Not recognised: fill it in the browser if you want".into())),
    }
}

/// Classify and resolve a whole form; a contact key asked twice is filled from the same source
/// both times, with a note on the repeat. Fields the adapter skips are skipped.
pub fn resolve_all(fields: &[ScannedField], ats: super::adapters::Ats, ctx: &ResolveCtx) -> Vec<(FieldKey, Resolved)> {
    resolve_all_opts(fields, ats, ctx, false)
}

/// [`resolve_all`] with the fill-all setting (A7).
pub fn resolve_all_opts(fields: &[ScannedField], ats: super::adapters::Ats, ctx: &ResolveCtx, fill_all: bool) -> Vec<(FieldKey, Resolved)> {
    let a = super::adapters::adapter(ats);
    let mut seen: Vec<FieldKey> = vec![];
    fields
        .iter()
        .map(|f| {
            let key = classify(a, f);
            if a.skip(f) {
                return (key, Resolved::empty(FieldSource::Skipped, FieldStatus::Skipped, None));
            }
            let mut r = resolve_opts(f, key, ctx, fill_all);
            let contact = matches!(key.group(), FieldGroup::About | FieldGroup::Links);
            if contact && seen.contains(&key) && r.note.is_none() {
                r.note = Some("Asked twice on this form.".into());
            }
            seen.push(key);
            (key, r)
        })
        .collect()
}

/// The approved cover letter's PDF in `output/documents/` (D12), named and keyed exactly as the
/// generator renders it (`generate_api::render_pdf`), so an existing render is reused. When it is
/// missing or stale it is rendered with the existing renderer. Only an APPROVED document is ever
/// rendered here, so the DRAFT watermark never reaches an employer.
pub fn approved_cover_pdf(paths: &crate::engine::Paths, store: &crate::store::SharedStore, id: &str) -> anyhow::Result<PathBuf> {
    use crate::generate::document::{DocKind, DocStatus};
    use crate::generate::render::{render_tex, RenderInput};
    let d = store.with(|s| s.documents().get(id))?.ok_or_else(|| anyhow::anyhow!("no such document"))?;
    anyhow::ensure!(d.kind == DocKind::CoverLetter && d.status == DocStatus::Approved, "only an approved cover letter is uploaded");
    let (p, _) = paths.load()?;
    let dir = paths.out.join("documents");
    let stem = format!("{}-CoverLetter-{}-{}", crate::engine::slugify(&p.basics.first_name), crate::engine::slugify(&d.job), d.id.trim_start_matches("doc-"));
    let pdf = dir.join(format!("{stem}.pdf"));
    let key_file = dir.join(format!(".{stem}.key"));
    let key = format!("{}:{}:approved", d.updated_ms, d.inputs_hash);
    if pdf.is_file() && std::fs::read_to_string(&key_file).ok().as_deref() == Some(key.as_str()) {
        return Ok(pdf);
    }
    let build = dir.join("build").join(&d.id);
    std::fs::create_dir_all(&build)?;
    let tex_path = build.join(format!("{stem}.tex"));
    let title = match (d.inputs.role.as_deref(), d.inputs.company.as_deref()) {
        (Some(r), Some(c)) => format!("{}: {r} at {c}", d.kind.label()),
        (Some(r), None) => format!("{}: {r}", d.kind.label()),
        _ => format!("{}: {}", d.kind.label(), d.job),
    };
    let date = crate::lor_api::date_today();
    std::fs::write(&tex_path, render_tex(&RenderInput { kind: d.kind, body: &d.body, gaps: &d.missing, title: &title, date: &date, approved: true }, &p))?;
    crate::engine::compile_tex(&tex_path, &build)?;
    std::fs::copy(build.join(format!("{stem}.pdf")), &pdf)?;
    let _ = std::fs::copy(&tex_path, dir.join(format!("{stem}.tex")));
    std::fs::write(&key_file, key)?;
    Ok(pdf)
}
