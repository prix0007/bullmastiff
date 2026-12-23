//! A small, synchronous Chrome DevTools Protocol client on `tungstenite` (add-auto-apply D2), and
//! the [`Driver`] over it (D4).
//!
//! It connects only to `ws://127.0.0.1:<port>` (no TLS, no other host), speaks JSON-RPC
//! (`{id, method, params, sessionId}`), matches answers by id and queues events. Every call has a
//! deadline; the socket is read with a short timeout so the session's cancel flag is seen within
//! a few milliseconds. Only the CDP methods listed in D4 appear in this module (a test checks).

use super::driver::{Driver, DriverError, PageInfo, MAX_SCREENSHOT};
use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::ErrorKind;
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tungstenite::handshake::HandshakeError;
use tungstenite::{Message, WebSocket};
use url::Url;

/// How long one socket read waits before the cancel flag and the deadline are checked again.
const POLL: Duration = Duration::from_millis(10);
/// Events kept while nobody waits for them (oldest dropped first).
const MAX_EVENTS: usize = 512;
/// Calls without a deadline of their own (uploads, screenshots, focus).
const SHORT_CALL: Duration = Duration::from_secs(10);
/// Largest message accepted from the browser (a 5 MiB screenshot is about 6.7 MiB of base64).
const MAX_MESSAGE: usize = 8 * 1024 * 1024;
/// The only events the client keeps; everything else (console output, say) is dropped.
const KEPT_EVENTS: [&str; 2] = ["Page.loadEventFired", "Page.frameNavigated"];

/// An event the browser sent.
#[derive(Clone, Debug)]
pub struct CdpEvent {
    pub method: String,
    pub params: Value,
    pub session_id: Option<String>,
}

pub struct Cdp {
    ws: WebSocket<TcpStream>,
    next_id: u64,
    events: VecDeque<CdpEvent>,
    cancel: Arc<AtomicBool>,
    closed: bool,
}

fn loopback(url: &str) -> Result<SocketAddr, DriverError> {
    let refuse = || DriverError::Unavailable("the browser's debugging address must be ws://127.0.0.1".into());
    let u = Url::parse(url).map_err(|_| refuse())?;
    if u.scheme() != "ws" || u.host_str() != Some("127.0.0.1") {
        return Err(refuse());
    }
    let port = u.port().ok_or_else(refuse)?;
    Ok(SocketAddr::from(([127, 0, 0, 1], port)))
}

