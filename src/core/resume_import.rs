//! Resume import (add-onboarding-sources D9-D11, D13): local text extraction and the verbatim-only
//! proposer.
//!
//! Extraction is offline. PDF goes through the `pdf_text` backend (pdftotext in a subprocess with a
//! cleared environment, or Pdfium in this process; a time limit, capped output); DOCX is read from `word/document.xml` with `zip`
//! and `quick-xml`; TXT and MD are the file itself. Nothing here uses the network or writes to
//! the process output: errors carry codes and fixed messages, never file names or content.

use serde::{Deserialize, Serialize};
use std::ffi::OsString;
use std::path::Path;
use std::time::Duration;

/// The PDF reader reads at most this many pages.
pub const MAX_PAGES: u32 = 10;
/// The PDF reader is stopped after this long.
pub const PDF_TIMEOUT: Duration = Duration::from_secs(20);
/// The PDF reader's output is read up to this many bytes.
pub const MAX_PDF_OUTPUT: u64 = 2 * 1024 * 1024;
/// A DOCX archive with more entries than this is refused.
pub const MAX_DOCX_ENTRIES: usize = 2_000;
/// `word/document.xml` is read up to this many bytes (uncompressed).
pub const MAX_DOCUMENT_XML: u64 = 20 * 1024 * 1024;
/// Fewer non-whitespace characters than this is "no text".
pub const MIN_TEXT: usize = 40;
/// More characters than this is not a resume.
pub const MAX_TEXT: usize = 200_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Pdf,
    Docx,
    Txt,
    Md,
}

impl Kind {
    /// The kind for a file name's extension (case-insensitive), if allowed.
    pub fn from_name(name: &str) -> Option<Kind> {
        let (_, ext) = name.rsplit_once('.')?;
        match ext.to_ascii_lowercase().as_str() {
            "pdf" => Some(Kind::Pdf),
            "docx" => Some(Kind::Docx),
            "txt" => Some(Kind::Txt),
            "md" => Some(Kind::Md),
            _ => None,
        }
    }

    pub fn ext(self) -> &'static str {
        match self {
            Kind::Pdf => "pdf",
            Kind::Docx => "docx",
            Kind::Txt => "txt",
            Kind::Md => "md",
        }
    }
}

/// Why a file could not be imported. Each has a fixed code, HTTP status and message (D9, D10, D24).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImportError {
    UnsupportedType,
    NoText,
    TooMuchText,
    Unreadable,
    ExtractorMissing,
    ExtractTimeout,
}

impl ImportError {
    pub fn code(self) -> &'static str {
        match self {
            ImportError::UnsupportedType => "unsupported_type",
            ImportError::NoText => "no_text",
            ImportError::TooMuchText => "too_much_text",
            ImportError::Unreadable => "unreadable",
            ImportError::ExtractorMissing => "extractor_missing",
            ImportError::ExtractTimeout => "extract_timeout",
        }
    }

    pub fn status(self) -> u16 {
        match self {
            ImportError::UnsupportedType => 415,
            ImportError::NoText | ImportError::TooMuchText | ImportError::Unreadable => 422,
            ImportError::ExtractorMissing => 503,
            ImportError::ExtractTimeout => 504,
        }
    }

    pub fn message(self) -> &'static str {
        match self {
            ImportError::UnsupportedType => "Use a PDF, DOCX, TXT or MD file. This one isn't one of those, or its content doesn't match its name.",
            ImportError::NoText => "We couldn't find any text in this file. If it is a scan, upload a PDF with selectable text, a DOCX or a TXT.",
            ImportError::TooMuchText => "This file has more text than a resume (over 200,000 characters).",
            ImportError::Unreadable => "We couldn't read this file. Try saving it again, or upload a PDF or TXT.",
            ImportError::ExtractorMissing => crate::core::pdf_text::MISSING_MESSAGE,
            ImportError::ExtractTimeout => "Reading this file took too long. Try again, or upload a DOCX or TXT.",
        }
    }
}

/// The extracted text, and for a PDF the pages read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Extracted {
    pub text: String,
    pub pages: Option<u32>,
}

/// How to run the PDF extractor.
#[derive(Clone, Debug)]
pub struct ExtractOpts {
    /// The `PATH` pdftotext is looked up in (the only variable its environment keeps). None: this
    /// process's `PATH`.
    pub search_path: Option<OsString>,
    pub timeout: Duration,
    /// The PDF text backend. None: the process's setting (`pdf_text::preference`).
    pub backend: Option<crate::core::pdf_text::Backend>,
}

impl Default for ExtractOpts {
    fn default() -> Self {
        ExtractOpts { search_path: None, timeout: PDF_TIMEOUT, backend: None }
    }
}

/// Whether the file's content matches `kind` (D9): `%PDF-` in the first 1,024 bytes; a zip with a
/// `word/document.xml` entry; UTF-8 with no NUL byte.
pub fn sniff(kind: Kind, path: &Path) -> Result<(), ImportError> {
    use std::io::Read;
    match kind {
        Kind::Pdf => {
            let mut head = Vec::with_capacity(1024);
            std::fs::File::open(path).map_err(unsupported)?.take(1024).read_to_end(&mut head).map_err(unsupported)?;
            head.windows(5).any(|w| w == b"%PDF-").then_some(()).ok_or(ImportError::UnsupportedType)
        }
        Kind::Docx => {
            let mut magic = [0u8; 4];
            let mut f = std::fs::File::open(path).map_err(unsupported)?;
            f.read_exact(&mut magic).map_err(unsupported)?;
            if &magic != b"PK\x03\x04" {
                return Err(ImportError::UnsupportedType);
            }
            let z = zip::ZipArchive::new(std::io::BufReader::new(std::fs::File::open(path).map_err(unsupported)?)).map_err(unsupported)?;
            z.index_for_name(DOCUMENT_XML).map(drop).ok_or(ImportError::UnsupportedType)
        }
        Kind::Txt | Kind::Md => plain_text(path).map(drop),
    }
}

const DOCUMENT_XML: &str = "word/document.xml";

fn unsupported<E>(_: E) -> ImportError {
    ImportError::UnsupportedType
}

fn unreadable<E>(_: E) -> ImportError {
    ImportError::Unreadable
}

/// A TXT or MD file's text: UTF-8 (a BOM removed), no NUL byte, `\r\n` made `\n`.
fn plain_text(path: &Path) -> Result<String, ImportError> {
    let bytes = std::fs::read(path).map_err(|_| ImportError::Unreadable)?;
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| ImportError::UnsupportedType)?;
    if text.contains('\0') {
        return Err(ImportError::UnsupportedType);
    }
    Ok(text.replace("\r\n", "\n").replace('\r', "\n"))
}

/// Extract the text of a file already sniffed as `kind`, then apply the no-text and too-much-text
/// limits (D10).
pub fn extract(kind: Kind, path: &Path, opts: &ExtractOpts) -> Result<Extracted, ImportError> {
    let got = match kind {
        Kind::Pdf => pdf_text(path, opts)?,
        Kind::Docx => Extracted { text: docx_text(path)?, pages: None },
        Kind::Txt | Kind::Md => Extracted { text: plain_text(path)?, pages: None },
    };
    if got.text.chars().filter(|c| !c.is_whitespace()).count() < MIN_TEXT {
        return Err(ImportError::NoText);
    }
    if got.text.chars().count() > MAX_TEXT {
        return Err(ImportError::TooMuchText);
    }
    Ok(got)
}

/// The PDF's text through the configured backend (desktop-core-portable D6): pdftotext or Pdfium,
/// at most [`MAX_PAGES`] pages and [`MAX_PDF_OUTPUT`] bytes, within `opts.timeout`.
fn pdf_text(path: &Path, opts: &ExtractOpts) -> Result<Extracted, ImportError> {
    use crate::core::pdf_text::{self, Limits, PdfTextError};
    let pref = opts.backend.unwrap_or_else(pdf_text::preference);
    let reader = pdf_text::select(pref, opts.search_path.as_deref()).map_err(|_| ImportError::ExtractorMissing)?;
    let limits = Limits { max_pages: MAX_PAGES, max_bytes: MAX_PDF_OUTPUT, timeout: opts.timeout };
    let raw = reader.extract(path, &limits).map_err(|e| match e {
        PdfTextError::Missing => ImportError::ExtractorMissing,
        PdfTextError::Timeout => ImportError::ExtractTimeout,
        PdfTextError::TooLarge => ImportError::TooMuchText,
        PdfTextError::Unreadable => ImportError::Unreadable,
    })?;
    let pages = raw.matches('\u{c}').count().clamp(1, MAX_PAGES as usize) as u32;
    Ok(Extracted { text: unligate(&raw.replace('\u{c}', "\n")), pages: Some(pages) })
}

/// A PDF set with ligatures (every LaTeX resume) comes out of pdftotext as "traﬀic", "ﬁrst",
/// "workﬂow": read each ligature as its letters, so imported text matches keywords and ATS terms.
fn unligate(text: &str) -> String {
    if !text.chars().any(|c| ('\u{fb00}'..='\u{fb06}').contains(&c)) {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len() + 8);
    for c in text.chars() {
        match c {
            '\u{fb00}' => out.push_str("ff"),
            '\u{fb01}' => out.push_str("fi"),
            '\u{fb02}' => out.push_str("fl"),
            '\u{fb03}' => out.push_str("ffi"),
            '\u{fb04}' => out.push_str("ffl"),
            '\u{fb05}' | '\u{fb06}' => out.push_str("st"),
            c => out.push(c),
        }
    }
    out
}

