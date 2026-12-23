//! Tiny markup layer: profile text uses **bold** and [label](url); everything else is
//! escaped so arbitrary text is safe inside LaTeX.

use regex::Regex;
use std::sync::OnceLock;

fn markup_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)").unwrap())
}

/// Escape LaTeX special characters in plain text.
pub fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '\\' => out.push_str(r"\textbackslash{}"),
            '&' | '%' | '$' | '#' | '_' | '{' | '}' => {
                out.push('\\');
                out.push(c);
            }
            '~' => out.push_str(r"\textasciitilde{}"),
            '^' => out.push_str(r"\textasciicircum{}"),
            '|' => out.push_str(r"$|$"),
            '<' => out.push_str(r"\textless{}"),
            // Brackets would be read as optional arguments after \\ or \item.
            '[' => out.push_str("{[}"),
            ']' => out.push_str("{]}"),
            // Control characters break LaTeX (a newline ends a paragraph inside \href/hypersetup).
            '\n' | '\r' | '\t' => out.push(' '),
            c if c.is_control() => {}
            // Invisible format characters (soft hyphen, zero-width) never reach the PDF.
            c if crate::ai::assist::is_format_char(c) => {}
            '>' => out.push_str(r"\textgreater{}"),
            _ => out.push(c),
        }
    }
    out
}

/// A URL made safe inside `\href{...}`: `%` and `#` escaped, braces and carets percent-encoded so they can't
/// close the argument early, backslashes turned into `/` (no LaTeX command), and control and
/// whitespace characters dropped.
pub fn escape_url(u: &str) -> String {
    let mut out = String::with_capacity(u.len() + 8);
    for c in u.chars() {
        match c {
            '\\' => out.push('/'),
            '%' => out.push_str(r"\%"),
            '#' => out.push_str(r"\#"),
            '{' => out.push_str(r"\%7B"),
            '}' => out.push_str(r"\%7D"),
            // TeX reads `^^7d` as `}` (and `^^5c` as a backslash) before anything else, so a caret
            // could close the argument and run commands such as \input.
            '^' => out.push_str(r"\%5E"),
            c if c.is_control() || c.is_whitespace() => {}
            _ => out.push(c),
        }
    }
    out
}

/// The schemes a PDF link may use: web and email (desktop-security-hardening D8). Anything else
/// (`file:`, `run:`, `javascript:`, a schemeless string) would be a clickable action in the PDF.
const LINK_SCHEMES: &[&str] = &["https", "http", "mailto"];

/// `Some(escape_url(..))` for an absolute `https`, `http` or `mailto` URL; `None` for any other.
pub fn safe_href(u: &str) -> Option<String> {
    let parsed = url::Url::parse(u.trim()).ok()?;
    LINK_SCHEMES.contains(&parsed.scheme()).then(|| escape_url(u.trim()))
}

/// Convert profile markup to LaTeX. A link with another scheme prints as its plain label.
pub fn render(s: &str) -> String {
    let mut out = String::new();
    let mut last = 0;
    for cap in markup_re().captures_iter(s) {
        let m = cap.get(0).unwrap();
        out.push_str(&escape(&s[last..m.start()]));
        if let Some(b) = cap.get(1) {
            out.push_str(&format!(r"\textbf{{{}}}", render(b.as_str())));
        } else {
            let label = cap.get(2).unwrap().as_str();
            let url = cap.get(3).unwrap().as_str();
            match safe_href(url) {
                Some(href) => out.push_str(&format!(r"\href{{{href}}}{{\underline{{{}}}}}", escape(label))),
                None => out.push_str(&escape(label)),
            }
        }
        last = m.end();
    }
    out.push_str(&escape(&s[last..]));
    out
}

/// Whether `s` holds profile markup (**bold** or [label](url)).
pub fn has_markup(s: &str) -> bool {
    markup_re().is_match(s)
}

/// Strip markup to the text an ATS would extract.
pub fn plain(s: &str) -> String {
    markup_re()
        .replace_all(s, |c: &regex::Captures| {
            c.get(1).or_else(|| c.get(2)).map(|m| m.as_str().to_string()).unwrap_or_default()
        })
        .replace("--", "-")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escape_drops_invisible_format_characters() {
        assert_eq!(escape("Sta\u{AD}ff Engi\u{200B}neer\u{FEFF}\u{2060}"), "Staff Engineer");
    }

    #[test]
    fn renders_markup_and_escapes() {
        assert_eq!(
            render("Cut **30% size** & see [site](https://a.io/x_y#z)"),
            r"Cut \textbf{30\% size} \& see \href{https://a.io/x_y\#z}{\underline{site}}"
        );
        assert_eq!(plain("**A** [b](http://c)"), "A b");
    }

    #[test]
    fn a_link_target_cannot_break_out_of_href() {
        // Braces in a target would close \href's URL argument early (another target, or an
        // unbalanced group that breaks the build); backslashes and control characters never pass.
        assert_eq!(render("[a](https://a.io/}{x)"), r"\href{https://a.io/\%7D\%7Bx}{\underline{a}}");
        assert_eq!(render("[a](https://a.io/{)"), r"\href{https://a.io/\%7B}{\underline{a}}");
        assert_eq!(render("[a](https://a.io/\\x\u{7}y)"), r"\href{https://a.io//xy}{\underline{a}}");
        assert_eq!(escape_url("https://a.io/{b}%20#c"), r"https://a.io/\%7Bb\%7D\%20\#c");
    }

    #[test]
    fn a_link_target_cannot_use_tex_character_codes() {
        let s = render("[x](https://a.example/^^7d^^5cinput^^7b/etc/hosts^^7d^^7b)");
        assert!(!s.contains('^') && !s.contains(r"\input"), "{s}");
        assert!(s.contains(r"\%5E\%5E7d"), "{s}");
    }

    #[test]
    fn control_characters_never_reach_latex() {
        // A newline inside \\href or the PDF title ended a paragraph and broke the build.
        assert_eq!(escape("Front\nend\r\tEngineer\u{0007}"), "Front end  Engineer");
    }
}
