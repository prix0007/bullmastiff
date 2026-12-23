//! The HUD: `frontend/dist` (Vite build of the Lit + Shoelace frontend), embedded in the binary and
//! served at `/`. The old UI (web/index.html + web/app.js) is retired (p4 T1b, 2026-12-06); `/next/`,
//! where the new UI lived during the port, redirects to `/`.
//!
//! `frontend/dist` is committed, so `cargo build` needs no Node (scripts/check-frontend-dist.sh
//! catches a stale build). Assets are revalidated (`Cache-Control: no-cache` + a strong ETag), so a
//! rebuilt binary is never served stale. Only files in the embedded tree are reachable: any path
//! with an empty, `.` or `..` segment, a backslash or a NUL is a 404 before lookup.

use axum::extract::Path;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Redirect, Response};
use axum::routing::get;
use axum::Router;
use include_dir::{include_dir, Dir, DirEntry};

use crate::server::AppState;

static DIST: Dir<'static> = include_dir!("$CARGO_MANIFEST_DIR/frontend/dist");

/// Strict CSP for the HUD: everything local, no inline script or style, no eval.
pub const CSP: &str = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; \
     font-src 'self'; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'none'; \
     form-action 'self'; frame-ancestors 'none'";

/// The tutorial's demo PDFs (`tutorial/*.pdf`): the HUD's own preview iframe shows them, so only the
/// HUD ('self') may frame them, like the real `/pdf/{id}` route (x-frame-options SAMEORIGIN). The
/// rest stays locked: no scripts, no plugins, no base or form targets (round 12, a4-1).
pub const TUTORIAL_PDF_CSP: &str = "default-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

/// `/` and every embedded file. The API routes are static paths, so the router matches them before
/// this catch-all; anything else that is not an embedded file is a 404.
pub fn routes() -> Router<AppState> {
    // Old /next/ links (bookmarks from the port) land on the HUD. The target is the constant "/",
    // never derived from the request, so `/next//evil.example` cannot redirect off-site.
    let to_root = || async { Redirect::permanent("/") };
    Router::new()
        .route("/", get(index))
        .route("/next", get(to_root))
        .route("/next/", get(to_root))
        .route("/next/{*rest}", get(to_root))
        .route("/{*path}", get(asset))
}

/// `/`, the `/next` redirects and every embedded file: what the session gate lets through without
/// the cookie (they carry no user data).
pub fn is_static(path: &str) -> bool {
    if path == "/" || path == "/next" || path.starts_with("/next/") {
        return true;
    }
    // The third-party notices (desktop-oss-release 6.2): public text, no user data.
    if crate::api::licenses_api::STATIC_PATHS.contains(&path) {
        return true;
    }
    let rel = path.strip_prefix('/').unwrap_or(path);
    safe_path(rel) && DIST.get_file(rel).is_some()
}

/// Every embedded file as (path relative to `frontend/dist`, bytes), e.g. ("assets/app.js", ..).
pub fn embedded_files() -> Vec<(&'static str, &'static [u8])> {
    fn walk(dir: &'static Dir<'static>, out: &mut Vec<(&'static str, &'static [u8])>) {
        for entry in dir.entries() {
            match entry {
                DirEntry::Dir(d) => walk(d, out),
                DirEntry::File(f) => {
                    if let Some(p) = f.path().to_str() {
                        out.push((p, f.contents()));
                    }
                }
            }
        }
    }
    let mut out = Vec::new();
    walk(&DIST, &mut out);
    out
}

async fn index(headers: HeaderMap) -> Response {
    serve("index.html", &headers)
}

async fn asset(Path(path): Path<String>, headers: HeaderMap) -> Response {
    if !safe_path(&path) {
        return StatusCode::NOT_FOUND.into_response();
    }
    serve(&path, &headers)
}

/// Relative, `/`-separated, and every segment a plain name.
fn safe_path(path: &str) -> bool {
    !path.is_empty()
        && !path.contains(['\\', '\0'])
        && path.split('/').all(|seg| !seg.is_empty() && seg != "." && seg != "..")
}