/// The text of `word/document.xml`: `w:t` text, `w:tab` as a tab, `w:br`/`w:cr` and every
/// paragraph end as a newline; tracked deletions (`w:del`, `w:delText`) and field codes
/// (`w:instrText`) skipped.
fn docx_text(path: &Path) -> Result<String, ImportError> {
    use quick_xml::events::Event;
    use std::io::Read;
    let file = std::fs::File::open(path).map_err(unreadable)?;
    let mut z = zip::ZipArchive::new(std::io::BufReader::new(file)).map_err(unreadable)?;
    if z.len() > MAX_DOCX_ENTRIES {
        return Err(ImportError::Unreadable);
    }
    let mut xml = Vec::new();
    z.by_name(DOCUMENT_XML).map_err(unreadable)?.take(MAX_DOCUMENT_XML + 1).read_to_end(&mut xml).map_err(unreadable)?;
    if xml.len() as u64 > MAX_DOCUMENT_XML {
        return Err(ImportError::Unreadable);
    }
    let mut reader = quick_xml::Reader::from_reader(xml.as_slice());
    let (mut out, mut buf) = (String::new(), Vec::new());
    // Depths: inside w:del, inside w:delText or w:instrText, inside w:t.
    let (mut deleted, mut skipped, mut in_text) = (0usize, 0usize, 0usize);
    loop {
        let event = reader.read_event_into(&mut buf).map_err(|_| ImportError::Unreadable)?;
        let live = deleted == 0 && skipped == 0;
        match event {
            Event::Start(e) => match e.name().as_ref() {
                "w:del" => deleted += 1,
                "w:delText" | "w:instrText" => skipped += 1,
                "w:t" => in_text += 1,
                "w:tab" if live => out.push('\t'),
                "w:br" | "w:cr" if live => out.push('\n'),
                _ => {}
            },
            Event::Empty(e) => match e.name().as_ref() {
                "w:tab" if live => out.push('\t'),
                "w:br" | "w:cr" | "w:p" if live => out.push('\n'),
                _ => {}
            },
            Event::End(e) => match e.name().as_ref() {
                "w:del" => deleted = deleted.saturating_sub(1),
                "w:delText" | "w:instrText" => skipped = skipped.saturating_sub(1),
                "w:t" => in_text = in_text.saturating_sub(1),
                "w:p" if live => out.push('\n'),
                _ => {}
            },
            Event::Text(t) if live && in_text > 0 => out.push_str(&t.xml10_content()),
            Event::GeneralRef(r) if live && in_text > 0 => {
                let ch = match r.resolve_char_ref().map_err(|_| ImportError::Unreadable)? {
                    Some(c) => c.to_string(),
                    None => {
                        let name = r.xml10_content();
                        quick_xml::escape::resolve_predefined_entity(&name).ok_or(ImportError::Unreadable)?.to_string()
                    }
                };
                out.push_str(&ch);
            }
            Event::Eof => break,
            _ => {}
        }
        buf.clear();
    }
    Ok(out)
}

/// The invisible format characters [`crate::assist::normalize`] removes (soft hyphen, zero-width
/// and direction marks, BOM, ...).
fn is_format_char(c: char) -> bool {
    matches!(c, '\u{00AD}' | '\u{061C}' | '\u{180E}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206F}' | '\u{FEFF}' | '\u{FFF9}'..='\u{FFFB}')
}

/// Whitespace normalisation (D10): the invisible format characters removed, each run of Unicode
/// whitespace made one space, trimmed.
pub fn ws_norm(s: &str) -> String {
    let cleaned: String = s.chars().filter(|c| !is_format_char(*c)).collect();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The text the proposer reads (left-1 part 2): a word hyphenated across a line break joined again
/// and soft hyphens (U+00AD) removed. A line ending in a soft hyphen before a line that starts in
/// lower case is joined with nothing between ("pipe\u{ad}" + "line" is "pipeline"); one ending in
/// a letter or digit and "-" keeps its hyphen ("AI-" + "assisted" is "AI-assisted"). Anything else
/// keeps its line breaks.
pub fn normalise_text(text: &str) -> String {
    if !text.contains(['\u{ad}', '-']) {
        return text.to_string();
    }
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out = String::with_capacity(text.len());
    let mut joined = false;
    for (k, line) in lines.iter().enumerate() {
        let start = out.len();
        out.push_str(if joined { line.trim_start() } else { line });
        let next_lower = lines.get(k + 1).is_some_and(|n| n.trim_start().starts_with(char::is_lowercase));
        // Only this line's own text (a blank line has none, so nothing before it is joined).
        let end = start + out[start..].trim_end().len();
        let tail = &out[start..end];
        let soft = tail.ends_with('\u{ad}');
        let hard = tail.ends_with('-') && tail[..tail.len() - 1].chars().next_back().is_some_and(char::is_alphanumeric);
        joined = next_lower && (soft || hard);
        if joined {
            out.truncate(if soft { end - '\u{ad}'.len_utf8() } else { end });
        } else if k + 1 < lines.len() {
            out.push('\n');
        }
    }
    out.retain(|c| c != '\u{ad}');
    out
}

/// Whether `v` is verbatim in `text` (D10): non-empty after [`ws_norm`], and a case-sensitive
/// substring of the normalised text ([`normalise_text`], then [`ws_norm`]).
pub fn is_verbatim(v: &str, text: &str) -> bool {
    verbatim_in(v, &ws_norm(&normalise_text(text)))
}

/// [`is_verbatim`] against text already normalised.
fn verbatim_in(v: &str, normalised: &str) -> bool {
    let v = ws_norm(v);
    !v.is_empty() && normalised.contains(&v)
}

// ------------------------------------------------------------------ proposals (D11, D13)

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Section {
    Basics,
    /// The title-like line right under the name.
    Headline,
    /// The Summary (Profile, About ...) section as one paragraph.
    Summary,
    Links,
    Roles,
    /// A project (name, stack, dates, link) with its bullets nested under it like a role's.
    Projects,
    Education,
    Skills,
    /// One line of a Certifications section.
    Certifications,
}

/// A role whose title and company could not be told apart: proposed with a best guess, and the
/// review asks "Check: is this the title or the company?" and lets the user swap them.
pub const CHECK_TITLE_OR_COMPANY: &str = "title_or_company";

/// The blank profile's stand-ins (tests/fixtures/sources/blank-profile.toml): a headline or
/// summary from the file replaces them rather than being added next to them.
pub fn is_stand_in(s: &str) -> bool {
    matches!(ws_norm(s).to_lowercase().as_str(), "your headline" | "a short summary about you.")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    New,
    Same,
    Replaces,
    Merges,
}

/// A proposal's structured parts (`null` for basics and bullets).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Fields {
    /// Both derived (D13): the URL with `https://` for a bare link, and the printed label.
    Link { url: String, label: String },
    Role { title: String, company: String, dates: String, location: String },
    Entry { school: String, degree: String, dates: String, location: String },
    Group { category: String, items: Vec<String> },
    /// `link` as written (a bare link gets `https://` in front when it is saved); empty when none.
    Project { name: String, stack: String, dates: String, link: String },
}

/// A proposal as stored in `import.json` (without its status, which depends on the profile).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Candidate {
    pub id: String,
    pub section: Section,
    pub field: String,
    /// Always verbatim from the text, whitespace-normalised.
    pub value: String,
    pub fields: Option<Fields>,
    pub excerpt: String,
    /// `[start, end)` of `value` in `excerpt`, in UTF-16 code units.
    #[serde(rename = "match")]
    pub span: [usize; 2],
    pub parent: Option<String>,
    /// What the user should check before saving it (only [`CHECK_TITLE_OR_COMPANY`] for now).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check: Option<String>,
}

/// A candidate with its status against the current profile (D11).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Proposal {
    #[serde(flatten)]
    pub candidate: Candidate,
    pub status: Status,
    pub current: Option<String>,
    pub default_checked: bool,
}

/// What the proposer found.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Candidates {
    pub proposals: Vec<Candidate>,
    /// Candidates refused by the verbatim check or the fact guard, `http://` links, and roles
    /// (with their bullets) that had no title or company at all.
    pub dropped: usize,
    pub notes: Vec<String>,
}

// ------------------------------------------------------------------ the proposer's patterns

fn re(cell: &'static std::sync::OnceLock<regex::Regex>, pattern: &str) -> &'static regex::Regex {
    cell.get_or_init(|| regex::Regex::new(pattern).expect("a valid built-in pattern"))
}

const MONTH: &str = r"(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";

/// A date range (D11): `POINT – POINT|Present|Current|Now|Today`.
fn range_re() -> &'static regex::Regex {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    R.get_or_init(|| {
        let point = format!(r"(?:{MONTH}\.?\s+\d{{4}}|\d{{1,2}}/\d{{4}}|\d{{4}})");
        regex::Regex::new(&format!(r"(?i)\b{point}\s*(?:--|–|—|−|-|to|until)\s*(?:{point}|Present|Current|Now|Today)\b")).expect("a valid built-in pattern")
    })
}

fn location_re() -> &'static regex::Regex {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    re(&R, r"^\p{Lu}[\p{L} .'-]+, \p{Lu}[\p{L} .'-]+(?:, \p{Lu}[\p{L} .'-]+)?$")
}

fn is_location(seg: &str) -> bool {
    seg.chars().count() <= 80 && location_re().is_match(seg)
}

fn has_year(s: &str) -> bool {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    re(&R, r"\b(?:19|20)\d{2}\b").is_match(s)
}

