//! The HUD (frontend/dist, Lit + Shoelace, embedded) served at `/`. The old UI (web/index.html +
//! web/app.js) is retired (p4 T1b): `/next/` redirects to `/`, and the old-only routes are gone.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use regex::Regex;
use resume::server::{router, AppConfig, AppState};
use std::sync::Arc;
use tower::ServiceExt;

struct Ws {
    _dir: tempfile::TempDir,
    app: Router,
}

fn workspace() -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().to_path_buf();
    let builder: resume::server::Builder = Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("no builds here"));
    let analyzer: resume::server::Analyzer = Arc::new(|_: &str| anyhow::bail!("no analysis here"));
    let fetcher: resume::server::Fetcher = Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("no fetches here"));
    let cfg = AppConfig {
        store: resume::store::import::open_data_dir(&root.join("data")).unwrap().store,
        jobs_dir: root.join("jobs"),
        out_dir: root.join("output"),
        builder,
        analyzer,
        fetcher,
    };
    Ws { _dir: dir, app: router(AppState::new(cfg).unwrap()) }
}

fn get(uri: &str) -> Request<Body> {
    Request::builder().method(Method::GET).uri(uri).header(header::HOST, "127.0.0.1:7930").body(Body::empty()).unwrap()
}

async fn send(app: &Router, r: Request<Body>) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let res = app.clone().oneshot(r).await.unwrap();
    let status = res.status();
    let headers = res.headers().clone();
    let bytes = res.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, headers, bytes)
}

fn directive<'a>(csp: &'a str, name: &str) -> &'a str {
    csp.split(';').map(str::trim).find(|d| d.starts_with(name)).unwrap_or_else(|| panic!("no {name} in {csp}"))
}

