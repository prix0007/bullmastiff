//! ATS detection by URL only (add-auto-apply D7): pure matching, no network. Anything the four
//! adapters don't recognise is unsupported, including boards embedded on company sites.
//!
//! The test hook: with both `RESUME_ALLOW_PRIVATE_FETCH=1` and
//! `RESUME_APPLY_FIXTURE_ORIGIN=http://127.0.0.1:<port>`, `<origin>/ats/{ats}/<real path>` is
//! matched as `{ats}` with its real path, and its target host is `127.0.0.1:<port>`. Without both,
//! loopback and private hosts are never detected.

use super::adapters::{adapter, Ats, Listing};
use url::Url;

/// Longest company name shown on the Submit button.
pub const MAX_COMPANY: usize = 60;

#[derive(Clone, Debug, Default)]
pub struct DetectEnv {
    /// `http://127.0.0.1:<port>`, set only when both test switches are on.
    fixture_origin: Option<(u16, String)>,
}

impl DetectEnv {
    /// Production: no fixture origin.
    pub fn none() -> Self {
        DetectEnv::default()
    }

    pub fn from_env() -> Self {
        Self::from_vars(|k| std::env::var(k).ok())
    }

    pub fn from_vars(get: impl Fn(&str) -> Option<String>) -> Self {
        let private = crate::core::release::private_fetch_allowed(get("RESUME_ALLOW_PRIVATE_FETCH").as_deref(), crate::core::release::shipped());
        let origin = get("RESUME_APPLY_FIXTURE_ORIGIN").and_then(|o| Url::parse(o.trim()).ok()).filter(|u| {
            u.scheme() == "http" && u.host_str() == Some("127.0.0.1") && u.port().is_some() && matches!(u.path(), "" | "/") && u.query().is_none()
        });
        let fixture_origin = match (private, origin) {
            (true, Some(u)) => u.port().map(|p| (p, format!("127.0.0.1:{p}"))),
            _ => None,
        };
        DetectEnv { fixture_origin }
    }
}

/// The supported listing behind `url`, or None (`unsupported_site`).
pub fn detect(url: &str, env: &DetectEnv) -> Option<Listing> {
    let u = Url::parse(url.trim()).ok()?;
    if let Some(l) = fixture(&u, env) {
        return Some(l);
    }
    Ats::ALL.into_iter().find_map(|a| adapter(a).match_url(&u))
}

fn fixture(u: &Url, env: &DetectEnv) -> Option<Listing> {
    let (port, host) = env.fixture_origin.as_ref()?;
    if u.scheme() != "http" || u.host_str() != Some("127.0.0.1") || u.port() != Some(*port) || !u.username().is_empty() {
        return None;
    }
    let rest = u.path().strip_prefix("/ats/")?;
    let (name, real) = rest.split_once('/')?;
    let ats = Ats::parse(name)?;
    let real_path = format!("/{real}");
    let (employer, apply_path) = adapter(ats).match_path(&real_path)?;
    let apply_url = if apply_path == real_path { u.clone() } else { Url::parse(&format!("http://{host}/ats/{name}{apply_path}")).ok()? };
    Some(Listing { ats, listing_url: u.clone(), apply_url, target_host: host.clone(), employer })
}

/// "Submit application to <Company>": the listing's company when known, else the employer slug
/// title-cased (`demo-robotics` -> "Demo Robotics"), at most [`MAX_COMPANY`] characters.
pub fn company_for(source_company: Option<&str>, employer: &str) -> String {
    let name = match source_company.map(str::trim).filter(|c| !c.is_empty()) {
        Some(c) => c.split_whitespace().collect::<Vec<_>>().join(" "),
        None => employer
            .split(['-', '_'])
            .filter(|w| !w.is_empty())
            .map(|w| {
                let mut c = w.chars();
                c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
            })
            .collect::<Vec<_>>()
            .join(" "),
    };
    name.chars().take(MAX_COMPANY).collect()
}
