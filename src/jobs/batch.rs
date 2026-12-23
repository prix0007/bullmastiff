//! Batch files: a .txt of job links → a validated, de-duplicated list, plus collision-free naming.
//! Shared by the HUD (via the API) and the `resume batch` CLI.

use serde::{Deserialize, Serialize};
use url::Url;

/// Links accepted from one file; extras are reported as `truncated`.
pub const MAX_BATCH_LINKS: usize = 100;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedLinks {
    /// Normalized http(s) URLs, in file order, de-duplicated.
    pub valid: Vec<String>,
    /// Tokens that aren't usable http(s) links, as written.
    pub invalid: Vec<String>,
    /// Repeats of a link already in `valid`.
    pub duplicates: usize,
    /// Valid links dropped because the file exceeded `MAX_BATCH_LINKS`.
    pub truncated: usize,
}

/// Strip wrapping quotes/brackets and trailing punctuation that commonly surround pasted links.
fn clean_token(t: &str) -> &str {
    let mut t = t.trim();
    loop {
        let before = t;
        t = t.trim_end_matches(['.', ',', ';']);
        for (open, close) in [('"', '"'), ('\'', '\''), ('<', '>'), ('(', ')'), ('[', ']')] {
            if t.len() >= 2 && t.starts_with(open) && t.ends_with(close) {
                t = &t[open.len_utf8()..t.len() - close.len_utf8()];
            }
        }
        if t == before {
            return t;
        }
    }
}

/// Parse a batch file: links separated by commas, semicolons or any whitespace; `#` lines are comments.
/// Non-link words between two commas (or on a line without commas) are reported as one invalid entry.
/// Non-link words between two commas (or on a line without commas) are reported as one invalid entry.
pub fn parse_links(text: &str) -> ParsedLinks {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut out = ParsedLinks::default();
    let mut seen = std::collections::HashSet::new();
    for line in text.lines() {
        if line.trim_start().starts_with('#') {
            continue;
        }
        // Commas and semicolons separate entries; inside one, whitespace separates links only. The words
        // left over (a title, "not a link") are one skipped entry, so the summary counts lines, not words.
        for segment in line.split([',', ';']) {
            let mut words: Vec<&str> = Vec::new();
            for raw in segment.split(char::is_whitespace) {
                let token = clean_token(raw);
                if token.is_empty() {
                    continue;
                }
                match http_link(token) {
                    Some(href) => {
                        if !seen.insert(href.clone()) {
                            out.duplicates += 1;
                        } else if out.valid.len() >= MAX_BATCH_LINKS {
                            out.truncated += 1;
                        } else {
                            out.valid.push(href);
                        }
                    }
                    None => words.push(token),
                }
            }
            let rest = words.join(" ");
            // Skip pure noise (control chars / symbols with no letters) rather than listing it.
            if rest.chars().any(|c| c.is_alphanumeric()) {
                out.invalid.push(rest);
            }
        }
    }
    out
}

/// The normalized href of a usable http(s) link with a host.
fn http_link(token: &str) -> Option<String> {
    match Url::parse(token) {
        Ok(u) if matches!(u.scheme(), "http" | "https") && u.host_str().is_some_and(|h| !h.is_empty()) => Some(u.to_string()),
        _ => None,
    }
}

/// A name for `url`'s build that never takes over a *different* posting.
///
/// `owner(name)` reports who holds a name: `None` (free), `Some(None)` (a pasted-JD build, adopted as
/// the same job), or `Some(Some(url))` (that posting). On a clash: append the site name, then a counter.
pub fn unique_name(base: &str, url: &str, owner: &dyn Fn(&str) -> Option<Option<String>>) -> String {
    let free = |name: &str| match owner(name) {
        None | Some(None) => true,
        Some(Some(existing)) => existing == url,
    };
    if free(base) {
        return base.to_string();
    }
    let site = Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(|h| h.trim_start_matches("www.").split('.').next().unwrap_or(h).to_string()))
        .unwrap_or_default();
    if !site.is_empty() {
        let with_site = format!("{base} {site}");
        if free(&with_site) {
            return with_site;
        }
    }
    (2..10_000).map(|n| format!("{base} {n}")).find(|n| free(n)).unwrap_or_else(|| format!("{base} {}", crate::tracker::now_ms()))
}

#[cfg(test)]
mod tests {
    use super::parse_links;

    // polish F2 (q2-5): a line of plain words is one skipped entry, so the summary counts lines.
    #[test]
    fn a_line_without_commas_or_links_is_one_entry() {
        let p = parse_links("not a link\nSenior Engineer at Acme\nhttps://a.example/1\n");
        assert_eq!(p.valid, vec!["https://a.example/1"]);
        assert_eq!(p.invalid, vec!["not a link", "Senior Engineer at Acme"]);
    }

    #[test]
    fn comma_separated_words_are_still_separate_entries() {
        let p = parse_links("foo bar, baz qux");
        assert_eq!(p.invalid, vec!["foo bar", "baz qux"]);
    }

    #[test]
    fn links_separated_by_spaces_still_split_and_leftover_words_are_one_entry() {
        let p = parse_links("https://a.example/1 https://b.example/2\nhttps://c.example/3 Senior role at Acme");
        assert_eq!(p.valid, vec!["https://a.example/1", "https://b.example/2", "https://c.example/3"]);
        assert_eq!(p.invalid, vec!["Senior role at Acme"]);
    }
}