#[tokio::test]
async fn root_serves_the_embedded_index_with_a_strict_csp() {
    let ws = workspace();
    let (s, h, b) = send(&ws.app, get("/")).await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/html"));
    let body = String::from_utf8(b).unwrap();
    assert!(body.contains("<hud-app"), "{body}");
    let csp = h[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
    for d in ["script-src", "style-src"] {
        let v = directive(csp, d);
        assert!(v.contains("'self'") && !v.contains("unsafe-inline") && !v.contains("unsafe-eval"), "{csp}");
    }
    assert_eq!(directive(csp, "connect-src"), "connect-src 'self'");
    assert_eq!(directive(csp, "font-src"), "font-src 'self'");
    assert_eq!(directive(csp, "object-src"), "object-src 'none'");
    assert_eq!(directive(csp, "base-uri"), "base-uri 'none'");
    assert_eq!(directive(csp, "frame-ancestors"), "frame-ancestors 'none'");
    assert_eq!(h[header::CACHE_CONTROL], "no-cache");
    assert_eq!(h["x-content-type-options"], "nosniff");
}

#[tokio::test]
async fn next_redirects_to_root_and_never_off_site() {
    let ws = workspace();
    for uri in ["/next", "/next/", "/next/assets/app.js", "/next//evil.example/x", "/next/%2f%2fevil.example"] {
        let (s, h, _) = send(&ws.app, get(uri)).await;
        assert!(s.is_redirection(), "{uri}: {s}");
        assert_eq!(h[header::LOCATION], "/", "{uri}");
    }
}

#[tokio::test]
async fn the_old_ui_routes_are_gone() {
    let ws = workspace();
    for uri in ["/app.js", "/vendor/motion.min.js"] {
        let (s, _, b) = send(&ws.app, get(uri)).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{uri}");
        assert!(b.is_empty() || !String::from_utf8_lossy(&b).contains("function"), "{uri}");
    }
    let (_, _, b) = send(&ws.app, get("/")).await;
    let html = String::from_utf8(b).unwrap();
    assert!(!html.contains(r#"src="/app.js""#), "the old script is not referenced: {html}");
}

#[tokio::test]
async fn api_routes_still_win_over_the_ui_assets() {
    let ws = workspace();
    let (s, h, b) = send(&ws.app, get("/api/health")).await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("application/json"));
    assert!(String::from_utf8_lossy(&b).contains("\"ok\""));
    let (s, _, _) = send(&ws.app, get("/api/nope")).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn assets_have_types_etags_and_revalidate() {
    let ws = workspace();
    let (s, h, b) = send(&ws.app, get("/assets/app.js")).await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/javascript"));
    assert_eq!(h[header::CACHE_CONTROL], "no-cache");
    let etag = h[header::ETAG].to_str().unwrap().to_string();
    assert!(etag.starts_with('"') && etag.ends_with('"') && !etag.starts_with("W/"), "strong etag: {etag}");
    assert!(!b.is_empty());

    let r = Request::builder()
        .uri("/assets/app.js")
        .header(header::HOST, "127.0.0.1:7930")
        .header(header::IF_NONE_MATCH, &etag)
        .body(Body::empty())
        .unwrap();
    let (s, h2, b2) = send(&ws.app, r).await;
    assert_eq!(s, StatusCode::NOT_MODIFIED);
    assert!(b2.is_empty());
    assert_eq!(h2[header::ETAG].to_str().unwrap(), etag);

    let (s, h, _) = send(&ws.app, get("/assets/app.css")).await;
    assert_eq!(s, StatusCode::OK);
    assert!(h[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/css"));
    let (s, h, _) = send(&ws.app, get("/logo.svg")).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(h[header::CONTENT_TYPE], "image/svg+xml");
}

#[tokio::test]
async fn unknown_assets_and_traversal_are_404() {
    let ws = workspace();
    for uri in [
        "/assets/nope.js",
        "/assets/../Cargo.toml",
        "/../Cargo.toml",
        "/assets/%2e%2e/%2e%2e/Cargo.toml",
        "/%2e%2e/src/main.rs",
        "/assets/..%2f..%2fCargo.toml",
        "/assets/..%5c..%5cCargo.toml",
        "//etc/passwd",
        "/./index.html",
        "/index.html/x",
    ] {
        let (s, _, b) = send(&ws.app, get(uri)).await;
        assert_eq!(s, StatusCode::NOT_FOUND, "{uri}");
        assert!(!String::from_utf8_lossy(&b).contains("[package]"), "{uri}");
    }
}

#[tokio::test]
async fn every_src_and_href_in_the_dist_index_resolves() {
    let ws = workspace();
    let (_, _, b) = send(&ws.app, get("/")).await;
    let html = String::from_utf8(b).unwrap();
    let re = Regex::new(r#"(?:src|href)="([^"]+)""#).unwrap();
    let refs: Vec<String> = re.captures_iter(&html).map(|c| c[1].to_string()).collect();
    assert!(refs.iter().any(|r| r.ends_with("/assets/app.js")), "{refs:?}");
    assert!(refs.iter().any(|r| r.ends_with("/assets/app.css")), "{refs:?}");
    for r in refs {
        assert!(r.starts_with('/') && !r.starts_with("//") && !r.starts_with("/next/"), "local, from the root: {r}");
        let (s, _, _) = send(&ws.app, get(&r)).await;
        assert_eq!(s, StatusCode::OK, "{r}");
    }
}

#[test]
fn no_built_file_loads_from_another_origin() {
    let files = resume::ui::embedded_files();
    assert!(files.iter().any(|(p, _)| *p == "index.html"), "index.html is embedded");
    assert!(files.iter().any(|(p, _)| *p == "assets/app.js"), "app.js is embedded");
    let external = Regex::new(
        r#"(?i)(?:\b(?:src|href)\s*=\s*["']?|url\(\s*["']?|@import\s+(?:url\()?\s*["']?|\bimport\s*\(?\s*["']|\bfrom\s*["'])https?://"#,
    )
    .unwrap();
    for (path, bytes) in files {
        if !(path.ends_with(".js") || path.ends_with(".css") || path.ends_with(".html")) {
            continue;
        }
        let text = String::from_utf8_lossy(bytes);
        if let Some(m) = external.find(&text) {
            panic!("{path} loads from another origin: …{}…", &text[m.start()..(m.end() + 40).min(text.len())]);
        }
    }
}
