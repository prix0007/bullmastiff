//! Reads a built resume back: is everything the build printed really in the PDF's text, and in
//! order? The keyword check (`Report::verified_pct`) only looks for the JD's terms; this one looks
//! for the contact details, headings, dates, summary, skills and every bullet.
//!
//! A character the font lacks is the usual cause: LaTeX leaves it out and still reports success.

use serde::{Deserialize, Serialize};

/// What a printed piece is, which decides how it is looked for and what losing it means.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Name, phone or email: a resume without one is not saved.
    Contact,
    /// Dates, company, location: set in columns, which a PDF reader may move further down the text,
    /// so each must be there once but its place isn't judged.
    Detail,
    /// Everything else, checked in order.
    Body,
}

/// One printed piece (`tailor::Ctx::printed`): how a message names it, and its plain text.
#[derive(Clone, Debug)]
pub struct Printed {
    pub kind: Kind,
    pub label: String,
    pub text: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// The PDF could not be read back.
    #[default]
    NotVerified,
    /// Something is missing or out of order.
    Problems,
    Passed,
}

/// The result stored in the build's report. Contact values are never in it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct PdfCheck {
    pub status: Status,
    /// Printed pieces the PDF's text lacks.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub missing: Vec<String>,
    /// Printed pieces that read back in another place (listed only when nothing is missing).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub out_of_order: Vec<String>,
    /// Why the PDF could not be read, for `not_verified`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

impl PdfCheck {
    pub fn not_verified(reason: String) -> Self {
        PdfCheck { reason: Some(reason), ..Default::default() }
    }

    /// The lines for the build log and the text report.
    pub fn lines(&self) -> Vec<String> {
        match self.status {
            Status::Passed => vec!["PDF check: everything on the resume reads back from the PDF, in order.".into()],
            Status::NotVerified => vec![format!("NOT VERIFIED: the PDF was not read back ({}). Look it over before you send it.", self.reason.as_deref().unwrap_or("unknown reason"))],
            Status::Problems => {
                let missing = self.missing.iter().map(|m| format!("WARNING: missing or garbled in the PDF: {m}"));
                missing.chain(self.out_of_order.iter().map(|m| format!("WARNING: out of order in the PDF: {m}"))).collect()
            }
        }
    }
}

/// Text as both sides are compared: compatibility forms and ligatures folded, one kind of quote and
/// dash (TeX turns `--` into an en dash and `'` into a curly one), lower case (small capitals), and
/// a line break the same as a space. No space is kept beside `-` or `/`, where a line may break.
fn fold(s: &str) -> String {
    let nfkc = icu_normalizer::ComposingNormalizerBorrowed::new_nfkc().normalize(s);
    let mut out = String::with_capacity(nfkc.len());
    let mut space = false;
    for c in nfkc.chars() {
        let c = match c {
            // Pdfium's mark for a hyphen at the end of a line.
            '\u{2}' | '\u{fffe}' => '-',
            '\u{2010}'..='\u{2015}' | '\u{2212}' => '-',
            '\u{2018}' | '\u{2019}' | '\u{201b}' | '`' => '\'',
            '\u{2223}' => '|',
            c => c,
        };
        if c.is_whitespace() {
            space = true;
            continue;
        }
        if c.is_control() || crate::ai::assist::is_format_char(c) {
            continue;
        }
        if c == '-' && out.ends_with('-') {
            space = false;
            continue;
        }
        if space && !out.is_empty() && !matches!(c, '-' | '/') && !out.ends_with(['-', '/']) {
            out.push(' ');
        }
        space = false;
        match c {
            '"' | '\u{201c}' | '\u{201d}' => out.push_str("''"),
            c => out.extend(c.to_lowercase()),
        }
    }
    out
}

/// Where `needle` stands as whole words in `text[from..]`.
fn find(text: &str, needle: &str, from: usize) -> Option<usize> {
    let word = |c: Option<char>| c.is_some_and(char::is_alphanumeric);
    let (first, last) = (word(needle.chars().next()), word(needle.chars().next_back()));
    let hay = text.get(from..)?;
    hay.match_indices(needle).map(|(i, _)| from + i).find(|&i| {
        let end = i + needle.len();
        !(first && word(text[..i].chars().next_back())) && !(last && word(text[end..].chars().next()))
    })
}