/// Split a line as written into segments (D11): on `|`, `·`, `•`, `◦`, a tab, or 3+ spaces.
fn segments(raw: &str) -> Vec<String> {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    re(&R, r"[|·•◦\t]| {3,}").split(raw).map(ws_norm).filter(|s| !s.is_empty()).collect()
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Head {
    Summary,
    Experience,
    Education,
    Skills,
    Projects,
    Certifications,
    /// A section the profile has no place for: it ends the one before and is noted, not imported.
    Other,
}

/// A heading line (D11), with its text as written (no leading `#*_`, no trailing `:`).
fn heading(norm: &str) -> Option<(Head, String)> {
    let t = norm.trim_start_matches(['#', '*', '_']).trim_end_matches(['*', '_']).trim();
    let t = t.strip_suffix(':').unwrap_or(t).trim();
    let head = match t.to_lowercase().as_str() {
        "experience" | "work experience" | "professional experience" | "employment" | "employment history" | "work history" | "career history" => Head::Experience,
        "education" | "education and training" | "academic background" => Head::Education,
        "skills" | "technical skills" | "core skills" | "key skills" | "skills and tools" | "technologies" => Head::Skills,
        "summary" | "profile" | "about" | "about me" | "objective" | "professional summary" | "career summary" | "profile summary" | "executive summary" | "career objective" => {
            Head::Summary
        }
        "projects" | "personal projects" | "side projects" | "selected projects" | "key projects" | "open source projects" => Head::Projects,
        "certifications" | "certificates" | "certification" | "licenses and certifications" | "licenses & certifications" | "certifications and licenses" | "certifications & licenses" => {
            Head::Certifications
        }
        "awards" | "achievements" | "accomplishments" | "honors" | "honours" | "awards and honors" | "awards & honors" | "publications" | "interests" | "hobbies" | "languages"
        | "volunteering" | "volunteer experience" | "references" | "contact" | "leadership" | "activities" => Head::Other,
        _ => return None,
    };
    Some((head, t.to_string()))
}

/// The text after a bullet sign and a space, for a bullet line: one of the signs below, or a
/// number with "." or ")" ("1. Shipped ...").
fn bullet_text(norm: &str) -> Option<&str> {
    const SIGNS: [char; 25] = [
        '•', '●', '○', '▪', '▫', '■', '□', '◦', '‣', '∙', '·', '-', '*', '–', '—', '►', '▸', '➢', '➤', '✓', '✔', '◆', '♦', '❖', '\u{f0b7}',
    ];
    let first = norm.chars().next()?;
    if SIGNS.contains(&first) {
        return norm[first.len_utf8()..].strip_prefix(' ');
    }
    let digits = norm.chars().take_while(char::is_ascii_digit).count();
    if (1..=2).contains(&digits) {
        return norm[digits..].strip_prefix(". ").or_else(|| norm[digits..].strip_prefix(") "));
    }
    None
}

/// Words that make a part read as a school.
const SCHOOL_WORDS: &[&str] = &["university", "college", "institute", "school", "academy", "polytechnic"];

/// A heading the proposer does not know, told by its layout (left-1 part 2): a short line (1-4
/// words, at most 40 characters, letters and `& / - '` only) in ALL CAPS, or in Title Case right
/// after a blank line, with content after it. Only read before the first section, in Summary,
/// Experience and after another unknown heading: inside Skills, Projects, Education and
/// Certifications entries are such lines, so only known headings end those. Guards keep names
/// out: not a title, company, school, place or known skill; and in Experience not a line followed
/// by a bullet (an in-role sub-heading) or with a dates line next to it or in the 4 lines after it
/// (a role's names, a company block).
fn layout_heading(raw: &[&str], norm: &[String], i: usize, current: Option<Head>, lex: &crate::keywords::Lexicon) -> Option<String> {
    let l = norm[i].as_str();
    let t = l.strip_suffix(':').unwrap_or(l).trim();
    let words: Vec<&str> = t.split_whitespace().collect();
    let letters = t.chars().filter(|c| c.is_alphabetic()).count();
    if !(1..=4).contains(&words.len()) || t.chars().count() > 40 || letters < 3 || !t.chars().all(|c| c.is_alphabetic() || " &/-'".contains(c)) {
        return None;
    }
    let caps = letters >= 4 && t.chars().filter(|c| c.is_alphabetic()).all(char::is_uppercase);
    const SMALL: [&str; 8] = ["and", "of", "the", "for", "in", "to", "&", "/"];
    let title_case = words.iter().all(|w| SMALL.contains(w) || w.starts_with(char::is_uppercase));
    let after_blank = i == 0 || norm[i - 1].is_empty();
    if matches!(current, Some(Head::Skills | Head::Projects | Head::Education | Head::Certifications)) || !(caps || title_case && after_blank) {
        return None;
    }
    if segments(raw[i]).len() != 1 || bullet_text(l).is_some() {
        return None;
    }
    let next = (i + 1..norm.len()).find(|k| !norm[*k].is_empty())?;
    if heading(&norm[next]).is_some()
        || reads_as(t, TITLE_WORDS)
        || reads_as(t, COMPANY_WORDS)
        || reads_as(t, SCHOOL_WORDS)
        || is_role_location(t)
        || lex.term_for_exact(t).is_some()
    {
        return None;
    }
    if current == Some(Head::Experience) {
        let prev = (0..i).rev().filter(|k| !norm[*k].is_empty()).take(1);
        let after = (i + 1..norm.len()).filter(|k| !norm[*k].is_empty()).take(4);
        if bullet_text(&norm[next]).is_some() || prev.chain(after).any(|k| range_re().is_match(&norm[k])) {
            return None;
        }
    }
    Some(t.to_string())
}

/// Whether `word` occurs in `s` as a whole word (no letter or digit right before or after it).
fn has_word(s: &str, word: &str) -> bool {
    s.match_indices(word).any(|(i, _)| {
        let before = s[..i].chars().next_back();
        let after = s[i + word.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(char::is_alphanumeric)
    })
}

/// The longest excerpt shown with a proposal.
const MAX_EXCERPT: usize = 280;

/// The excerpt for `value` from its whitespace-normalised source lines, at most 280 characters
/// with "…" where cut, and the value's `[start, end)` in it in UTF-16 code units.
fn excerpt(source: &str, value: &str) -> (String, [usize; 2]) {
    let chars: Vec<char> = source.chars().collect();
    let vs = source.find(value).map_or(0, |b| source[..b].chars().count());
    let ve = (vs + value.chars().count()).min(chars.len());
    let (out, s, e): (Vec<char>, usize, usize) = if chars.len() <= MAX_EXCERPT {
        (chars, vs, ve)
    } else {
        let inner = MAX_EXCERPT - 2;
        let mut a = if ve - vs >= inner { vs } else { vs.saturating_sub((inner - (ve - vs)) / 2) };
        let b = (a + inner).min(chars.len());
        a = a.min(b.saturating_sub(inner));
        let mut out = vec![];
        if a > 0 {
            out.push('…');
        }
        out.extend_from_slice(&chars[a..b]);
        if b < chars.len() {
            out.push('…');
        }
        let lead = usize::from(a > 0);
        (out, vs - a + lead, ve.min(b) - a + lead)
    };
    let u16 = |n: usize| out[..n].iter().map(|c| c.len_utf16()).sum::<usize>();
    let span = [u16(s), u16(e)];
    (out.into_iter().collect(), span)
}

/// A candidate before ids are given.
struct Found {
    section: Section,
    field: &'static str,
    value: String,
    fields: Option<Fields>,
    source: String,
    /// Bullets: the index of their role in the found list.
    parent: Option<usize>,
    check: Option<&'static str>,
}

impl Found {
    fn new(section: Section, field: &'static str, value: String, fields: Option<Fields>, source: String) -> Found {
        Found { section, field, value, fields, source, parent: None, check: None }
    }

    fn basic(field: &'static str, value: String, source: &str) -> Found {
        Found::new(Section::Basics, field, value, None, source.to_string())
    }
}

/// Find the proposals in `text` (D11): deterministic and rule-based. Every candidate passes
/// [`passes_filter`] or is dropped and counted.
pub fn propose(text: &str, lex: &crate::keywords::Lexicon) -> Candidates {
    let text = &normalise_text(text);
    let raw: Vec<&str> = text.lines().collect();
    let norm: Vec<String> = raw.iter().map(|l| ws_norm(l)).collect();
    let first_heading = norm.iter().position(|n| heading(n).is_some()).unwrap_or(norm.len());
    let header: Vec<usize> = (0..first_heading).filter(|i| !norm[*i].is_empty()).take(8).collect();
    let mut found: Vec<Found> = vec![];
    let mut notes: Vec<String> = vec![];

    let name_line = basics(&raw, &norm, &header, &mut found);
    let http = links(&norm, &mut found);

    // The sections, in order (a section runs to the next heading).
    let (mut summary, mut exp, mut edu): (Vec<usize>, Vec<usize>, Vec<usize>) = (vec![], vec![], vec![]);
    let (mut proj, mut certs): (Vec<usize>, Vec<usize>) = (vec![], vec![]);
    // Each Skills heading's text and its lines.
    let mut skills: Vec<(String, Vec<usize>)> = vec![];
    // Sections the profile has no place for, by their heading as written.
    let mut others: Vec<String> = vec![];
    let mut seen_experience = false;
    let mut current: Option<Head> = None;
    for (i, line) in norm.iter().enumerate().skip(first_heading) {
        let found_heading = heading(line).or_else(|| layout_heading(&raw, &norm, i, current, lex).map(|t| (Head::Other, t)));
        if let Some((h, title)) = found_heading {
            current = Some(h);
            match h {
                Head::Experience => seen_experience = true,
                Head::Skills => skills.push((title, vec![])),
                Head::Other if !others.contains(&title) => others.push(title),
                _ => {}
            }
            continue;
        }
        match current {
            Some(Head::Summary) => summary.push(i),
            Some(Head::Experience) => exp.push(i),
            Some(Head::Education) => edu.push(i),
            Some(Head::Projects) => proj.push(i),
            Some(Head::Certifications) => certs.push(i),
            Some(Head::Skills) => {
                if let Some((_, lines)) = skills.last_mut() {
                    lines.push(i);
                }
            }
            _ => {}
        }
    }
    if !seen_experience {
        notes.push("No Experience section was found.".to_string());
    }
    let r = roles(&raw, &norm, &exp, &mut found);
    if r.flagged > 0 {
        notes.push(format!("Check the title and company of {} role{}: we weren't sure which is which.", r.flagged, if r.flagged == 1 { "" } else { "s" }));
    }
    if r.nameless > 0 {
        notes.push(if r.nameless == 1 {
            "1 role had no title or company, so it and its bullets were left out.".to_string()
        } else {
            format!("{} roles had no title or company, so they and their bullets were left out.", r.nameless)
        });
    }
    education(&raw, &norm, &edu, &mut found);
    for (title, lines) in &skills {
        skill_groups(&norm, title, lines, &mut found);
    }
    // After the rest, so the ids of the sections above stay as they were.
    headline(&raw, &norm, &header, name_line, &mut found);
    summary_paragraph(&norm, &summary, &mut found);
    projects(&raw, &norm, &proj, &mut found);
    certifications(&norm, &certs, &mut found);
    if !others.is_empty() {
        notes.push(format!("Not imported (your profile has no place for them): {}.", others.join(", ")));
    }
    if http > 0 {
        notes.push(if http == 1 {
            "1 link starts with http:// and was not proposed; add it with https:// yourself.".to_string()
        } else {
            format!("{http} links start with http:// and were not proposed; add them with https:// yourself.")
        });
    }

    // The filter, then ids in order; a bullet goes with its role.
    let mut out = Candidates { proposals: vec![], dropped: http + r.dropped, notes };
    let mut ids: Vec<Option<String>> = Vec::with_capacity(found.len());
    for f in found {
        let parent = match f.parent {
            Some(p) => match ids.get(p).cloned().flatten() {
                Some(id) => Some(id),
                None => {
                    out.dropped += 1;
                    ids.push(None);
                    continue;
                }
            },
            None => None,
        };
        let (excerpt, span) = excerpt(&f.source, &f.value);
        let c = Candidate {
            id: format!("p{}", out.proposals.len() + 1),
            section: f.section,
            field: f.field.to_string(),
            value: f.value,
            fields: f.fields,
            excerpt,
            span,
            parent,
            check: f.check.map(str::to_string),
        };
        if passes_filter(&c, text, lex) {
            ids.push(Some(c.id.clone()));
            out.proposals.push(c);
        } else {
            out.dropped += 1;
            ids.push(None);
        }
    }
    out
}

/// Name, email, phone and location from the header lines.
/// Returns the name's line.
fn basics(raw: &[&str], norm: &[String], header: &[usize], found: &mut Vec<Found>) -> Option<usize> {
    static EMAIL: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static PHONE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let is_name = |seg: &str| {
        let words: Vec<&str> = seg.split_whitespace().collect();
        (2..=5).contains(&words.len())
            && seg.chars().count() <= 60
            && heading(seg).is_none()
            && words.iter().all(|w| w.chars().next().is_some_and(char::is_uppercase) && w.chars().all(|c| c.is_alphabetic() || ".'-".contains(c)))
    };
    let segs: Vec<(usize, String)> = header.iter().flat_map(|i| segments(raw[*i]).into_iter().map(move |s| (*i, s))).collect();
    let name = segs.iter().find(|(_, s)| is_name(s)).cloned();
    if let Some((i, s)) = &name {
        found.push(Found::basic("name", s.clone(), &norm[*i]));
    }
    let email = header.iter().find_map(|i| re(&EMAIL, r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}").find(&norm[*i]).map(|m| (*i, m.as_str().to_string())));
    if let Some((i, v)) = email {
        found.push(Found::basic("email", v, &norm[i]));
    }
    let phone = header.iter().find_map(|i| {
        re(&PHONE, r"\+?\d[\d ().-]{6,}\d")
            .find_iter(&norm[*i])
            .find(|m| (7..=15).contains(&m.as_str().chars().filter(char::is_ascii_digit).count()) && !range_re().is_match(m.as_str()))
            .map(|m| (*i, m.as_str().to_string()))
    });
    if let Some((i, v)) = phone {
        found.push(Found::basic("phone", v, &norm[i]));
    }
    let location = segs.iter().find(|(_, s)| is_location(s) && name.as_ref().is_none_or(|(_, n)| n != s));
    if let Some((i, v)) = location {
        found.push(Found::basic("location", v.clone(), &norm[*i]));
    }
    name.map(|(i, _)| i)
}

/// The headline: the line right under the name, when it is one title-like line (not contact
/// details, a link, a location or dates).
fn headline(raw: &[&str], norm: &[String], header: &[usize], name_line: Option<usize>, found: &mut Vec<Found>) {
    let Some(at) = name_line.and_then(|n| header.iter().position(|i| *i == n)) else { return };
    let Some(&i) = header.get(at + 1) else { return };
    let line = &norm[i];
    let lower = line.to_lowercase();
    let digits = line.chars().filter(char::is_ascii_digit).count();
    let title_like = segments(raw[i]).len() == 1
        && (2..=120).contains(&line.chars().count())
        && line.chars().filter(|c| c.is_alphabetic()).count() >= 2
        && digits < 7
        && !line.contains('@')
        && !lower.contains("://")
        && !lower.contains("www.")
        && !["linkedin.com", "github.com", "x.com/", "twitter.com"].iter().any(|d| lower.contains(d))
        && !is_location(line)
        && lower != "remote"
        && heading(line).is_none()
        && bullet_text(line).is_none()
        && !range_re().is_match(line)
        && *line != norm[header[at]];
    if title_like {
        found.push(Found::new(Section::Headline, "headline", line.clone(), None, line.clone()));
    }
}

/// The longest summary proposed.
const MAX_SUMMARY: usize = 1_500;

/// The Summary section as one paragraph: its lines joined (pdftotext wraps them).
fn summary_paragraph(norm: &[String], lines: &[usize], found: &mut Vec<Found>) {
    let parts: Vec<&str> = lines.iter().map(|i| norm[*i].as_str()).filter(|l| !l.is_empty()).collect();
    let Some(first) = parts.first() else { return };
    let first = bullet_text(first).unwrap_or(first);
    let value = std::iter::once(first).chain(parts[1..].iter().copied()).collect::<Vec<_>>().join(" ");
    found.push(Found::new(Section::Summary, "summary", value.clone(), None, value));
}

/// Link proposals from the whole text (D11); returns how many `http://` links were left out.
fn links(norm: &[String], found: &mut Vec<Found>) -> usize {
    use crate::sources::{label_for, normalise_url, validate_link, LinkKind};
    static FULL: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static BARE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let mut hits: Vec<(usize, usize, String)> = vec![];
    for (i, line) in norm.iter().enumerate() {
        let full: Vec<(usize, usize)> = re(&FULL, r#"https?://[^\s<>()\[\]"']+"#).find_iter(line).map(|m| (m.start(), m.end())).collect();
        let mut line_hits: Vec<(usize, &str)> = full.iter().map(|(s, e)| (*s, &line[*s..*e])).collect();
        for m in re(&BARE, r#"(?:www\.)?(?:linkedin\.com/in/|github\.com/|x\.com/|twitter\.com/)[^\s<>()\[\]"']+"#).find_iter(line) {
            let inside = full.iter().any(|(s, e)| m.start() < *e && m.end() > *s);
            let glued = line[..m.start()].chars().next_back().is_some_and(|c| c.is_alphanumeric() || "./@-_".contains(c));
            if !inside && !glued {
                line_hits.push((m.start(), m.as_str()));
            }
        }
        line_hits.sort_by_key(|h| h.0);
        hits.extend(line_hits.into_iter().map(|(s, v)| (i, s, v.trim_end_matches(['.', ',', ';', ':', '!', '?', ')']).to_string())));
    }
    let (mut http, mut taken, mut seen, mut n) = (0, Vec::<LinkKind>::new(), Vec::<String>::new(), 0);
    for (i, _, value) in hits {
        if value.starts_with("http://") {
            http += 1;
            continue;
        }
        let url = if value.starts_with("https://") { value.clone() } else { format!("https://{value}") };
        let key = normalise_url(&url);
        if n >= 10 || validate_link(LinkKind::Other, &url).is_err() || seen.contains(&key) {
            continue;
        }
        let kind = [LinkKind::Linkedin, LinkKind::Github, LinkKind::X]
            .into_iter()
            .find(|k| !taken.contains(k) && validate_link(*k, &url).is_ok())
            .or_else(|| (!taken.contains(&LinkKind::Portfolio)).then_some(LinkKind::Portfolio))
            .unwrap_or(LinkKind::Other);
        if kind != LinkKind::Other {
            taken.push(kind);
        }
        seen.push(key);
        n += 1;
        let label = label_for(&url);
        found.push(Found::new(Section::Links, kind.as_str(), value, Some(Fields::Link { url, label }), norm[i].clone()));
    }
    http
}

fn trim_separators(s: &str) -> String {
    ws_norm(s.trim_matches(|c: char| c.is_whitespace() || "|·•,–—-".contains(c)))
}

fn role_part_ok(s: &str) -> bool {
    (2..=100).contains(&s.chars().count()) && s.chars().any(char::is_alphabetic) && !s.contains('@') && !s.contains("://") && !s.to_lowercase().contains("www.")
}

/// A role's location: "City, Country" ([`is_location`]) or "Remote".
fn is_role_location(seg: &str) -> bool {
    is_location(seg) || seg.eq_ignore_ascii_case("remote")
}

/// Words that make a part read as a job title.
const TITLE_WORDS: &[&str] = &[
    "engineer", "engineering", "developer", "programmer", "designer", "manager", "analyst", "scientist", "architect", "consultant", "lead", "intern", "internship", "director",
    "head", "officer", "specialist", "associate", "assistant", "administrator", "coordinator", "researcher", "founder", "co-founder", "cofounder", "president", "vp", "cto",
    "ceo", "cfo", "coo", "owner", "contractor", "freelancer", "freelance", "editor", "writer", "teacher", "tutor", "instructor", "technician", "accountant", "advisor",
    "adviser", "representative", "executive", "strategist", "marketer", "recruiter", "sre", "devops", "qa", "tester", "trainee", "apprentice", "fellow", "maintainer",
    "contributor", "volunteer", "senior", "junior", "staff", "principal", "chief", "student", "nurse", "clerk", "agent", "supervisor", "operator",
];

/// Words that make a part read as a company.
const COMPANY_WORDS: &[&str] = &[
    "inc", "llc", "ltd", "limited", "gmbh", "ag", "corp", "corporation", "co", "company", "labs", "lab", "laboratories", "technologies", "technology", "systems",
    "solutions", "software", "group", "studio", "studios", "bank", "university", "college", "institute", "agency", "partners", "associates", "holdings", "ventures",
    "foundation", "plc", "pvt", "sa", "sas", "bv", "llp", "consulting", "networks", "media", "games", "analytics", "digital", "capital", "industries", "interactive",
    "international", "global", "retail", "hospital", "school", "ministry", "council",
];

fn reads_as(s: &str, list: &[&str]) -> bool {
    s.split(|c: char| c.is_whitespace() || ",()/&".contains(c))
        .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase())
        .any(|w| list.contains(&w.as_str()))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Order {
    TitleFirst,
    CompanyFirst,
}

/// Which of two parts is the title, when their words say so.
fn order_of(a: &str, b: &str) -> Option<Order> {
    let (ta, ca, tb, cb) = (reads_as(a, TITLE_WORDS), reads_as(a, COMPANY_WORDS), reads_as(b, TITLE_WORDS), reads_as(b, COMPANY_WORDS));
    // A title word wins over a company word in the same part ("Software Engineer", "Systems Analyst").
    let title_first = usize::from(ta) + usize::from(cb && !tb);
    let company_first = usize::from(tb) + usize::from(ca && !ta);
    match title_first.cmp(&company_first) {
        std::cmp::Ordering::Greater => Some(Order::TitleFirst),
        std::cmp::Ordering::Less => Some(Order::CompanyFirst),
        std::cmp::Ordering::Equal => None,
    }
}

/// `s` without a trailing ", City, Country", and that location.
fn strip_location(s: &str) -> (String, Option<String>) {
    let cuts: Vec<usize> = s.match_indices(", ").map(|(i, _)| i).collect();
    for i in cuts.into_iter().rev() {
        let tail = &s[i + 2..];
        if is_role_location(tail) && !reads_as(tail, COMPANY_WORDS) && !reads_as(tail, TITLE_WORDS) && !trim_separators(&s[..i]).is_empty() {
            return (trim_separators(&s[..i]), Some(tail.to_string()));
        }
    }
    (s.to_string(), None)
}

/// One part that holds both names: "Title at Company" (that order for sure), or two names split
/// on a spaced dash or ", ".
fn split_pair(s: &str) -> (Vec<String>, bool) {
    if let Some((a, b)) = s.split_once(" at ") {
        return (vec![trim_separators(a), trim_separators(b)], true);
    }
    let sep = [" — ", " – ", " - ", ", "].into_iter().find(|sep| s.contains(sep));
    match sep {
        Some(sep) => {
            let mut parts: Vec<String> = vec![];
            for p in s.split(sep).map(trim_separators).filter(|p| !p.is_empty()) {
                // "Acme, Inc." is one company: a legal suffix stays with the name before it.
                match parts.last_mut() {
                    Some(prev) if sep == ", " && is_company_suffix(&p) => *prev = format!("{prev}, {p}"),
                    _ => parts.push(p),
                }
            }
            (parts, false)
        }
        None => (vec![s.to_string()], false),
    }
}

/// "Inc.", "LLC", "Ltd" ...: a part that is only a company's legal suffix.
fn is_company_suffix(p: &str) -> bool {
    const SUFFIXES: [&str; 14] = ["inc", "llc", "ltd", "co", "corp", "gmbh", "plc", "llp", "pvt", "sa", "ag", "bv", "limited", "pty"];
    SUFFIXES.contains(&p.trim_end_matches('.').to_lowercase().as_str())
}

/// What [`roles`] found besides the proposals.
#[derive(Default)]
struct RolesFound {
    /// Roles proposed with a guess at which name is the title.
    flagged: usize,
    /// Roles with no title or company: left out.
    nameless: usize,
    /// Those roles and their bullets.
    dropped: usize,
}

/// One role's heading as read: its lines (positions in the section), dates, names and location.
struct RoleHead {
    lines: Vec<usize>,
    dates: String,
    names: Vec<String>,
    location: String,
    /// "Title at Company": the order is certain.
    at: bool,
    body: Vec<usize>,
}

/// Roles and their bullets in the Experience section. A role is anchored on its dates line; its
/// heading is the lines around it with its title, company and location: on the dates line
/// ("Title, Company | Dates"), above it ("Company" over "Title | Dates"), below it, or all three
/// (pdftotext's "Title / Dates / Company / Location", blank lines between). Which name is the
/// title comes from their words; when they don't say, the order the other roles use is the guess
/// and the role is flagged. A role with no name at all is left out and counted.
fn roles(raw: &[&str], norm: &[String], exp: &[usize], found: &mut Vec<Found>) -> RolesFound {
    let line = |k: usize| norm[exp[k]].as_str();
    // A dates line: its dates, and around them no more than a heading's words (not a sentence).
    let is_anchor = |k: usize| {
        let l = line(k);
        let Some(m) = range_re().find(l) else { return false };
        let rest = format!("{} {}", &l[..m.start()], &l[m.end()..]);
        bullet_text(l).is_none() && !l.starts_with(char::is_lowercase) && rest.split_whitespace().count() <= 12 && !rest.trim_end().ends_with('.')
    };
    // A line that can be part of a role's heading: short, not a sentence and not a wrapped line.
    let heading_like = |k: usize| {
        let l = line(k);
        !l.is_empty()
            && bullet_text(l).is_none()
            && !is_anchor(k)
            && l.chars().count() <= 80
            && l.split_whitespace().count() <= 10
            && !l.starts_with(char::is_lowercase)
            && !l.ends_with([',', ';', ':'])
            // "Acme Inc." ends with a full stop; a sentence has more words.
            && !(l.ends_with('.') && l.split_whitespace().count() > 4)
    };
    let anchors: Vec<usize> = (0..exp.len()).filter(|k| is_anchor(*k)).collect();
    // The names and location in heading lines (the dates cut out of the dates line). The location
    // is the last part that reads as one ("Lisbon, Portugal", "Remote") and not as a title or a
    // company, when another part is left for the names.
    let parse = |ks: &[usize], anchor: usize, dates: &str| -> (Vec<String>, String) {
        let mut parts: Vec<String> = vec![];
        for &k in ks {
            // The dates are cut out of the line as written (they may hold 3+ spaces) before it is split.
            let written = match (k == anchor && !dates.is_empty()).then(|| range_re().find(raw[exp[k]])).flatten() {
                Some(m) => format!("{}   {}", &raw[exp[k]][..m.start()], &raw[exp[k]][m.end()..]),
                None => raw[exp[k]].to_string(),
            };
            parts.extend(segments(&written).iter().map(|p| trim_separators(p)).filter(|p| !p.is_empty()));
        }
        let place = |p: &String| is_role_location(p) && !reads_as(p, TITLE_WORDS) && !reads_as(p, COMPANY_WORDS);
        let location = match parts.iter().rposition(place) {
            Some(i) if parts.len() > 1 || parts[i].eq_ignore_ascii_case("remote") => parts.remove(i),
            _ => String::new(),
        };
        (parts, location)
    };
    // How many names the parts hold ("Title, Company" in one part is two).
    let name_count = |names: &[String]| if names.len() == 1 { split_pair(&names[0]).0.len() } else { names.len() };
    // How many lines above its dates the first role's heading has: the layout the roles share.
    let above = anchors.first().map_or(0, |&a| (0..a).rev().filter(|k| !line(*k).is_empty()).take_while(|k| heading_like(*k)).take(2).count());

    // The lines above each role's dates.
    let mut befores: Vec<Vec<usize>> = vec![];
    for (j, &a) in anchors.iter().enumerate() {
        let dates = range_re().find(raw[exp[a]]).map(|m| ws_norm(m.as_str())).unwrap_or_default();
        let floor = if j == 0 { 0 } else { anchors[j - 1] + 1 };
        let mut before: Vec<usize> = vec![];
        let mut k = a;
        while before.len() < above && k > floor {
            k -= 1;
            if line(k).is_empty() {
                continue;
            }
            let lines: Vec<usize> = std::iter::once(a).chain(before.iter().copied()).collect();
            if !heading_like(k) || name_count(&parse(&lines, a, &dates).0) >= 2 {
                break;
            }
            before.insert(0, k);
        }
        befores.push(before);
    }
    // Then the lines below them, up to the next role's heading or a bullet.
    let mut heads: Vec<RoleHead> = vec![];
    for (j, &a) in anchors.iter().enumerate() {
        let dates = range_re().find(raw[exp[a]]).map(|m| ws_norm(m.as_str())).unwrap_or_default();
        let bound = anchors.get(j + 1).map_or(exp.len(), |&next| befores[j + 1].first().copied().unwrap_or(next));
        let mut lines: Vec<usize> = befores[j].iter().copied().chain([a]).collect();
        let mut k = a + 1;
        while k < bound && lines.len() < befores[j].len() + 4 {
            if line(k).is_empty() {
                k += 1;
                continue;
            }
            if !heading_like(k) {
                break;
            }
            let (names, location) = parse(&lines, a, &dates);
            let only_location = segments(raw[exp[k]]).iter().all(|s| is_role_location(&trim_separators(s)));
            if !(only_location && location.is_empty() || !only_location && name_count(&names) < 2) {
                break;
            }
            lines.push(k);
            k += 1;
        }
        let (mut names, mut location) = parse(&lines, a, &dates);
        let mut at = false;
        if names.len() == 1 {
            // "Title, Company, City, ST" in one part: the place comes off first, when two names are left.
            if location.is_empty() {
                if let (rest, Some(loc)) = strip_location(&names[0]) {
                    if split_pair(&rest).0.len() >= 2 {
                        (names[0], location) = (rest, loc);
                    }
                }
            }
            let (pieces, is_at) = split_pair(&names[0]);
            (names, at) = (pieces, is_at);
        }
        if location.is_empty() {
            for n in names.iter_mut() {
                if let (rest, Some(loc)) = strip_location(n) {
                    *n = rest;
                    location = loc;
                    break;
                }
            }
        }
        names.retain(|n| role_part_ok(n));
        let start = lines.last().map_or(a, |l| *l) + 1;
        heads.push(RoleHead { lines, dates, names, location, at, body: (start..bound.max(start)).collect() });
    }

    // The order the confident roles use is the guess for the others.
    let orders: Vec<Order> = heads.iter().filter(|h| h.names.len() >= 2).filter_map(|h| if h.at { Some(Order::TitleFirst) } else { order_of(&h.names[0], &h.names[1]) }).collect();
    let company_first = orders.iter().filter(|o| **o == Order::CompanyFirst).count();
    let guess = if company_first * 2 > orders.len() { Order::CompanyFirst } else { Order::TitleFirst };

    let mut out = RolesFound::default();
    for h in heads {
        let bullets = role_bullets(norm, &h.body.iter().map(|k| exp[*k]).collect::<Vec<_>>());
        let (title, company, sure) = match h.names.as_slice() {
            [] => {
                out.nameless += 1;
                out.dropped += 1 + bullets.len();
                continue;
            }
            [only] => (only.clone(), String::new(), false),
            [a, b, ..] => {
                let order = if h.at { Some(Order::TitleFirst) } else { order_of(a, b) };
                match order.unwrap_or(guess) {
                    Order::TitleFirst => (a.clone(), b.clone(), order.is_some()),
                    Order::CompanyFirst => (b.clone(), a.clone(), order.is_some()),
                }
            }
        };
        if !sure {
            out.flagged += 1;
        }
        let source = h.lines.iter().map(|k| line(*k)).collect::<Vec<_>>().join(" ");
        let role_at = found.len();
        let mut role = Found::new(Section::Roles, "role", source.clone(), Some(Fields::Role { title, company, dates: h.dates, location: h.location }), source);
        role.check = (!sure).then_some(CHECK_TITLE_OR_COMPANY);
        found.push(role);
        for (text, source) in bullets {
            found.push(Found { parent: Some(role_at), ..Found::new(Section::Roles, "bullet", text, None, source) });
        }
    }
    out
}

/// A role's bullets from the lines after its heading: each bullet with the lines it wraps onto
/// (after a blank line, as at a page break, only a line that starts in lower case continues it);
/// without bullet signs, each line of 20 characters or more.
fn role_bullets(norm: &[String], region: &[usize]) -> Vec<(String, String)> {
    let signed = region.iter().any(|i| bullet_text(&norm[*i]).is_some());
    let mut bullets: Vec<(String, String)> = vec![];
    if signed {
        let (mut cur, mut gap): (Option<(String, String)>, bool) = (None, false);
        for i in region {
            let n = &norm[*i];
            if n.is_empty() {
                gap = true;
                continue;
            }
            if let Some(t) = bullet_text(n) {
                bullets.extend(cur.take());
                cur = Some((t.to_string(), n.clone()));
            } else if gap && !n.starts_with(char::is_lowercase) {
                bullets.extend(cur.take());
            } else if let Some((t, src)) = cur.as_mut() {
                t.push(' ');
                t.push_str(n);
                src.push(' ');
                src.push_str(n);
            }
            gap = false;
        }
        bullets.extend(cur);
    } else {
        bullets.extend(region.iter().map(|i| &norm[*i]).filter(|n| n.chars().count() >= 20).map(|n| (n.clone(), n.clone())));
    }
    bullets.retain(|(t, _)| (3..=500).contains(&t.chars().count()));
    bullets
}

/// A project's link as written: `https://...` or a bare link with `www.`, a path, or a host of
/// three parts or more ("Next.js" and "socket.io" are not links). `http://` links are not taken.
fn project_link(seg: &str) -> Option<String> {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let s = seg.trim_start_matches('(').trim_end_matches([')', '.', ',', ';']);
    let m = re(&R, r"^(?:https://)?(?:www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:/[^\s()|]*)?$").is_match(s);
    let bare = s.strip_prefix("https://").unwrap_or(s);
    let host = bare.split('/').next().unwrap_or_default();
    // A real-looking host: lower case, its last part 2-24 letters and not a file or language
    // suffix ("Node.js/Express", "ASP.NET/Core" and "v1.2.3" are not links).
    const TECH: [&str; 19] = ["js", "ts", "jsx", "tsx", "py", "rs", "go", "rb", "kt", "java", "swift", "css", "html", "json", "md", "sh", "yml", "yaml", "toml"];
    let tld = host.rsplit('.').next().unwrap_or_default();
    let real = !host.chars().any(char::is_uppercase) && (2..=24).contains(&tld.len()) && tld.chars().all(|c| c.is_ascii_lowercase()) && !TECH.contains(&tld);
    let explicit = s.starts_with("https://") || bare.starts_with("www.");
    (m && (explicit || real && (bare.contains('/') || host.matches('.').count() >= 2))).then(|| s.to_string())
}

/// A single date for a project: "2023", "Mar 2023", "03/2023".
fn single_date(seg: &str) -> bool {
    static R: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    re(&R, &format!(r"^(?:{MONTH}\.?\s+|\d{{1,2}}/)?(?:19|20)\d{{2}}$")).is_match(seg)
}

/// Projects (left-1 part 2): each project is a heading line ("Name | Stack | Dates", "Name |
/// link | 2023", at most one more line under it for the stack, link or dates) followed by its
/// bullets (wrapped lines joined as for roles; without bullet signs, a sentence under the heading
/// is its bullet). A new project starts at a line with segments, dates or a link, or after a
/// blank line. The name is the first segment left after the dates and the link are taken out;
/// the stack the next one. A heading with no bullet under it is not a project.
fn projects(raw: &[&str], norm: &[String], lines: &[usize], found: &mut Vec<Found>) {
    struct P {
        head: Vec<usize>,
        bullets: Vec<(String, String)>,
    }
    let signed = lines.iter().any(|i| bullet_text(&norm[*i]).is_some());
    let strong = |i: usize| {
        let n = &norm[i];
        !n.starts_with(char::is_lowercase) && (segments(raw[i]).len() >= 2 || range_re().is_match(n) || segments(raw[i]).iter().any(|s| project_link(s).is_some()))
    };
    let sentence = |n: &str| n.ends_with('.') || n.split_whitespace().count() > 10 || n.chars().count() > 80;
    let mut ps: Vec<P> = vec![];
    let mut gap = false;
    for &i in lines {
        let n = &norm[i];
        if n.is_empty() {
            gap = true;
            continue;
        }
        if let Some(t) = bullet_text(n) {
            if let Some(p) = ps.last_mut() {
                p.bullets.push((t.to_string(), n.clone()));
            }
        } else {
            let lower = n.starts_with(char::is_lowercase);
            match ps.last_mut() {
                Some(p) if !(strong(i) || gap && !lower) => {
                    if let (true, Some((t, src))) = (signed || lower, p.bullets.last_mut()) {
                        // A wrapped line of the last bullet.
                        t.push(' ');
                        t.push_str(n);
                        src.push(' ');
                        src.push_str(n);
                    } else if p.bullets.is_empty() && p.head.len() < 2 && !sentence(n) {
                        p.head.push(i);
                    } else if !signed {
                        p.bullets.push((n.clone(), n.clone()));
                    }
                }
                _ if !lower => ps.push(P { head: vec![i], bullets: vec![] }),
                _ => {}
            }
        }
        gap = false;
    }
    for p in ps {
        if p.bullets.is_empty() {
            continue;
        }
        let (mut dates, mut link) = (String::new(), String::new());
        let mut rest: Vec<String> = vec![];
        for &i in &p.head {
            let written = match range_re().find(raw[i]) {
                Some(m) if dates.is_empty() => {
                    dates = ws_norm(m.as_str());
                    format!("{}   {}", &raw[i][..m.start()], &raw[i][m.end()..])
                }
                _ => raw[i].to_string(),
            };
            for seg in segments(&written).iter().map(|s| trim_separators(s)).filter(|s| !s.is_empty()) {
                if let (true, Some(l)) = (link.is_empty(), project_link(&seg)) {
                    link = l;
                } else if dates.is_empty() && single_date(&seg) {
                    dates = seg;
                } else if seg.starts_with("http://") {
                    // Never proposed (as for links).
                } else {
                    rest.push(seg);
                }
            }
        }
        // "Name (link)" in one segment.
        if link.is_empty() {
            if let Some(first) = rest.first_mut() {
                if let Some((name, tail)) = first.split_once(" (") {
                    if let Some(l) = project_link(tail.trim_end_matches(')')) {
                        link = l;
                        *first = name.trim().to_string();
                    }
                }
            }
        }
        let mut rest = rest.into_iter();
        let Some(name) = rest.next().filter(|n| role_part_ok(n)) else { continue };
        let stack = rest.next().filter(|s| s.chars().count() <= 100).unwrap_or_default();
        let source = p.head.iter().map(|i| norm[*i].as_str()).collect::<Vec<_>>().join(" ");
        let at = found.len();
        found.push(Found::new(Section::Projects, "project", source.clone(), Some(Fields::Project { name, stack, dates, link }), source));
        for (text, source) in p.bullets.into_iter().filter(|(t, _)| (3..=500).contains(&t.chars().count())) {
            found.push(Found { parent: Some(at), ..Found::new(Section::Projects, "bullet", text, None, source) });
        }
    }
}

/// Certifications: one per line (a bullet sign taken off), a line starting in lower case joined
/// to the one before.
fn certifications(norm: &[String], lines: &[usize], found: &mut Vec<Found>) {
    let mut certs: Vec<String> = vec![];
    for &i in lines {
        let n = &norm[i];
        if n.is_empty() {
            continue;
        }
        match certs.last_mut() {
            Some(last) if n.starts_with(char::is_lowercase) => {
                last.push(' ');
                last.push_str(n);
            }
            _ => certs.push(bullet_text(n).unwrap_or(n).to_string()),
        }
    }
    for c in certs.into_iter().filter(|c| (2..=200).contains(&c.chars().count())) {
        found.push(Found::new(Section::Certifications, "certification", c.clone(), None, c));
    }
}

/// Education entries, anchored on a line with a year like roles: the lines above it (as many as
/// the first entry has, at most 2) and below it (up to the next entry, at most 3), blank lines
/// between them allowed.
fn education(raw: &[&str], norm: &[String], edu: &[usize], found: &mut Vec<Found>) {
    static YEAR_RANGE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static YEAR: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    const SCHOOL: [&str; 6] = ["University", "College", "Institute", "School", "Academy", "Polytechnic"];
    const DEGREE: [&str; 21] = [
        "Bachelor", "Master", "B.S.", "B.Sc", "BSc", "B.A.", "BA", "B.Tech", "B.E.", "M.S.", "M.Sc", "MSc", "M.A.", "MBA", "M.Tech", "Ph.D", "PhD", "Doctor", "Diploma", "Associate",
        "Certificate",
    ];
    let line = |k: usize| norm[edu[k]].as_str();
    let is_anchor = |k: usize| !line(k).is_empty() && bullet_text(line(k)).is_none() && has_year(line(k));
    let plain = |k: usize| !line(k).is_empty() && bullet_text(line(k)).is_none() && !is_anchor(k);
    let anchors: Vec<usize> = (0..edu.len()).filter(|k| is_anchor(*k)).collect();
    let above = anchors.first().map_or(0, |&a| (0..a).rev().filter(|k| !line(*k).is_empty()).take_while(|k| plain(*k)).take(2).count());
    let mut befores: Vec<Vec<usize>> = vec![];
    for (j, &a) in anchors.iter().enumerate() {
        let floor = if j == 0 { 0 } else { anchors[j - 1] + 1 };
        let (mut before, mut k) = (vec![], a);
        while before.len() < above && k > floor {
            k -= 1;
            if line(k).is_empty() {
                continue;
            }
            if !plain(k) {
                break;
            }
            before.insert(0, k);
        }
        befores.push(before);
    }
    for (j, &a) in anchors.iter().enumerate() {
        let bound = anchors.get(j + 1).map_or(edu.len(), |&next| befores[j + 1].first().copied().unwrap_or(next));
        let mut entry: Vec<usize> = befores[j].iter().copied().chain([a]).collect();
        let (mut k, mut below) = (a + 1, 0);
        while k < bound && below < 3 {
            if !line(k).is_empty() {
                if !plain(k) {
                    break;
                }
                entry.push(k);
                below += 1;
            }
            k += 1;
        }
        let joined = entry.iter().map(|k| line(*k)).collect::<Vec<_>>().join(" ");
        let segs: Vec<String> = entry.iter().flat_map(|k| segments(raw[edu[*k]])).collect();
        let school = segs.iter().find(|s| SCHOOL.iter().any(|k| s.contains(k))).cloned();
        let degree = segs.iter().find(|s| DEGREE.iter().any(|k| has_word(s, k))).cloned();
        let dates = range_re()
            .find(&joined)
            .or_else(|| re(&YEAR_RANGE, r"\b(?:19|20)\d{2}\s*[–-]\s*(?:19|20)\d{2}\b").find(&joined))
            .or_else(|| re(&YEAR, r"\b(?:19|20)\d{2}\b").find(&joined))
            .map(|m| m.as_str().to_string());
        let (Some(school), Some(degree), Some(dates)) = (school, degree, dates) else { continue };
        let location = segs.iter().find(|s| is_location(s) && **s != school && **s != degree).cloned().unwrap_or_default();
        found.push(Found::new(Section::Education, "entry", joined.clone(), Some(Fields::Entry { school, degree, dates, location }), joined));
    }
}

/// Items split on `,` `;` `|` `•` `·`, but not inside brackets ("accessibility (a11y, WCAG)").
fn split_items(s: &str) -> Vec<String> {
    let (mut out, mut cur, mut depth) = (vec![], String::new(), 0i32);
    for c in s.chars() {
        match c {
            '(' | '[' => {
                depth += 1;
                cur.push(c);
            }
            ')' | ']' => {
                depth -= 1;
                cur.push(c);
            }
            ',' | ';' | '|' | '•' | '·' if depth <= 0 => out.push(std::mem::take(&mut cur)),
            _ => cur.push(c),
        }
    }
    out.push(cur);
    if depth != 0 {
        // Unbalanced brackets: split everywhere.
        return s.split([',', ';', '|', '•', '·']).map(str::to_string).collect();
    }
    out
}

/// Skills groups: `Category: a, b` lines (with the lines they wrap onto: a line without its own
/// `Label:` right after one, or one starting with "("), and runs of lines without a label under
/// the heading.
fn skill_groups(norm: &[String], heading_text: &str, lines: &[usize], found: &mut Vec<Found>) {
    let items_of = |s: &str| -> Vec<String> { split_items(s).iter().map(|i| ws_norm(i)).filter(|i| (1..=60).contains(&i.chars().count())).take(40).collect() };
    let label_of = |line: &str| -> Option<(String, String)> {
        if line.starts_with('(') || line.starts_with(char::is_lowercase) {
            return None;
        }
        line.split_once(':').filter(|(c, r)| (2..=40).contains(&c.trim().chars().count()) && !r.trim().is_empty()).map(|(c, r)| (ws_norm(c), r.to_string()))
    };
    let mut push = |category: String, items: Vec<String>, value: String| {
        if (2..=40).contains(&category.chars().count()) && !items.is_empty() {
            found.push(Found::new(Section::Skills, "group", value.clone(), Some(Fields::Group { category, items }), value));
        }
    };
    // A labelled group still taking wrapped lines: (category, its items text, its lines as written).
    let mut group: Option<(String, String, String)> = None;
    let mut run: Vec<usize> = vec![];
    let flush_group = |group: &mut Option<(String, String, String)>, push: &mut dyn FnMut(String, Vec<String>, String)| {
        if let Some((cat, items, value)) = group.take() {
            push(cat, items_of(&items), value);
        }
    };
    let flush_run = |run: &mut Vec<usize>, push: &mut dyn FnMut(String, Vec<String>, String)| {
        if run.is_empty() {
            return;
        }
        let first = bullet_text(&norm[run[0]]).unwrap_or(&norm[run[0]]).to_string();
        let value = std::iter::once(first).chain(run[1..].iter().map(|i| norm[*i].clone())).collect::<Vec<_>>().join(" ");
        let items = run.iter().flat_map(|i| items_of(bullet_text(&norm[*i]).unwrap_or(&norm[*i]))).take(40).collect();
        push(heading_text.to_string(), items, value);
        run.clear();
    };
    for &i in lines {
        let n = &norm[i];
        let signed = bullet_text(n).is_some();
        let line = bullet_text(n).unwrap_or(n);
        if n.is_empty() {
            flush_group(&mut group, &mut push);
            flush_run(&mut run, &mut push);
        } else if let Some((cat, rest)) = label_of(line) {
            flush_group(&mut group, &mut push);
            flush_run(&mut run, &mut push);
            group = Some((cat, rest, line.to_string()));
        } else if let (Some((_, items, value)), false) = (group.as_mut(), signed) {
            items.push(' ');
            items.push_str(line);
            value.push(' ');
            value.push_str(line);
        } else {
            flush_group(&mut group, &mut push);
            run.push(i);
        }
    }
    flush_group(&mut group, &mut push);
    flush_run(&mut run, &mut push);
}

/// The D11 filter, used when proposing and again when applying: `value` and every non-derived
/// string in `fields` are verbatim in `text`, pass the central fact guard against it, have no
/// control characters and are at most 500 characters long (a summary: [`MAX_SUMMARY`]).
pub fn passes_filter(c: &Candidate, text: &str, lex: &crate::keywords::Lexicon) -> bool {
    let mut strings: Vec<&str> = vec![&c.value];
    match &c.fields {
        None | Some(Fields::Link { .. }) => {}
        Some(Fields::Role { title, company, dates, location }) => strings.extend([title, company, dates, location].map(String::as_str)),
        Some(Fields::Entry { school, degree, dates, location }) => strings.extend([school, degree, dates, location].map(String::as_str)),
        Some(Fields::Group { category, items }) => {
            if items.is_empty() {
                return false;
            }
            strings.push(category);
            strings.extend(items.iter().map(String::as_str));
        }
        Some(Fields::Project { name, stack, dates, link }) => {
            if name.is_empty() || link.starts_with("http://") {
                return false;
            }
            strings.extend([name, stack, dates, link].map(String::as_str));
        }
    }
    // A link's URL must still be the value (with https:// put in front of a bare one).
    if let Some(Fields::Link { url, label }) = &c.fields {
        let derived = if c.value.starts_with("https://") { c.value.clone() } else { format!("https://{}", c.value) };
        if *url != derived || *label != crate::sources::label_for(url) {
            return false;
        }
    }
    let max = if c.section == Section::Summary { MAX_SUMMARY } else { 500 };
    // The word-for-word rule and the guard read the text as the proposer did.
    let text = normalise_text(text);
    let flat = ws_norm(&text);
    let mut required = strings.into_iter().enumerate().filter(|(i, s)| *i == 0 || !s.is_empty()).map(|(_, s)| s);
    required.all(|s| {
        s.chars().count() <= max && !s.chars().any(char::is_control) && verbatim_in(s, &flat) && crate::assist::text_fact_problem(s, &text, lex).is_none()
    })
}

/// Profile text and a proposed value are equal: whitespace-normalised and case-insensitive, after
/// stripping the profile's markup.
fn same_text(profile_value: &str, value: &str) -> bool {
    ws_norm(&crate::latex::plain(profile_value)).to_lowercase() == ws_norm(value).to_lowercase()
}

/// Each candidate with its status, `current` and default tick against `profile` (D11).
pub fn with_status(candidates: &[Candidate], profile: &crate::profile::Profile) -> Vec<Proposal> {
    use crate::sources::{classify_links, normalise_url, LinkKind};
    let stored = classify_links(&profile.basics.links);
    // Role proposal id -> the equal experience entry, for its bullets.
    let mut same_roles: std::collections::HashMap<&str, usize> = Default::default();
    // Project proposal id -> the equal project, for its bullets.
    let mut same_projects: std::collections::HashMap<&str, usize> = Default::default();
    let certs: Vec<&str> = profile.certifications.as_deref().unwrap_or_default().split(" | ").collect();
    let mut out = Vec::with_capacity(candidates.len());
    for c in candidates {
        let (status, current) = match (&c.section, &c.fields) {
            (Section::Basics, _) => {
                let b = &profile.basics;
                let have = match c.field.as_str() {
                    "name" => Some(b.name.as_str()),
                    "email" => Some(b.email.as_str()),
                    "phone" => Some(b.phone.as_str()),
                    _ => b.location.as_deref(),
                };
                match have.filter(|h| !h.trim().is_empty()) {
                    None => (Status::New, None),
                    Some(h) if same_text(h, &c.value) => (Status::Same, None),
                    Some(h) => (Status::Replaces, Some(h.to_string())),
                }
            }
            (Section::Headline, _) => {
                let have: Vec<&str> = profile.headlines.iter().map(String::as_str).collect();
                stand_in_status(&have, &c.value)
            }
            (Section::Summary, _) => {
                let have: Vec<&str> = profile.summaries.iter().map(|s| s.text.as_str()).collect();
                stand_in_status(&have, &c.value)
            }
            (Section::Links, Some(Fields::Link { url, .. })) => {
                let key = normalise_url(url);
                let kind = LinkKind::parse(&c.field).unwrap_or(LinkKind::Other);
                if profile.basics.links.iter().any(|l| normalise_url(&l.url) == key) {
                    (Status::Same, None)
                } else if let Some(existing) = stored.get(kind).filter(|_| matches!(kind, LinkKind::Linkedin | LinkKind::Github | LinkKind::X)) {
                    (Status::Replaces, Some(existing.url.clone()))
                } else {
                    (Status::New, None)
                }
            }
            (Section::Roles, Some(Fields::Role { title, company, dates, .. })) => {
                match profile.experience.iter().position(|r| same_text(&r.title, title) && same_text(&r.company, company) && same_text(&r.dates, dates)) {
                    Some(at) => {
                        same_roles.insert(c.id.as_str(), at);
                        (Status::Same, None)
                    }
                    None => (Status::New, None),
                }
            }
            (Section::Roles, None) => {
                let role = c.parent.as_deref().and_then(|p| same_roles.get(p)).and_then(|at| profile.experience.get(*at));
                match role {
                    Some(r) if r.bullets.iter().any(|b| same_text(&b.text, &c.value)) => (Status::Same, None),
                    _ => (Status::New, None),
                }
            }
            (Section::Projects, Some(Fields::Project { name, .. })) => match profile.projects.iter().position(|p| same_text(&p.name, name)) {
                Some(at) => {
                    same_projects.insert(c.id.as_str(), at);
                    (Status::Same, None)
                }
                None => (Status::New, None),
            },
            (Section::Projects, None) => {
                let project = c.parent.as_deref().and_then(|p| same_projects.get(p)).and_then(|at| profile.projects.get(*at));
                match project {
                    Some(p) if p.bullets.iter().any(|b| same_text(b, &c.value)) => (Status::Same, None),
                    _ => (Status::New, None),
                }
            }
            (Section::Certifications, _) => {
                if certs.iter().any(|have| same_text(have, &c.value)) {
                    (Status::Same, None)
                } else {
                    (Status::New, None)
                }
            }
            (Section::Education, Some(Fields::Entry { school, degree, .. })) => {
                if profile.education.iter().any(|e| same_text(&e.school, school) && same_text(&e.degree, degree)) {
                    (Status::Same, None)
                } else {
                    (Status::New, None)
                }
            }
            (Section::Skills, Some(Fields::Group { category, items })) => match profile.skills.iter().find(|g| same_text(&g.category, category)) {
                Some(g) if items.iter().all(|i| g.items.iter().any(|have| same_text(have, i))) => (Status::Same, None),
                Some(_) => (Status::Merges, None),
                None => (Status::New, None),
            },
            _ => (Status::New, None),
        };
        let default_checked = match c.section {
            Section::Headline | Section::Summary => matches!(status, Status::New | Status::Replaces),
            Section::Basics | Section::Links | Section::Education | Section::Skills | Section::Certifications => matches!(status, Status::New | Status::Merges),
            // User decisions (2026-12-08 projects, 2026-12-09 roles): newly found roles and projects
            // start ticked, with their new bullets, so the default save is valid (each needs a bullet).
            Section::Roles | Section::Projects => matches!(status, Status::New),
        };
        out.push(Proposal { candidate: c.clone(), status, current, default_checked });
    }
    out
}

/// A headline's or summary's status against the profile's list: already there; replacing the
/// blank profile's stand-in when that is all the list holds; else added.
fn stand_in_status(have: &[&str], value: &str) -> (Status, Option<String>) {
    if have.iter().any(|h| same_text(h, value)) {
        (Status::Same, None)
    } else if !have.is_empty() && have.iter().all(|h| is_stand_in(h)) {
        (Status::Replaces, Some(have[0].to_string()))
    } else {
        (Status::New, None)
    }
}

/// The candidates with the roles in `swapped` (ids) given with their title and company swapped:
/// the user's answer to "Check: is this the title or the company?". An id not in `candidates` is
/// `Err((id, false))`; one that is not a role, or whose title or company is empty, `Err((id, true))`.
pub fn swap_roles(candidates: &[Candidate], swapped: &[String]) -> Result<Vec<Candidate>, (String, bool)> {
    let mut out = candidates.to_vec();
    let mut seen: Vec<&String> = vec![];
    for id in swapped {
        if seen.contains(&id) {
            continue;
        }
        seen.push(id);
        let c = out.iter_mut().find(|c| c.id == *id).ok_or_else(|| (id.clone(), false))?;
        match c.fields.as_mut() {
            // A swap that would leave the title or the company empty is refused too.
            Some(Fields::Role { title, company, .. }) if c.field == "role" && !title.is_empty() && !company.is_empty() => std::mem::swap(title, company),
            _ => return Err((id.clone(), true)),
        }
    }
    Ok(out)
}