impl Cdp {
    /// Connect to a DevTools WebSocket on 127.0.0.1 (anything else is refused before any I/O).
    pub fn connect(ws_url: &str, cancel: Arc<AtomicBool>, deadline: Instant) -> Result<Cdp, DriverError> {
        let addr = loopback(ws_url)?;
        let left = deadline.saturating_duration_since(Instant::now()).max(Duration::from_millis(1));
        let stream = TcpStream::connect_timeout(&addr, left).map_err(|_| DriverError::Unavailable("couldn't connect to the browser".into()))?;
        let _ = stream.set_nodelay(true);
        stream.set_read_timeout(Some(POLL)).map_err(|e| DriverError::Protocol(e.kind().to_string()))?;
        let config = tungstenite::protocol::WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE)).max_frame_size(Some(MAX_MESSAGE));
        let mut attempt = tungstenite::client::client_with_config(ws_url, stream, Some(config));
        let ws = loop {
            match attempt {
                Ok((ws, _)) => break ws,
                Err(HandshakeError::Interrupted(mid)) => {
                    if cancel.load(Ordering::SeqCst) {
                        return Err(DriverError::Cancelled);
                    }
                    if Instant::now() >= deadline {
                        return Err(DriverError::Timeout("browser connect"));
                    }
                    attempt = mid.handshake();
                }
                Err(HandshakeError::Failure(_)) => return Err(DriverError::Unavailable("the browser refused the debugging connection".into())),
            }
        };
        Ok(Cdp { ws, next_id: 0, events: VecDeque::new(), cancel, closed: false })
    }

    fn check(&self, deadline: Instant, step: &'static str) -> Result<(), DriverError> {
        if self.cancel.load(Ordering::SeqCst) {
            return Err(DriverError::Cancelled);
        }
        if self.closed {
            return Err(DriverError::Closed);
        }
        if Instant::now() >= deadline {
            return Err(DriverError::Timeout(step));
        }
        Ok(())
    }

    /// Read one message, or None when the read timed out (the caller loops).
    fn read_one(&mut self) -> Result<Option<Value>, DriverError> {
        match self.ws.read() {
            Ok(Message::Text(t)) => Ok(serde_json::from_str(t.as_str()).ok()),
            Ok(Message::Close(_)) => {
                self.closed = true;
                Err(DriverError::Closed)
            }
            Ok(_) => Ok(None),
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => Ok(None),
            Err(_) => {
                self.closed = true;
                Err(DriverError::Closed)
            }
        }
    }

    fn queue(&mut self, v: Value) {
        if let Some(method) = v.get("method").and_then(Value::as_str).filter(|m| KEPT_EVENTS.contains(m)) {
            if self.events.len() >= MAX_EVENTS {
                self.events.pop_front();
            }
            let session_id = v.get("sessionId").and_then(Value::as_str).map(String::from);
            self.events.push_back(CdpEvent { method: method.to_string(), params: v.get("params").cloned().unwrap_or(Value::Null), session_id });
        }
    }

    /// Call `method` (on `session` when given) and wait for its answer until `deadline`.
    pub fn call(&mut self, method: &'static str, params: Value, session: Option<&str>, deadline: Instant) -> Result<Value, DriverError> {
        self.check(deadline, method)?;
        self.next_id += 1;
        let id = self.next_id;
        let mut msg = json!({ "id": id, "method": method, "params": params });
        if let Some(s) = session {
            msg["sessionId"] = json!(s);
        }
        if self.ws.send(Message::text(msg.to_string())).is_err() {
            self.closed = true;
            return Err(DriverError::Closed);
        }
        loop {
            self.check(deadline, method)?;
            let Some(v) = self.read_one()? else { continue };
            if v.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(e) = v.get("error") {
                    let m: String = e.get("message").and_then(Value::as_str).unwrap_or("error").chars().take(120).collect();
                    return Err(DriverError::Protocol(format!("{method}: {m}")));
                }
                return Ok(v.get("result").cloned().unwrap_or(Value::Null));
            }
            self.queue(v);
        }
    }

    /// Wait for an event (already queued or still to come) of `method` on `session`.
    pub fn wait_event(&mut self, method: &'static str, session: Option<&str>, deadline: Instant) -> Result<CdpEvent, DriverError> {
        let matches = |e: &CdpEvent| e.method == method && (session.is_none() || e.session_id.as_deref() == session);
        loop {
            if let Some(i) = self.events.iter().position(matches) {
                let e = self.events.remove(i).expect("the index exists");
                return Ok(e);
            }
            self.check(deadline, method)?;
            if let Some(v) = self.read_one()? {
                self.queue(v);
            }
        }
    }

    /// How many events are queued (tests: the client stays bounded).
    pub fn queued_events(&self) -> usize {
        self.events.len()
    }

    /// Forget queued events of `method` (before a navigation, so an old load event isn't taken).
    pub fn drop_events(&mut self, method: &str) {
        self.events.retain(|e| e.method != method);
    }

    pub fn close(&mut self) {
        if !self.closed {
            let _ = self.ws.close(None);
            let _ = self.ws.flush();
            self.closed = true;
        }
    }
}

/// Something kept alive as long as the page (the real browser's child-process guard).
pub type Keepalive = Box<dyn Send>;

/// The [`Driver`] over CDP: the browser connection, attached (flattened) to one page target.
pub struct CdpPage {
    cdp: Cdp,
    session: String,
    /// D22: uploads only into a document on this host (`host[:port]`), once set.
    host: Option<String>,
    _keep: Option<Keepalive>,
}

impl CdpPage {
    /// Attach to the browser's `about:blank` window (the page it was launched with; else the first
    /// page target) and enable the Page and Runtime domains on it.
    pub fn attach(mut cdp: Cdp, _cancel: Arc<AtomicBool>, deadline: Instant) -> Result<CdpPage, DriverError> {
        let targets = cdp.call("Target.getTargets", json!({}), None, deadline)?;
        let pages: Vec<&Value> = targets["targetInfos"].as_array().map(|ts| ts.iter().filter(|t| t["type"] == "page").collect()).unwrap_or_default();
        let target = pages
            .iter()
            .find(|t| t["url"] == "about:blank")
            .or_else(|| pages.first())
            .and_then(|t| t["targetId"].as_str())
            .ok_or_else(|| DriverError::Protocol("the browser has no page to attach to".into()))?
            .to_string();
        let attached = cdp.call("Target.attachToTarget", json!({ "targetId": target, "flatten": true }), None, deadline)?;
        let session = attached["sessionId"].as_str().ok_or_else(|| DriverError::Protocol("no session for the page".into()))?.to_string();
        cdp.call("Page.enable", json!({}), Some(&session), deadline)?;
        cdp.call("Runtime.enable", json!({}), Some(&session), deadline)?;
        Ok(CdpPage { cdp, session, host: None, _keep: None })
    }

    /// Keep `k` (the browser process guard) alive as long as this page.
    pub fn keep(mut self, k: Keepalive) -> Self {
        self._keep = Some(k);
        self
    }