/// Look for every printed piece in the PDF's text.
pub fn check(printed: &[Printed], pdf_text: &str) -> PdfCheck {
    let mut text = fold(pdf_text);
    let items: Vec<(&Printed, String)> = printed.iter().map(|p| (p, fold(&p.text))).filter(|(_, t)| !t.is_empty()).collect();
    let (mut lost, mut out_of_order) = (vec![], vec![]);
    let mut spans = vec![];
    let mut cursor = 0;
    for (n, (p, t)) in items.iter().enumerate().filter(|(_, (p, _))| p.kind != Kind::Detail) {
        if let Some(at) = find(&text, t, cursor) {
            cursor = at + t.len();
            spans.push(at..cursor);
        } else if let Some(at) = find(&text, t, 0) {
            out_of_order.push(p.label.clone());
            spans.push(at..at + t.len());
        } else {
            lost.push(n);
        }
    }
    // A detail is looked for once in what no other piece accounts for, so a company named in a
    // bullet, or the same city in the next role, doesn't stand in for a lost one. The longest go
    // first: "2021" must not use up "2021 - 2022".
    let blank = |text: &mut String, r: std::ops::Range<usize>| text.replace_range(r.clone(), &"\0".repeat(r.len()));
    spans.into_iter().for_each(|r| blank(&mut text, r));
    let mut details: Vec<usize> = (0..items.len()).filter(|&n| items[n].0.kind == Kind::Detail).collect();
    details.sort_by_key(|&n| std::cmp::Reverse(items[n].1.len()));
    for n in details {
        let t = &items[n].1;
        match find(&text, t, 0) {
            Some(at) => blank(&mut text, at..at + t.len()),
            None => lost.push(n),
        }
    }
    lost.sort_unstable();
    let missing: Vec<String> = lost.into_iter().map(|n| items[n].0.label.clone()).collect();
    if !missing.is_empty() {
        // Around a lost line the order can't be judged.
        out_of_order.clear();
    }
    let status = if missing.is_empty() && out_of_order.is_empty() { Status::Passed } else { Status::Problems };
    PdfCheck { status, missing, out_of_order, reason: None }
}

/// The contact details the PDF's text lacks, as their labels.
pub fn lost_contact(printed: &[Printed], check: &PdfCheck) -> Vec<String> {
    printed.iter().filter(|p| p.kind == Kind::Contact && check.missing.contains(&p.label)).map(|p| p.label.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(kind: Kind, label: &str, text: &str) -> Printed {
        Printed { kind, label: label.into(), text: text.into() }
    }

    fn resume() -> Vec<Printed> {
        vec![
            p(Kind::Contact, "your name", "José Sample"),
            p(Kind::Contact, "your phone number", "+1 555-0100"),
            p(Kind::Body, "role A", "Data Analyst"),
            p(Kind::Detail, "dates A", "Jan 2023 -- Present"),
            p(Kind::Detail, "place A", "Springfield"),
            p(Kind::Body, "bullet A", "Cut the \"refresh\" time from 40 to 12 minutes, end-to-end"),
            p(Kind::Body, "role B", "Data Analyst"),
            p(Kind::Detail, "dates B", "2021 - 2022"),
            p(Kind::Detail, "place B", "Springfield"),
            p(Kind::Body, "bullet B", "Defined efficient models"),
        ]
    }

    const GOOD: &str = "Jose\u{301} Sample\n+1 555-\n0100 | x\nData Analyst\n\nJan 2023 – Present\nSpringfield\n• Cut the “refresh” time from\n40 to 12 minutes, end-to-\nend\n\u{c}Data Analyst\n2021 – 2022\nSpringfield\n• Deﬁned eﬃcient models\n\u{c}";

    #[test]
    fn a_resume_that_reads_back_passes_across_line_page_and_typography_changes() {
        assert_eq!(check(&resume(), GOOD), PdfCheck { status: Status::Passed, ..Default::default() });
    }

    #[test]
    fn a_lost_piece_is_named_even_when_another_entry_prints_the_same_text() {
        let text = GOOD.replacen("Springfield\n", "", 1);
        assert_eq!(check(&resume(), &text).missing, ["place B"]);
        // Nor does a bullet that names it.
        let mut items = resume();
        items.push(p(Kind::Body, "bullet C", "Moved the Springfield office"));
        let text = format!("{}• Moved the Springfield office\n", GOOD.replacen("Springfield\n", "", 1));
        assert_eq!(check(&items, &text).missing, ["place B"]);
        let text = GOOD.replace("12 minutes", "1 minutes");
        assert_eq!(check(&resume(), &text).missing, ["bullet A"]);
    }

    #[test]
    fn a_column_the_reader_moved_further_down_is_not_a_problem() {
        let text = GOOD.replacen("Springfield\n", "", 1).replacen("Springfield", "Springfield\n\nSpringfield", 1);
        assert_eq!(check(&resume(), &text).status, Status::Passed);
    }

    #[test]
    fn glued_words_and_a_digit_too_many_are_not_a_match() {
        assert_eq!(check(&resume(), &GOOD.replace("0100", "01005")).missing, ["your phone number"]);
        assert_eq!(check(&resume(), &GOOD.replace("eﬃcient models", "eﬃcientmodels")).missing, ["bullet B"]);
    }

    #[test]
    fn a_moved_piece_is_out_of_order() {
        let items = [p(Kind::Body, "one", "First line"), p(Kind::Body, "two", "Second line")];
        let c = check(&items, "Second line\nFirst line\n");
        assert_eq!((c.status, c.missing.len(), c.out_of_order), (Status::Problems, 0, vec!["two".to_string()]));
    }

    #[test]
    fn only_lost_name_phone_or_email_count_as_contact() {
        let c = check(&resume(), &GOOD.replace("555", "").replace("Present", ""));
        assert_eq!(c.missing, ["your phone number", "dates A"]);
        assert_eq!(lost_contact(&resume(), &c), ["your phone number"]);
    }
}
