//! Which listings of a run are new matches worth a notification.

use crate::jobsearch::Listing;

/// What the store knew about a listing before this run.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Seen {
    /// Stored before, by URL or by its company/title/location key.
    pub known: bool,
    pub dismissed: bool,
}

/// The new matches among `results` (ranked, already past the hard filters): seen for the first
/// time, not dismissed and scoring at least `min_score`. `seen[i]` belongs to `results[i]`.
/// Best first.
pub fn new_matches<'a>(results: &'a [Listing], seen: &[Seen], min_score: f64) -> Vec<&'a Listing> {
    let mut new: Vec<&Listing> = results
        .iter()
        .zip(seen)
        .filter(|(l, s)| !s.known && !s.dismissed && l.fit >= min_score)
        .map(|(l, _)| l)
        .collect();
    // Stable: equal scores keep the pipeline's order.
    new.sort_by(|a, b| b.fit.total_cmp(&a.fit));
    new
}

/// The listing a notification names: the best new match.
pub fn top<'a>(new: &[&'a Listing]) -> Option<&'a Listing> {
    new.iter().copied().reduce(|best, l| if l.fit > best.fit { l } else { best })
}

/// A native (OS) notification for the desktop app (desktop-shell-macos D4): a title and the
/// mission's name only, never email content. `app_id` lets a click open the window at the item.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Native {
    pub title: String,
    pub body: String,
    pub app_id: Option<String>,
}

/// Where native notifications go: the desktop app installs one; without it they are dropped.
pub type NativeSink = std::sync::Arc<dyn Fn(Native) + Send + Sync>;

static NATIVE_SINK: std::sync::RwLock<Option<NativeSink>> = std::sync::RwLock::new(None);

pub fn set_native_sink(sink: Option<NativeSink>) {
    *NATIVE_SINK.write().unwrap_or_else(|e| e.into_inner()) = sink;
}

/// Send `n` to the desktop app's notifications, if it is listening.
pub fn native(n: Native) {
    let sink = NATIVE_SINK.read().unwrap_or_else(|e| e.into_inner()).clone();
    if let Some(sink) = sink {
        sink(n);
    }
}

/// "New reply" naming the mission.
pub fn reply_notice(mission: &str, app_id: &str) -> Native {
    Native { title: "New reply".into(), body: mission.into(), app_id: Some(app_id.into()) }
}

/// A CAPTCHA only the user can do, naming the company. `on_form`: the rest is filled in.
pub fn captcha_notice(company: &str, app_id: &str, on_form: bool, sending: bool) -> Native {
    let body = if sending {
        "Complete the CAPTCHA in the auto-apply window to finish sending."
    } else if on_form {
        "Complete the CAPTCHA in the auto-apply window, then check the form and press Submit."
    } else {
        "Complete the CAPTCHA in the auto-apply window. Auto-apply then carries on."
    };
    Native { title: format!("{company} needs you"), body: body.into(), app_id: Some(app_id.into()) }
}

/// "Moved to <status>" naming the mission (a Gmail reply moved it in the pipeline).
pub fn status_notice(status: &str, mission: &str, app_id: &str) -> Native {
    Native { title: format!("Moved to {status}"), body: mission.into(), app_id: Some(app_id.into()) }
}
