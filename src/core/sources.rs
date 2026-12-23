//! The user's links and basic details as profile facts (add-onboarding-sources D5, D6, D7).
//!
//! One rule set for links and basics; `frontend/src/sources/{links,basics}-model.ts` mirrors it,
//! and both run the shared cases in `contract/link-cases.json`. The server decides. Links are
//! text: nothing here (or anywhere in this feature) requests a link's host.

use crate::profile::Link;
use serde::{Deserialize, Serialize};

/// The longest link accepted.
pub const MAX_URL: usize = 2_048;
/// At most this many "other" links.
pub const MAX_OTHER: usize = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LinkKind {
    Linkedin,
    Github,
    X,
    Portfolio,
    Other,
}

impl LinkKind {
    /// The kinds in write order (D7).
    pub const KNOWN: [LinkKind; 4] = [LinkKind::Linkedin, LinkKind::Github, LinkKind::X, LinkKind::Portfolio];

    pub fn as_str(self) -> &'static str {
        match self {
            LinkKind::Linkedin => "linkedin",
            LinkKind::Github => "github",
            LinkKind::X => "x",
            LinkKind::Portfolio => "portfolio",
            LinkKind::Other => "other",
        }
    }

    pub fn parse(s: &str) -> Option<LinkKind> {
        [LinkKind::Linkedin, LinkKind::Github, LinkKind::X, LinkKind::Portfolio, LinkKind::Other].into_iter().find(|k| k.as_str() == s)
    }
}

/// A validation failure: a machine code and the exact message the HUD shows (D5, D6).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Problem {
    pub code: &'static str,
    pub message: String,
}

/// One entry of `errors[]` in a 400 `invalid_input` body.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldError {
    pub field: String,
    pub code: String,
    pub message: String,
}

impl FieldError {
    fn new(field: impl Into<String>, p: Problem) -> Self {
        FieldError { field: field.into(), code: p.code.to_string(), message: p.message }
    }
}

// ------------------------------------------------------------------ the D24 shapes

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredLink {
    pub label: String,
    pub url: String,
    /// False when the link fails the common rules (an `http://` link already in the file, say).
    pub valid: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourcesLinks {
    pub linkedin: Option<StoredLink>,
    pub github: Option<StoredLink>,
    pub x: Option<StoredLink>,
    pub portfolio: Option<StoredLink>,
    pub other: Vec<StoredLink>,
}

impl SourcesLinks {
    pub fn get(&self, kind: LinkKind) -> Option<&StoredLink> {
        match kind {
            LinkKind::Linkedin => self.linkedin.as_ref(),
            LinkKind::Github => self.github.as_ref(),
            LinkKind::X => self.x.as_ref(),
            LinkKind::Portfolio => self.portfolio.as_ref(),
            LinkKind::Other => None,
        }
    }

    fn slot(&mut self, kind: LinkKind) -> Option<&mut Option<StoredLink>> {
        match kind {
            LinkKind::Linkedin => Some(&mut self.linkedin),
            LinkKind::Github => Some(&mut self.github),
            LinkKind::X => Some(&mut self.x),
            LinkKind::Portfolio => Some(&mut self.portfolio),
            LinkKind::Other => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourcesBasics {
    pub name: String,
    pub email: String,
    pub phone: String,
    pub location: Option<String>,
}

/// An "other" link row as typed.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct OtherInput {
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub url: String,
}

/// `links` in a write: every kind is sent; null or "" means none.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinksInput {
    pub linkedin: Option<String>,
    pub github: Option<String>,
    pub x: Option<String>,
    pub portfolio: Option<String>,
    #[serde(default)]
    pub other: Vec<OtherInput>,
}

impl LinksInput {
    /// The typed URL of a known kind, trimmed; None when empty.
    pub fn typed(&self, kind: LinkKind) -> Option<&str> {
        let v = match kind {
            LinkKind::Linkedin => &self.linkedin,
            LinkKind::Github => &self.github,
            LinkKind::X => &self.x,
            LinkKind::Portfolio => &self.portfolio,
            LinkKind::Other => &None,
        };
        v.as_deref().map(str::trim).filter(|s| !s.is_empty())
    }

    /// The other rows that are not entirely empty, with their index as sent.
    pub fn other_rows(&self) -> impl Iterator<Item = (usize, &OtherInput)> {
        self.other.iter().enumerate().filter(|(_, r)| !(r.label.trim().is_empty() && r.url.trim().is_empty()))
    }
}

/// Serde helper: tell an absent key (None) from an explicit null (Some(None)).
fn some_value<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

/// `basics` in a write: an absent key leaves that field unchanged.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct BasicsInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(default, deserialize_with = "some_value", skip_serializing_if = "Option::is_none")]
    pub phone: Option<Option<String>>,
    #[serde(default, deserialize_with = "some_value", skip_serializing_if = "Option::is_none")]
    pub location: Option<Option<String>>,
    #[serde(default, deserialize_with = "some_value", skip_serializing_if = "Option::is_none")]
    pub headline: Option<Option<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SourcesInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub basics: Option<BasicsInput>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub links: Option<LinksInput>,
}

// ------------------------------------------------------------------ rules

fn problem(code: &'static str, message: &str) -> Problem {
    Problem { code, message: message.to_string() }
}

fn kind_message(kind: LinkKind) -> &'static str {
    match kind {
        LinkKind::Linkedin => "Use your LinkedIn profile link, like https://www.linkedin.com/in/your-name.",
        LinkKind::Github => "Use a GitHub link, like https://github.com/your-name.",
        LinkKind::X => "Use an X or Twitter link, like https://x.com/your_handle.",
        LinkKind::Portfolio | LinkKind::Other => "This doesn't look like a web address.",
    }
}

