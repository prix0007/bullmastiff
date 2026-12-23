//! Third-party notices and the About details (desktop-oss-release D7, 8.1).
//!
//! `THIRD_PARTY_NOTICES.md` (written by `scripts/notices.sh`) is embedded in the binary, so every
//! build ships the notices it was built with. It is served three ways:
//! - `GET /licenses`: a readable page (a skip link, a heading per part and per license text, the
//!   texts in wrapping monospace), with no script and the HUD's strict CSP;
//! - `GET /licenses.css`: that page's stylesheet (light and dark);
//! - `GET /licenses.md`: the file itself.
//!
//! They carry no user data, so the session gate lets them through (`ui::is_static`).
//! `GET /api/about` gives Settings → Privacy & data → About the version, license, notices link,
//! source link (empty until the public repository exists) and the security contact.

use axum::http::{header, HeaderValue};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};

use crate::server::AppState;

/// The notices file, embedded at build time.
pub const NOTICES: &str = include_str!("../../THIRD_PARTY_NOTICES.md");

/// The pages this module serves without the session cookie (no user data).
pub const STATIC_PATHS: [&str; 3] = ["/licenses", "/licenses.css", "/licenses.md"];

/// Same policy as the HUD, minus everything the page does not use (no script, no frames).
const CSP: &str = "default-src 'none'; style-src 'self'; img-src 'self'; script-src 'none'; object-src 'none'; \
     base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const SECURITY: &str = "Report security issues through GitHub private vulnerability reporting on the project's repository, never in a public issue. See SECURITY.md.";

const CSS: &str = r#":root {
  color-scheme: light dark;
  --bg: #ffffff;
  --fg: #1d2026;
  --muted: #5b6270;
  --line: #d9dce3;
  --code-bg: #f4f5f8;
  --link: #1f5fbf;
  --focus: #1f5fbf;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #14161b;
    --fg: #e6e8ee;
    --muted: #a3aab8;
    --line: #2f343e;
    --code-bg: #1c1f26;
    --link: #8db8ff;
    --focus: #8db8ff;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--fg);
  font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif;
}
.skip {
  position: absolute;
  left: 1rem;
  top: -3rem;
  padding: 0.5rem 0.75rem;
  background: var(--bg);
  color: var(--link);
  border: 2px solid var(--focus);
  border-radius: 6px;
  z-index: 1;
}
.skip:focus { top: 1rem; }
main {
  max-width: 80ch;
  margin: 0 auto;
  padding: 2rem 1rem 4rem;
}
main:focus { outline: none; }
h1 { font-size: 1.75rem; line-height: 1.25; margin: 0 0 1rem; }
h2 { font-size: 1.35rem; margin: 2.5rem 0 0.75rem; padding-top: 1rem; border-top: 1px solid var(--line); }
h3 { font-size: 1.05rem; margin: 2rem 0 0.5rem; overflow-wrap: anywhere; }
p, li { overflow-wrap: anywhere; }
ul { padding-inline-start: 1.25rem; }
a { color: var(--link); }
a:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.92em; }
pre {
  background: var(--code-bg);
  border: 1px solid var(--line);
  border-radius: 6px;
  padding: 0.75rem 1rem;
  font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.table-wrap { overflow-x: auto; }
table { border-collapse: collapse; font-size: 0.92rem; }
th, td { text-align: left; padding: 0.35rem 0.75rem 0.35rem 0; border-bottom: 1px solid var(--line); }
th { color: var(--muted); }
"#;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/licenses", get(page))
        .route("/licenses.css", get(css))
        .route("/licenses.md", get(markdown))
        .route("/api/about", get(about))
}

fn with_headers(content_type: &'static str, body: String) -> Response {
    let mut res = ([(header::CONTENT_TYPE, content_type)], body).into_response();
    let h = res.headers_mut();
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(CSP));
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    res
}

async fn page() -> Response {
    with_headers("text/html; charset=utf-8", render_page(NOTICES))
}

async fn css() -> Response {
    with_headers("text/css; charset=utf-8", CSS.to_string())
}

async fn markdown() -> Response {
    with_headers("text/markdown; charset=utf-8", NOTICES.to_string())
}

async fn about() -> Json<serde_json::Value> {
    Json(serde_json::json!({
        "version": env!("CARGO_PKG_VERSION"),
        "license": env!("CARGO_PKG_LICENSE"),
        "notices": "/licenses",
        "source": env!("CARGO_PKG_REPOSITORY"),
        "security": SECURITY,
    }))
}

/// The notices as a complete HTML page.
pub fn render_page(md: &str) -> String {
    format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
         <title>Third-party notices · Bullmastiff</title>\n<link rel=\"icon\" href=\"/favicon.svg\" type=\"image/svg+xml\">\n<link rel=\"stylesheet\" href=\"/licenses.css\">\n</head>\n<body>\n\
         <a class=\"skip\" href=\"#notices\">Skip to the notices</a>\n<main id=\"notices\" tabindex=\"-1\">\n{}</main>\n</body>\n</html>\n",
        render_markdown(md)
    )
}

fn escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// Inline markup the notices use: `code` and **bold**, on already escaped text.
fn inline(s: &str) -> String {
    let mut out = String::new();
    for (i, part) in escape(s).split('`').enumerate() {
        if i % 2 == 1 {
            out.push_str("<code>");
            out.push_str(part);
            out.push_str("</code>");
        } else {
            for (j, seg) in part.split("**").enumerate() {
                if j % 2 == 1 {
                    out.push_str("<strong>");
                    out.push_str(seg);
                    out.push_str("</strong>");
                } else {
                    out.push_str(seg);
                }
            }
        }
    }
    out
}

fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_string()
}

/// The small Markdown subset `scripts/notices.sh` writes: `#`-`###` headings, fenced blocks (```
/// or ~~~~), `- ` lists, `|` tables and paragraphs. Every text is escaped; nothing is passed raw.
pub fn render_markdown(md: &str) -> String {
    #[derive(PartialEq)]
    enum Block {
        None,
        Para,
        List,
        Table,
    }
    let mut html = String::new();
    let mut block = Block::None;
    let mut fence: Option<&str> = None;
    let mut ids = std::collections::HashMap::<String, usize>::new();
    let close = |html: &mut String, block: &mut Block| {
        match block {
            Block::Para => html.push_str("</p>\n"),
            Block::List => html.push_str("</ul>\n"),
            Block::Table => html.push_str("</tbody></table></div>\n"),
            Block::None => {}
        }
        *block = Block::None;
    };
    for line in md.lines() {
        if let Some(f) = fence {
            if line.starts_with(f) {
                html.push_str("</pre>\n");
                fence = None;
            } else {
                html.push_str(&escape(line));
                html.push('\n');
            }
            continue;
        }
        let trimmed = line.trim_end();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~~") {
            close(&mut html, &mut block);
            fence = Some(if trimmed.starts_with("```") { "```" } else { "~~~~" });
            // No tab stop: the text wraps (pre-wrap), so the page scroll reaches all of it, and the
            // heading above names it.
            html.push_str("<pre>");
            continue;
        }
        if trimmed.is_empty() {
            close(&mut html, &mut block);
            continue;
        }
        let heading = [("### ", 3), ("## ", 2), ("# ", 1)].into_iter().find(|(p, _)| trimmed.starts_with(p));
        if let Some((p, level)) = heading {
            close(&mut html, &mut block);
            let text = &trimmed[p.len()..];
            let base = slug(text);
            let n = ids.entry(base.clone()).or_insert(0);
            *n += 1;
            let id = if *n == 1 { base } else { format!("{base}-{n}") };
            html.push_str(&format!("<h{level} id=\"{id}\">{}</h{level}>\n", inline(text)));
            continue;
        }
        if let Some(item) = trimmed.strip_prefix("- ") {
            if block != Block::List {
                close(&mut html, &mut block);
                html.push_str("<ul>\n");
                block = Block::List;
            }
            html.push_str(&format!("<li>{}</li>\n", inline(item)));
            continue;
        }
        if trimmed.starts_with('|') {
            let cells: Vec<&str> = trimmed.trim_matches('|').split('|').map(str::trim).collect();
            if cells.iter().all(|c| !c.is_empty() && c.chars().all(|ch| ch == '-' || ch == ':')) {
                continue; // the header separator row
            }
            if block != Block::Table {
                close(&mut html, &mut block);
                html.push_str("<div class=\"table-wrap\"><table><thead><tr>");
                for c in &cells {
                    html.push_str(&format!("<th scope=\"col\">{}</th>", inline(c)));
                }
                html.push_str("</tr></thead><tbody>\n");
                block = Block::Table;
                continue;
            }
            html.push_str("<tr>");
            for c in &cells {
                html.push_str(&format!("<td>{}</td>", inline(c)));
            }
            html.push_str("</tr>\n");
            continue;
        }
        if block != Block::Para {
            close(&mut html, &mut block);
            html.push_str("<p>");
            block = Block::Para;
        } else {
            html.push(' ');
        }
        html.push_str(&inline(trimmed));
    }
    if fence.is_some() {
        html.push_str("</pre>\n");
    }
    close(&mut html, &mut block);
    html
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_escaped_everywhere() {
        let html = render_markdown("# A <b>\n\npara <script>x</script> & `<i>`\n\n- <li>\n\n```\n<script>alert(1)</script>\n```\n");
        assert!(!html.contains("<script") && !html.contains("<b>") && !html.contains("<i>") && !html.contains("<li><li>"), "{html}");
        assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"), "{html}");
        assert!(html.contains("<code>&lt;i&gt;</code>"), "{html}");
    }

    #[test]
    fn blocks_render_and_headings_get_unique_ids() {
        let html = render_markdown("## MIT License\n\nUsed by:\n- a 1.0\n- b 2.0\n\n```\n## not a heading\n```\n\n## MIT License\n\n| P | V |\n|---|---|\n| lit | 3 |\n");
        assert_eq!(html.matches("<h2").count(), 2, "{html}");
        assert!(html.contains("id=\"mit-license\"") && html.contains("id=\"mit-license-2\""), "{html}");
        assert!(html.contains("<li>a 1.0</li>") && html.contains("<pre>"), "{html}");
        assert!(html.contains("<th scope=\"col\">P</th>") && html.contains("<td>lit</td>"), "{html}");
    }

    /// License texts wrap (`white-space: pre-wrap`), so they never scroll on their own and the page
    /// scroll reaches them. A tab stop per block (~130 on the real page) with one shared name would
    /// only slow keyboard and screen reader users down.
    #[test]
    fn license_blocks_are_not_tab_stops() {
        let html = render_markdown("### A\n\n```\none\n```\n\n### B\n\n```\ntwo\n```\n");
        assert_eq!(html.matches("<pre>").count(), 2, "{html}");
        assert!(!html.contains("tabindex") && !html.contains("aria-label"), "{html}");
        assert!(CSS.contains("white-space: pre-wrap"), "blocks wrap instead of scrolling");
    }
}
