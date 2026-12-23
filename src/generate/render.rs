//! LaTeX for generated documents: a letter (cover letter) or a sheet (answers, interview prep),
//! with the same packages and settings as the recommendation letters. All text is escaped;
//! unapproved documents carry a DRAFT watermark in the header and footer.

use super::document::DocKind;
use crate::latex::escape;
use crate::profile::Profile;

pub struct RenderInput<'a> {
    pub kind: DocKind,
    pub body: &'a str,
    /// Interview prep: the gaps, printed in their own section (never in the body).
    pub gaps: &'a [String],
    /// "Interview prep: Senior Frontend Engineer at Acme".
    pub title: &'a str,
    pub date: &'a str,
    pub approved: bool,
}

/// One paragraph: a run of "- " lines becomes a list, other lines are kept as lines.
fn paragraph(para: &str) -> String {
    let lines: Vec<&str> = para.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if lines.is_empty() {
        return String::new();
    }
    if lines.iter().all(|l| l.starts_with("- ")) {
        let mut s = "\\begin{itemize}[leftmargin=1.4em, itemsep=2pt]\n".to_string();
        for l in lines {
            s += &format!("  \\item {}\n", escape(l.trim_start_matches("- ")));
        }
        return s + "\\end{itemize}\n\n";
    }
    lines.iter().map(|l| escape(l)).collect::<Vec<_>>().join(" \\\\\n") + "\n\n"
}

/// A sheet item: the "Q:" line as a bold heading, then the answer's lines.
fn item(block: &str) -> String {
    let (q, rest) = block.split_once('\n').unwrap_or((block, ""));
    format!("\\needspace{{4\\baselineskip}}\\textbf{{{}}}\\\\\n{}", escape(q.trim()), paragraph(rest))
}

pub fn render_tex(r: &RenderInput, profile: &Profile) -> String {
    let body = r.body.replace("\r\n", "\n");
    let mut content = String::new();
    for block in body.split("\n\n").map(str::trim).filter(|b| !b.is_empty()) {
        content += &if r.kind != DocKind::CoverLetter && block.starts_with("Q:") { item(block) } else { paragraph(block) };
    }
    if r.kind == DocKind::InterviewPrep && !r.gaps.is_empty() {
        content += "\\section*{Not in your profile}\nPrepare to say so plainly if these come up; never claim them.\n\\begin{itemize}[leftmargin=1.4em, itemsep=2pt]\n";
        for g in r.gaps {
            content += &format!("  \\item {}\n", escape(g));
        }
        content += "\\end{itemize}\n";
    }
    let watermark = if r.approved {
        String::new()
    } else {
        "\\fancyhead[C]{\\small\\bfseries\\color{red!70!black} DRAFT}\n\
\\fancyfoot[C]{\\footnotesize\\color{gray} DRAFT: not approved. Review it and approve it in the HUD before you use it.}\n"
            .to_string()
    };
    let b = &profile.basics;
    let mut contact = vec![escape(&b.email)];
    contact.extend(b.links.iter().map(|l| escape(&l.label)));
    let template = if r.kind == DocKind::CoverLetter { LETTER } else { SHEET };
    let title = escape(r.title);
    let name = escape(&b.name);
    let contact = contact.join(" \\textbar{} ");
    let date = escape(r.date);
    fill(
        template,
        &[
            ("TEXT_LAYER", text_layer()),
            ("PDF_TITLE", &title),
            ("PDF_AUTHOR", &name),
            ("WATERMARK", &watermark),
            ("NAME", &name),
            ("CONTACT", &contact),
            ("DATE", &date),
            ("TITLE", &title),
            ("CONTENT", &content),
        ],
    )
}

/// Cover letter template (`templates/letter.tex`).
const LETTER: &str = include_str!("../../templates/letter.tex");
/// Answers and interview prep sheet template (`templates/sheet.tex`).
const SHEET: &str = include_str!("../../templates/sheet.tex");
/// The resume preamble, whose text-layer block (Unicode-mapped fonts for an extractable PDF
/// text layer) the generated documents share.
const RESUME_PREAMBLE: &str = include_str!("../../templates/preamble.tex");

/// The resume preamble's text-layer block, from `\usepackage{iftex}` to its closing `\fi\fi`.
fn text_layer() -> &'static str {
    let start = RESUME_PREAMBLE.find("\\usepackage{iftex}").expect("templates/preamble.tex loads iftex");
    let len = RESUME_PREAMBLE[start..].find("\\fi\\fi").expect("templates/preamble.tex closes its font block") + "\\fi\\fi".len();
    &RESUME_PREAMBLE[start..start + len]
}

/// Fills `@@KEY@@` placeholders in one pass over the template, so text inserted for one
/// placeholder (escaped user text) is never scanned for another.
fn fill(template: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len() + 4096);
    let mut rest = template;
    while let Some(i) = rest.find("@@") {
        out.push_str(&rest[..i]);
        let after = &rest[i + 2..];
        match after.find("@@").map(|j| (&after[..j], j)).and_then(|(key, j)| values.iter().find(|(k, _)| *k == key).map(|(_, v)| (v, j))) {
            Some((v, j)) => {
                out.push_str(v);
                rest = &after[j + 2..];
            }
            None => {
                out.push_str("@@");
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}