fn re(cell: &'static std::sync::OnceLock<regex::Regex>, pattern: &str) -> &'static regex::Regex {
    cell.get_or_init(|| regex::Regex::new(pattern).expect("a valid built-in pattern"))
}

/// The parts of an `https://` URL as written: (lower-case host, path as written, without query or
/// fragment). None when it fails the common rules.
fn split_url(url: &str) -> Option<(String, String)> {
    let rest = url.get(..8).filter(|p| p.eq_ignore_ascii_case("https://")).map(|_| &url[8..])?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let (authority, tail) = rest.split_at(end);
    let path_end = tail.find(['?', '#']).unwrap_or(tail.len());
    Some((authority.to_ascii_lowercase(), tail[..path_end].to_string()))
}

/// The common rules (D6): trimmed, at most [`MAX_URL`] long, `https`, no user info, no port, a
/// domain host with a dot that is not an IP literal or `localhost`, no whitespace or controls.
fn common(url: &str) -> Result<(String, String), Problem> {
    let url = url.trim();
    if url.chars().count() > MAX_URL {
        return Err(problem("too_long", "This link is too long (2,048 characters at most)."));
    }
    let bad_url = || problem("bad_url", "This doesn't look like a web address.");
    // A backslash reads as `/` to URL parsers, so it could hide the real host.
    if url.is_empty() || url.chars().any(|c| c.is_whitespace() || c.is_control() || c == '\\') {
        return Err(bad_url());
    }
    let Some((authority, path)) = split_url(url) else {
        return Err(problem("not_https", "Use a secure link that starts with https://."));
    };
    if authority.contains('@') || authority.contains(':') || authority.contains('[') {
        return Err(bad_url());
    }
    let parsed = url::Url::parse(url).map_err(|_| bad_url())?;
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.port().is_some() {
        return Err(bad_url());
    }
    match parsed.host() {
        Some(url::Host::Domain(d)) if d.contains('.') && !d.starts_with('.') && !d.ends_with('.') && d != "localhost" => {}
        _ => return Err(bad_url()),
    }
    // The kind rules see the host as parsed, and the path as written.
    let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
    if host != authority {
        return Err(bad_url());
    }
    Ok((host, path))
}

/// Validate a link of `kind` (for `Other`, only the common rules).
pub fn validate_link(kind: LinkKind, url: &str) -> Result<(), Problem> {
    static LINKEDIN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static GITHUB: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    static X: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let (host, path) = common(url)?;
    let (host_ok, path_re) = match kind {
        LinkKind::Portfolio | LinkKind::Other => return Ok(()),
        LinkKind::Linkedin => (host == "linkedin.com" || host.ends_with(".linkedin.com"), re(&LINKEDIN, r"(?i)^/in/[A-Za-z0-9_%-]{3,100}/?$")),
        LinkKind::Github => (
            matches!(host.as_str(), "github.com" | "www.github.com"),
            re(&GITHUB, r"(?i)^/[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:/[A-Za-z0-9._-]{1,100})?/?$"),
        ),
        LinkKind::X => (
            matches!(host.as_str(), "x.com" | "www.x.com" | "twitter.com" | "www.twitter.com" | "mobile.twitter.com"),
            re(&X, r"(?i)^/[A-Za-z0-9_]{1,15}/?$"),
        ),
    };
    if !host_ok {
        return Err(problem("wrong_host", kind_message(kind)));
    }
    if !path_re.is_match(&path) {
        return Err(problem("wrong_path", kind_message(kind)));
    }
    Ok(())
}

/// Validate one "other" row: (field suffix `label` or `url`, problem) for each failure. A row
/// whose label and URL are both empty is ignored by the caller.
pub fn validate_other(label: &str, url: &str) -> Vec<(&'static str, Problem)> {
    let (label, url) = (label.trim(), url.trim());
    let mut out = vec![];
    if label.is_empty() {
        out.push(("label", problem("label_required", "Give this link a label, like Blog.")));
    } else if label.chars().count() > 40 {
        out.push(("label", problem("label_too_long", "Keep the label under 40 characters.")));
    } else if label.chars().any(|c| c.is_control() || "[]()".contains(c)) {
        out.push(("label", problem("bad_label", "Use a label without brackets, like Blog.")));
    }
    if url.is_empty() {
        out.push(("url", problem("url_required", "Add the link, or remove this row.")));
    } else if let Err(p) = validate_link(LinkKind::Other, url) {
        out.push(("url", p));
    }
    out
}

/// The comparison form of a URL: lower-case scheme and host, no `www.`, no trailing `/`.
pub fn normalise_url(url: &str) -> String {
    let url = url.trim();
    let (scheme, rest) = match url.find("://") {
        Some(i) => (url[..i].to_ascii_lowercase(), &url[i + 3..]),
        None => (String::new(), url),
    };
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = rest[..end].to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let tail = rest[end..].trim_end_matches('/');
    if scheme.is_empty() {
        format!("{host}{tail}")
    } else {
        format!("{scheme}://{host}{tail}")
    }
}

/// The printed label derived from a URL: host without `www.`, then the path without a trailing `/`.
pub fn label_for(url: &str) -> String {
    let url = url.trim();
    let rest = url.find("://").map_or(url, |i| &url[i + 3..]);
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = rest[..end].to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
    let tail = &rest[end..];
    let path = &tail[..tail.find(['?', '#']).unwrap_or(tail.len())];
    format!("{host}{}", path.trim_end_matches('/'))
}

/// Classify the stored links in file order (D7): the first link passing the LinkedIn, GitHub or
/// X rule is that kind, the first remaining valid link is the portfolio, and the rest are other
/// links. A link that fails the common rules is still returned, as other with `valid: false`.
pub fn classify_links(links: &[Link]) -> SourcesLinks {
    let mut out = SourcesLinks::default();
    for l in links {
        let valid = validate_link(LinkKind::Other, &l.url).is_ok();
        let stored = StoredLink { label: l.label.clone(), url: l.url.clone(), valid };
        let known = [LinkKind::Linkedin, LinkKind::Github, LinkKind::X]
            .into_iter()
            .find(|k| out.get(*k).is_none() && validate_link(*k, &l.url).is_ok())
            .or_else(|| (valid && out.portfolio.is_none()).then_some(LinkKind::Portfolio));
        match known.and_then(|k| out.slot(k)) {
            Some(slot) => *slot = Some(stored),
            None => out.other.push(stored),
        }
    }
    out
}

/// Every problem in a typed `links` object, with D24 field paths.
pub fn validate_links(links: &LinksInput) -> Vec<FieldError> {
    let mut out = vec![];
    let mut seen: Vec<String> = vec![];
    let mut dup = |url: &str| {
        let n = normalise_url(url);
        let again = seen.contains(&n);
        seen.push(n);
        again
    };
    for kind in LinkKind::KNOWN {
        let Some(url) = links.typed(kind) else { continue };
        let field = format!("links.{}", kind.as_str());
        match validate_link(kind, url) {
            Err(p) => out.push(FieldError::new(field, p)),
            Ok(()) if dup(url) => out.push(FieldError::new(field, problem("duplicate", "You already added this link."))),
            Ok(()) => {}
        }
    }
    let rows: Vec<(usize, &OtherInput)> = links.other_rows().collect();
    if rows.len() > MAX_OTHER {
        out.push(FieldError::new("links.other", problem("too_many_links", "Add up to 10 other links.")));
    }
    for (i, row) in rows {
        let problems = validate_other(&row.label, &row.url);
        let url_bad = problems.iter().any(|(f, _)| *f == "url");
        out.extend(problems.into_iter().map(|(f, p)| FieldError::new(format!("links.other.{i}.{f}"), p)));
        if !url_bad && dup(&row.url) {
            out.push(FieldError::new(format!("links.other.{i}.url"), problem("duplicate", "You already added this link.")));
        }
    }
    out
}

fn too_long_or_control(v: &str, max: usize) -> bool {
    v.chars().count() > max || v.chars().any(char::is_control)
}

/// Every problem in a typed `basics` object (D5), with D24 field paths.
pub fn validate_basics(b: &BasicsInput) -> Vec<FieldError> {
    let mut out = vec![];
    if let Some(name) = &b.name {
        if crate::account_api::validate(name, "you@example.com").is_err() {
            out.push(FieldError::new("basics.name", problem("bad_name", "Enter your name.")));
        }
    }
    if let Some(email) = &b.email {
        if crate::account_api::validate("You", email).is_err() {
            out.push(FieldError::new("basics.email", problem("bad_email", "Enter a valid email, like you@example.com.")));
        }
    }
    if let Some(Some(phone)) = &b.phone {
        let phone = phone.trim();
        let digits = phone.chars().filter(char::is_ascii_digit).count();
        let chars_ok = phone.chars().all(|c| c.is_ascii_digit() || " +()-.".contains(c));
        if !phone.is_empty() && (phone.chars().count() > 30 || !chars_ok || !(7..=15).contains(&digits)) {
            out.push(FieldError::new("basics.phone", problem("bad_phone", "Enter a phone number with 7 to 15 digits, like +1 555 010 0199.")));
        }
    }
    if let Some(Some(loc)) = &b.location {
        if too_long_or_control(loc.trim(), 100) {
            out.push(FieldError::new("basics.location", problem("location_too_long", "Keep the location under 100 characters.")));
        }
    }
    if let Some(Some(h)) = &b.headline {
        if too_long_or_control(h.trim(), 120) {
            out.push(FieldError::new("basics.headline", problem("headline_too_long", "Keep the headline under 120 characters.")));
        }
    }
    out
}

/// The new `basics.links` array for a typed `links` object: D7's write order (LinkedIn, GitHub,
/// X, portfolio, then the other rows as given), each URL as entered (trimmed), the existing label
/// kept for an unchanged known link, and the user's label for other links.
pub fn links_to_write(typed: &LinksInput, current: &[Link]) -> Vec<Link> {
    let existing_label = |url: &str| {
        let n = normalise_url(url);
        current.iter().find(|l| normalise_url(&l.url) == n).map(|l| l.label.clone())
    };
    let mut out: Vec<Link> = LinkKind::KNOWN
        .into_iter()
        .filter_map(|k| typed.typed(k))
        .map(|url| Link { label: existing_label(url).unwrap_or_else(|| label_for(url)), url: url.to_string() })
        .collect();
    out.extend(typed.other_rows().map(|(_, r)| Link { label: r.label.trim().to_string(), url: r.url.trim().to_string() }));
    out
}

/// The 64-bit FNV-1a hash of the profile's bytes, as 16 lower-case hex characters (D24).
pub fn profile_rev(bytes: &[u8]) -> String {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in bytes {
        h ^= u64::from(*b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{h:016x}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    fn link(label: &str, url: &str) -> Link {
        Link { label: label.into(), url: url.into() }
    }

    fn cases() -> Vec<Value> {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/sources/contract/link-cases.json");
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        doc["cases"].as_array().unwrap().clone()
    }

    #[test]
    fn every_shared_link_case_passes() {
        let all = cases();
        assert!(all.len() >= 20);
        for c in all {
            let kind = LinkKind::parse(c["kind"].as_str().unwrap()).unwrap();
            let input = c["input"].as_str().unwrap();
            let got = validate_link(kind, input);
            if c["ok"].as_bool().unwrap() {
                assert!(got.is_ok(), "{kind:?} {input}: {got:?}");
            } else {
                assert_eq!(got.err().map(|p| p.code), c["code"].as_str(), "{kind:?} {input}");
            }
        }
    }

    /// Track C reconciliation (D27): every link code and message, shared with the client.
    #[test]
    fn every_link_rule_matches_the_shared_codes_and_messages() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/sources/contract/link-rules.json");
        let doc: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let msg = |code: &str| doc["messages"][code].as_str().unwrap_or_else(|| panic!("no message for {code}")).to_string();
        for c in doc["other_cases"].as_array().unwrap() {
            let got = validate_other(c["label"].as_str().unwrap(), c["url"].as_str().unwrap());
            for part in ["label", "url"] {
                let p = got.iter().find(|(f, _)| *f == part).map(|(_, p)| p);
                assert_eq!(p.map(|p| p.code), c[format!("{part}_code")].as_str(), "{c}");
                if let Some(p) = p {
                    assert_eq!(p.message, msg(p.code), "{c}");
                }
            }
        }
        for (kind, k) in [(LinkKind::Linkedin, "linkedin"), (LinkKind::Github, "github"), (LinkKind::X, "x")] {
            let p = validate_link(kind, "https://example.com/a/b/c/d").unwrap_err();
            assert_eq!(p.message, doc["kind_messages"][k].as_str().unwrap());
        }
        assert_eq!(validate_link(LinkKind::Portfolio, &format!("https://a.example.com/{}", "a".repeat(2048))).unwrap_err().message, msg("too_long"));
        let n = doc["too_many"]["rows"].as_u64().unwrap() as usize;
        let links = LinksInput {
            other: (0..n).map(|i| OtherInput { label: format!("L{i}"), url: format!("https://l{i}.example.com") }).collect(),
            portfolio: Some("https://l0.example.com".into()),
            ..Default::default()
        };
        let errs = validate_links(&links);
        let many = errs.iter().find(|e| e.field == doc["too_many"]["field"].as_str().unwrap()).expect("too_many");
        assert_eq!(many.code, doc["too_many"]["code"].as_str().unwrap());
        assert_eq!(many.message, msg(&many.code));
        let dup = errs.iter().find(|e| e.code == "duplicate").expect("duplicate");
        assert_eq!(dup.message, msg("duplicate"));
    }

    #[test]
    fn a_backslash_cannot_spoof_the_host() {
        for (k, u) in [
            (LinkKind::Linkedin, "https://evil.example.com\\.linkedin.com/in/demo-jordan-sample"),
            (LinkKind::Github, "https://evil.example.com\\@github.com/demo"),
            (LinkKind::X, "https://evil.example.com\\.x.com/demo_jsample"),
            (LinkKind::Portfolio, "https://jordan.example.com\\path"),
        ] {
            assert!(validate_link(k, u).is_err(), "{k:?} {u}");
        }
        assert!(classify_links(&[link("x", "https://evil.example.com\\.linkedin.com/in/demo-jordan-sample")]).linkedin.is_none());
    }

    #[test]
    fn messages_are_the_exact_shared_strings() {
        let msg = |k: LinkKind, u: &str| -> String { validate_link(k, u).unwrap_err().message };
        assert_eq!(msg(LinkKind::Portfolio, "http://jordan.example.com"), "Use a secure link that starts with https://.");
        assert_eq!(msg(LinkKind::Portfolio, "not a url"), "This doesn't look like a web address.");
        assert_eq!(msg(LinkKind::Portfolio, &format!("https://a.example.com/{}", "a".repeat(2100))), "This link is too long (2,048 characters at most).");
        let li = "Use your LinkedIn profile link, like https://www.linkedin.com/in/your-name.";
        assert_eq!(msg(LinkKind::Linkedin, "https://www.linkedin.com/company/example"), li);
        assert_eq!(msg(LinkKind::Linkedin, "https://linkedin.example.com/in/demo-jordan-sample"), li);
        assert_eq!(msg(LinkKind::Github, "https://gist.github.com/demo-jordan-sample"), "Use a GitHub link, like https://github.com/your-name.");
        assert_eq!(msg(LinkKind::X, "https://example.com/demo_jsample"), "Use an X or Twitter link, like https://x.com/your_handle.");
    }

    #[test]
    fn other_rows_need_a_label_and_a_url() {
        let only = |label: &str, url: &str| -> Vec<(&'static str, &'static str)> { validate_other(label, url).into_iter().map(|(f, p)| (f, p.code)).collect() };
        assert_eq!(only("Blog", ""), vec![("url", "url_required")]);
        assert_eq!(validate_other("Blog", "")[0].1.message, "Add the link, or remove this row.");
        assert_eq!(only("", "https://blog.example.com"), vec![("label", "label_required")]);
        assert_eq!(validate_other("", "https://blog.example.com")[0].1.message, "Give this link a label, like Blog.");
        assert_eq!(only(&"L".repeat(41), "https://blog.example.com"), vec![("label", "label_too_long")]);
        assert_eq!(validate_other(&"L".repeat(41), "https://b.example.com")[0].1.message, "Keep the label under 40 characters.");
        assert_eq!(only("Blog", "http://blog.example.com"), vec![("url", "not_https")]);
        assert!(only("Blog", "https://blog.example.com").is_empty());
    }

    #[test]
    fn normalised_urls_ignore_www_case_and_a_trailing_slash() {
        assert_eq!(normalise_url("https://WWW.Jordan.Example.com/"), normalise_url("https://jordan.example.com"));
        assert_eq!(normalise_url(" https://www.linkedin.com/in/demo-jordan-sample/ "), "https://linkedin.com/in/demo-jordan-sample");
        assert_ne!(normalise_url("https://jordan.example.com/a"), normalise_url("https://jordan.example.com/b"));
    }

    #[test]
    fn labels_follow_the_resume_convention() {
        assert_eq!(label_for("https://www.linkedin.com/in/demo-jordan-sample/"), "linkedin.com/in/demo-jordan-sample");
        assert_eq!(label_for("https://jordan.example.com"), "jordan.example.com");
        assert_eq!(label_for("https://github.com/demo-jordan-sample"), "github.com/demo-jordan-sample");
    }

    #[test]
    fn classify_keeps_order_labels_and_marks_invalid_links() {
        let stored = vec![
            link("My site", "https://jordan.example.com"),
            link("github.com/demo-jordan-sample", "https://github.com/demo-jordan-sample"),
            link("blog.example.com", "http://blog.example.com"),
            link("Talks", "https://talks.example.com"),
            link("linkedin.com/in/demo-jordan-sample", "https://www.linkedin.com/in/demo-jordan-sample/"),
        ];
        let c = classify_links(&stored);
        assert_eq!(c.portfolio, Some(StoredLink { label: "My site".into(), url: "https://jordan.example.com".into(), valid: true }));
        assert_eq!(c.github.as_ref().unwrap().url, "https://github.com/demo-jordan-sample");
        assert_eq!(c.linkedin.as_ref().unwrap().label, "linkedin.com/in/demo-jordan-sample");
        assert_eq!(c.x, None);
        assert_eq!(
            c.other,
            vec![
                StoredLink { label: "blog.example.com".into(), url: "http://blog.example.com".into(), valid: false },
                StoredLink { label: "Talks".into(), url: "https://talks.example.com".into(), valid: true },
            ]
        );
    }

    #[test]
    fn writes_follow_the_kind_order_and_keep_existing_labels() {
        let current = vec![link("My site", "https://jordan.example.com")];
        let typed = LinksInput {
            linkedin: Some("https://www.linkedin.com/in/demo-jordan-sample/".into()),
            github: None,
            x: Some(String::new()),
            portfolio: Some("https://jordan.example.com/".into()),
            other: vec![OtherInput { label: " Blog ".into(), url: "https://blog.example.com".into() }, OtherInput::default()],
        };
        let out = links_to_write(&typed, &current);
        assert_eq!(
            out.iter().map(|l| (l.label.as_str(), l.url.as_str())).collect::<Vec<_>>(),
            vec![
                ("linkedin.com/in/demo-jordan-sample", "https://www.linkedin.com/in/demo-jordan-sample/"),
                ("My site", "https://jordan.example.com/"),
                ("Blog", "https://blog.example.com"),
            ]
        );
    }

    #[test]
    fn typed_links_are_checked_together() {
        let typed = LinksInput {
            linkedin: Some("https://www.linkedin.com/company/example".into()),
            github: None,
            x: None,
            portfolio: Some("https://www.jordan.example.com/".into()),
            other: vec![
                OtherInput { label: "Site".into(), url: "https://jordan.example.com".into() },
                OtherInput { label: "Blog".into(), url: "http://blog.example.com".into() },
                OtherInput { label: String::new(), url: String::new() },
            ],
        };
        let errs: Vec<(String, String)> = validate_links(&typed).into_iter().map(|e| (e.field, e.code)).collect();
        assert_eq!(
            errs,
            vec![
                ("links.linkedin".to_string(), "wrong_path".to_string()),
                ("links.other.0.url".to_string(), "duplicate".to_string()),
                ("links.other.1.url".to_string(), "not_https".to_string()),
            ]
        );
        let many = LinksInput { other: (0..11).map(|i| OtherInput { label: format!("L{i}"), url: format!("https://l{i}.example.com") }).collect(), ..Default::default() };
        assert!(validate_links(&many).iter().any(|e| e.field == "links.other" && e.code == "too_many_links"));
    }

    #[test]
    fn basics_rules_and_messages() {
        let b = BasicsInput {
            name: Some("  ".into()),
            email: Some("nope".into()),
            phone: Some(Some("12 34".into())),
            location: Some(Some("L".repeat(101))),
            headline: Some(Some("H".repeat(121))),
        };
        let errs = validate_basics(&b);
        let got: Vec<(&str, &str, &str)> = errs.iter().map(|e| (e.field.as_str(), e.code.as_str(), e.message.as_str())).collect();
        assert_eq!(
            got,
            vec![
                ("basics.name", "bad_name", "Enter your name."),
                ("basics.email", "bad_email", "Enter a valid email, like you@example.com."),
                ("basics.phone", "bad_phone", "Enter a phone number with 7 to 15 digits, like +1 555 010 0199."),
                ("basics.location", "location_too_long", "Keep the location under 100 characters."),
                ("basics.headline", "headline_too_long", "Keep the headline under 120 characters."),
            ]
        );
        let ok = BasicsInput {
            name: Some("Jordan Sample".into()),
            email: Some("jordan.sample@example.com".into()),
            phone: Some(Some("+1 555 010 0199".into())),
            location: Some(Some("Springfield, Illinois".into())),
            headline: Some(Some("Data Analyst".into())),
        };
        assert!(validate_basics(&ok).is_empty());
        let cleared = BasicsInput { phone: Some(None), location: Some(Some(String::new())), headline: Some(None), ..Default::default() };
        assert!(validate_basics(&cleared).is_empty());
        let letters = BasicsInput { phone: Some(Some("+1 555 CALL NOW".into())), ..Default::default() };
        assert_eq!(validate_basics(&letters)[0].code, "bad_phone");
    }

    #[test]
    fn absent_and_null_basics_differ() {
        let b: BasicsInput = serde_json::from_str(r#"{"phone": null}"#).unwrap();
        assert_eq!(b.phone, Some(None));
        assert_eq!(b.location, None);
    }

    #[test]
    fn profile_rev_is_fnv1a_64() {
        assert_eq!(profile_rev(b""), "cbf29ce484222325");
        assert_eq!(profile_rev(b"a"), "af63dc4c8601ec8c");
        assert_eq!(profile_rev(b"a").len(), 16);
    }
}
