//! Diagnostics and data import (desktop-core-portable D3, D7).
//!
//! - `GET /api/system[?deep=1]`: [`crate::core::system::report`] for this server's folders, the
//!   same report `resume doctor --json` prints (redacted). 404 until the server enables it.
//! - `POST /api/migrate {from, to, dry_run?, with_browser_profile?, cache?, force_live?}`: copy
//!   an existing data folder into a new, empty one ([`crate::cli::migrate`]). The answer is an
//!   event stream: `progress` events (`{step, message}`), then one `done` (the outcome) or one
//!   `error` (`{message}`). Paths must be absolute. A request never targets a non-empty folder,
//!   so this server's own data folder is always refused. Nothing calls it on its own.

use crate::cli::migrate::{self, MigrateOpts};
use crate::server::{bad, internal, ApiError, ApiResult, AppState};
use axum::extract::{Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::sse::{Event, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::convert::Infallible;
use std::path::PathBuf;
use tokio_stream::wrappers::ReceiverStream;
use tokio_stream::StreamExt;

pub fn routes() -> Router<AppState> {
    Router::new().route("/api/system", get(system)).route("/api/migrate", post(migrate_data))
}

#[derive(Deserialize)]
struct SystemQuery {
    #[serde(default)]
    deep: Option<String>,
}

async fn system(State(st): State<AppState>, Query(q): Query<SystemQuery>) -> ApiResult<Json<Value>> {
    let cfg = st.system().cloned().ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "the system report is not enabled".into()))?;
    let deep = matches!(q.deep.as_deref(), Some("1" | "true"));
    let report = tokio::task::spawn_blocking(move || crate::core::system::report(&cfg, deep)).await.map_err(internal)?;
    Ok(Json(serde_json::to_value(report).map_err(internal)?))
}

#[derive(Deserialize)]
struct MigrateBody {
    from: PathBuf,
    to: PathBuf,
    #[serde(default)]
    cache: Option<PathBuf>,
    #[serde(default)]
    dry_run: bool,
    #[serde(default)]
    with_browser_profile: bool,
    #[serde(default)]
    force_live: bool,
    /// Ports to probe for a running source server (tests); default `resume serve`'s.
    #[serde(default)]
    live_ports: Vec<u16>,
}

/// This server's own port, from the Host header: it answers /api/health itself, so it is never
/// mistaken for the source's server.
fn own_port(headers: &HeaderMap) -> Option<u16> {
    headers.get(header::HOST)?.to_str().ok()?.rsplit_once(':')?.1.parse().ok()
}

async fn migrate_data(headers: HeaderMap, Json(b): Json<MigrateBody>) -> ApiResult<Response> {
    for (what, p) in [("from", &b.from), ("to", &b.to)] {
        if !p.is_absolute() {
            return Err(bad(format!("`{what}` must be a full path")));
        }
    }
    if b.cache.as_ref().is_some_and(|c| !c.is_absolute()) {
        return Err(bad("`cache` must be a full path"));
    }
    let own = own_port(&headers);
    let mut opts = MigrateOpts::new(b.from, b.to);
    opts.cache = b.cache;
    opts.dry_run = b.dry_run;
    opts.with_browser_profile = b.with_browser_profile;
    opts.force_live = b.force_live;
    if !b.live_ports.is_empty() {
        opts.live_ports = b.live_ports;
    }
    opts.live_ports.retain(|p| Some(*p) != own);

    let (tx, rx) = tokio::sync::mpsc::channel::<Event>(64);
    tokio::task::spawn_blocking(move || {
        let send = |e: Event| {
            let _ = tx.blocking_send(e);
        };
        let result = migrate::run(&opts, &mut |p| send(Event::default().event("progress").data(serde_json::to_string(p).unwrap_or_else(|_| "{}".into()))));
        match result {
            Ok(o) => send(Event::default().event("done").data(serde_json::to_string(&o).unwrap_or_else(|_| "{}".into()))),
            Err(e) => {
                eprintln!("migrate-data: {e:#}");
                send(Event::default().event("error").data(json!({ "message": format!("{e:#}") }).to_string()))
            }
        }
    });
    let stream = ReceiverStream::new(rx).map(Ok::<_, Infallible>);
    let mut res = Sse::new(stream).into_response();
    res.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(res)
}
