//! Files saved from the window. macOS never says where a finished download went (wry answers
//! `path: None`), so the folder and name chosen when it starts are remembered by its address and
//! looked up when it ends: that is what the HUD's "Saved to Downloads" message names.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

/// The HUD hears of a finished download as this window event.
pub const EVENT: &str = "bullmastiff:download";

#[derive(Default)]
struct Inner {
    /// Destinations by address, oldest first (the same file can be saved twice at once).
    running: HashMap<String, Vec<PathBuf>>,
    /// The newest saved file: what "Show in Finder" opens.
    last: Option<PathBuf>,
}

#[derive(Default)]
pub struct Downloads(Mutex<Inner>);

/// How a download ended.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Ended {
    pub ok: bool,
    /// The file's name, when known.
    pub file: Option<String>,
}

impl Downloads {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn started(&self, url: &str, destination: PathBuf) {
        self.lock().running.entry(url.to_string()).or_default().push(destination);
    }

    /// `path` is the platform's own answer, used when there is one.
    pub fn finished(&self, url: &str, path: Option<PathBuf>, ok: bool) -> Ended {
        let mut g = self.lock();
        let known = g.running.get_mut(url).filter(|v| !v.is_empty()).map(|v| v.remove(0));
        g.running.retain(|_, v| !v.is_empty());
        let path = path.or(known);
        let file = path.as_ref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned());
        if ok && path.is_some() {
            g.last = path;
        }
        Ended { ok, file }
    }

    /// The newest saved file, while it is still there.
    pub fn last(&self) -> Option<PathBuf> {
        self.lock().last.clone().filter(|p| p.exists())
    }
}

/// The script that hands an event to the HUD page. `detail` is JSON, so nothing in it runs.
pub fn event_script(name: &str, detail: &serde_json::Value) -> String {
    format!("window.dispatchEvent(new CustomEvent({}, {{ detail: {detail} }}))", serde_json::Value::String(name.into()))
}