fn serve(path: &str, headers: &HeaderMap) -> Response {
    let Some(file) = DIST.get_file(path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let body = file.contents();
    let etag = etag(body);
    let mut res = if if_none_match(headers, &etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        ([(header::CONTENT_TYPE, content_type(path))], body).into_response()
    };
    let h = res.headers_mut();
    h.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    let csp = if frameable(path) { TUTORIAL_PDF_CSP } else { CSP };
    h.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(csp));
    if let Ok(v) = HeaderValue::from_str(&etag) {
        h.insert(header::ETAG, v);
    }
    res
}

/// A tutorial demo PDF, directly under `tutorial/`: the only embedded files the HUD may frame.
fn frameable(path: &str) -> bool {
    path.strip_prefix("tutorial/").is_some_and(|name| !name.contains('/') && name.ends_with(".pdf"))
}

/// Strong ETag: FNV-1a 64 of the content plus its length.
fn etag(body: &[u8]) -> String {
    let hash = body.iter().fold(0xcbf2_9ce4_8422_2325_u64, |h, b| (h ^ u64::from(*b)).wrapping_mul(0x0100_0000_01b3));
    format!("\"{hash:016x}-{:x}\"", body.len())
}

fn if_none_match(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.split(',').map(str::trim).any(|t| t == etag || t == "*"))
}

fn content_type(path: &str) -> &'static str {
    match path.rsplit_once('.').map(|(_, ext)| ext) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("svg") => "image/svg+xml",
        Some("json") => "application/json",
        Some("png") => "image/png",
        Some("woff2") => "font/woff2",
        Some("txt") => "text/plain; charset=utf-8",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_paths() {
        for ok in ["index.html", "assets/app.js", "shoelace/assets/icons/x-lg.svg"] {
            assert!(safe_path(ok), "{ok}");
        }
        for bad in ["", "/etc/passwd", "../Cargo.toml", "assets/../x", "./index.html", "a//b", "a\\b", "a\0b", "assets/"] {
            assert!(!safe_path(bad), "{bad:?}");
        }
    }

    #[test]
    fn etags_differ_by_content_and_are_strong() {
        assert_ne!(etag(b"a"), etag(b"b"));
        assert!(etag(b"a").starts_with('"'));
    }

    /// The tutorial's demo resume (add-feature-tutorials T2b) is a PDF in `frontend/public/tutorial/`:
    /// it must be served inline as a PDF so the preview iframe shows it instead of downloading it.
    #[test]
    fn pdf_files_are_served_as_pdf() {
        assert_eq!(content_type("tutorial/demo-resume.pdf"), "application/pdf");
    }

    /// Round 12 (a4-1): the HUD frames the demo resume in its preview iframe, so `/tutorial/*.pdf`
    /// may be framed by the HUD itself ('self') and by nothing else. Every other asset keeps the
    /// strict CSP with `frame-ancestors 'none'`.
    #[test]
    fn tutorial_pdfs_may_be_framed_by_self_only() {
        let csp = |path: &str| {
            let res = serve(path, &HeaderMap::new());
            assert_eq!(res.status(), StatusCode::OK, "{path}");
            res.headers().get(header::CONTENT_SECURITY_POLICY).and_then(|v| v.to_str().ok()).map(str::to_owned)
        };
        let pdf = csp("tutorial/demo-resume.pdf").expect("the tutorial PDF has a CSP");
        assert!(pdf.contains("frame-ancestors 'self'"), "{pdf}");
        assert!(!pdf.contains("frame-ancestors 'none'"), "{pdf}");
        assert!(!pdf.contains('*'), "no wildcard source: {pdf}");
        let index = csp("index.html").expect("the HUD has a CSP");
        assert_eq!(index, CSP);
        assert!(index.contains("frame-ancestors 'none'"));
    }

    /// Only a PDF directly under `tutorial/` is frameable: not other files, not lookalike paths.
    #[test]
    fn only_tutorial_pdfs_are_frameable() {
        assert!(frameable("tutorial/demo-resume.pdf"));
        for no in ["index.html", "tutorial/x.html", "tutorial/x.js", "assets/demo-resume.pdf", "tutorial.pdf", "tutorialx/demo.pdf", "a/tutorial/demo.pdf"] {
            assert!(!frameable(no), "{no}");
        }
    }
}