    fn evaluate(&mut self, expression: &str, deadline: Instant) -> Result<Value, DriverError> {
        let params = json!({ "expression": expression, "returnByValue": true, "awaitPromise": true, "userGesture": false });
        let session = self.session.clone();
        let r = self.cdp.call("Runtime.evaluate", params, Some(&session), deadline)?;
        if r.get("exceptionDetails").is_some() {
            // Never the exception text: it may quote the page.
            return Err(DriverError::Protocol(super::driver::SCRIPT_FAILED.into()));
        }
        Ok(r["result"].get("value").cloned().unwrap_or(Value::Null))
    }
}

impl Driver for CdpPage {
    fn open(&mut self, url: &Url, deadline: Instant) -> Result<PageInfo, DriverError> {
        let session = self.session.clone();
        self.cdp.drop_events("Page.loadEventFired");
        let r = self.cdp.call("Page.navigate", json!({ "url": url.as_str() }), Some(&session), deadline)?;
        if r.get("errorText").and_then(Value::as_str).is_some_and(|e| !e.is_empty()) {
            return Err(DriverError::Protocol("the page could not be loaded".into()));
        }
        self.cdp.wait_event("Page.loadEventFired", Some(&session), deadline).map_err(|e| match e {
            DriverError::Timeout(_) => DriverError::Timeout("navigation"),
            other => other,
        })?;
        self.info()
    }

    fn info(&mut self) -> Result<PageInfo, DriverError> {
        let v = self.evaluate("({url: location.href, title: document.title, ready: document.readyState === 'complete'})", Instant::now() + SHORT_CALL)?;
        let url = v["url"].as_str().and_then(|u| Url::parse(u).ok()).ok_or_else(|| DriverError::Protocol("the page has no address".into()))?;
        Ok(PageInfo { url, title: v["title"].as_str().unwrap_or("").chars().take(200).collect(), ready: v["ready"].as_bool().unwrap_or(false) })
    }

    fn eval(&mut self, script: &str, arg: &Value, deadline: Instant) -> Result<Value, DriverError> {
        self.evaluate(&format!("({script})({arg})"), deadline)
    }

    fn set_files(&mut self, selector: &str, paths: &[PathBuf]) -> Result<(), DriverError> {
        let deadline = Instant::now() + SHORT_CALL;
        let session = self.session.clone();
        let doc = self.cdp.call("DOM.getDocument", json!({ "depth": 0 }), Some(&session), deadline)?;
        let root = doc["root"]["nodeId"].as_i64().ok_or_else(|| DriverError::Protocol("no document".into()))?;
        if let Some(want) = &self.host {
            let at = doc["root"]["documentURL"].as_str().and_then(|u| Url::parse(u).ok()).map(|u| match (u.host_str(), u.port()) {
                (Some(h), Some(p)) => format!("{h}:{p}"),
                (Some(h), None) => h.to_string(),
                _ => String::new(),
            });
            if at.as_deref() != Some(want.as_str()) {
                return Err(DriverError::Protocol("the page left the application's site".into()));
            }
        }
        let found = self.cdp.call("DOM.querySelector", json!({ "nodeId": root, "selector": selector }), Some(&session), deadline)?;
        let node = found["nodeId"].as_i64().filter(|n| *n > 0).ok_or_else(|| DriverError::Protocol("the file input is gone".into()))?;
        let files: Vec<String> = paths.iter().map(|p| p.to_string_lossy().into_owned()).collect();
        self.cdp.call("DOM.setFileInputFiles", json!({ "files": files, "nodeId": node }), Some(&session), deadline)?;
        Ok(())
    }

    fn screenshot(&mut self) -> Result<Vec<u8>, DriverError> {
        let session = self.session.clone();
        let r = self.cdp.call("Page.captureScreenshot", json!({ "format": "png" }), Some(&session), Instant::now() + SHORT_CALL)?;
        let data = r["data"].as_str().ok_or_else(|| DriverError::Protocol("no screenshot".into()))?;
        if data.len() > MAX_SCREENSHOT / 3 * 4 + 4 {
            return Err(DriverError::Protocol("the screenshot is too large".into()));
        }
        let png = base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| DriverError::Protocol("a bad screenshot".into()))?;
        if png.len() > MAX_SCREENSHOT || !png.starts_with(b"\x89PNG") {
            return Err(DriverError::Protocol("a bad screenshot".into()));
        }
        Ok(png)
    }

    fn lock_host(&mut self, host: &str) {
        self.host = Some(host.to_string());
    }

    fn bring_to_front(&mut self) -> Result<(), DriverError> {
        let session = self.session.clone();
        self.cdp.call("Page.bringToFront", json!({}), Some(&session), Instant::now() + SHORT_CALL)?;
        Ok(())
    }

    fn close(&mut self) {
        // The cancel flag may be set: close regardless, without waiting long.
        let was = self.cdp.cancel.swap(false, Ordering::SeqCst);
        let _ = self.cdp.call("Browser.close", json!({}), None, Instant::now() + Duration::from_millis(500));
        if was {
            self.cdp.cancel.store(true, Ordering::SeqCst);
        }
        self.cdp.close();
    }
}
