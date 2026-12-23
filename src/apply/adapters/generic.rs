//! The generic adapter (apply-agent A1): any https application form the four ATS adapters don't
//! match (SmartRecruiters, Workday-like multi-step pages, company career pages). Page markers decide
//! that a form is there; the largest form on the page is read; Next/Continue moves between pages
//! (A6) and the final submit is found by its text. It has no field-name table: the shared
//! heuristics and Claude (A3) decide.

use super::{segments, slug_ok, Ats, AtsAdapter, Listing, Marker};
use crate::apply::fields::{FieldKey, ScannedField};
use url::Url;

pub struct Generic;

/// desktop-security-hardening D4: the catalogue portal whose terms forbid automation that `host`
/// is, or is a subdomain of (`www.` dropped from the portal's own host). A host that only shares a
/// suffix (`notlinkedin.example`) is not one.
pub fn no_automation_portal(host: &str) -> Option<&'static crate::portals::Portal> {
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    crate::portals::catalogue().iter().filter(|p| p.no_automation).find(|p| {
        let Some(own) = Url::parse(&p.url).ok().and_then(|u| u.host_str().map(str::to_ascii_lowercase)) else { return false };
        let base = own.strip_prefix("www.").unwrap_or(&own);
        host == base || host.strip_suffix(base).is_some_and(|rest| rest.ends_with('.'))
    })
}

/// A Next or Continue button (A6), matched against the button's trimmed text.
pub const NEXT_RE: &str = r"^(next|next step|next page|continue|save (and|&) continue|save & next|proceed)\b";
/// Buttons the agent's Next pick may never be (apply-agent-context B): back, cancel, save for
/// later, delete, sign out and the like.
pub const AVOID_RE: &str = r"^(back|previous|prev|cancel|close|save (for later|draft|and exit|& exit)|save$|delete|remove|withdraw|discard|sign|log ?out|upload|attach|add( another)?|clear|reset|edit|print|share|confirm|send|done|agree|accept|certify|register|pay|place|apply|book)\b";
/// What the agent's Next pick must read like (review round 1): a forward step, never "Confirm",
/// "Send" or anything else that could be the end of the form. An allowlist, with [`AVOID_RE`].
pub const PICK_RE: &str = r"^(next|continue|proceed|review|go to|save (and|&) (continue|next)|step \d|to step)\b";
/// The final submit button (A1): never clicked except by the Submit command (D19).
pub const FINAL_RE: &str = r"submit|^apply\b|apply now|send (my |your )?application|finish|complete (my |your )?application";

impl AtsAdapter for Generic {
    fn ats(&self) -> Ats {
        Ats::Generic
    }
    fn label(&self) -> &'static str {
        "Other site"
    }
    fn hosts(&self) -> &'static [&'static str] {
        &[]
    }
    /// Under the fixture origin only (`/ats/generic/<employer>/...`): the path itself, the employer
    /// being its first segment.
    fn match_path(&self, path: &str) -> Option<(String, String)> {
        let segs = segments(path)?;
        let employer = segs.first().filter(|e| slug_ok(e))?;
        Some((employer.to_string(), path.to_string()))
    }
    /// A1: an https listing on a public-looking host that none of the four ATS adapters serves,
    /// with no credentials and the default port. The employer is the host's main label.
    fn match_url(&self, url: &Url) -> Option<Listing> {
        if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
            return None;
        }
        let host = match url.host()? {
            url::Host::Domain(d) => d.to_ascii_lowercase(),
            _ => return None,
        };
        // Never an ATS host or one of its subdomains (the four adapters decide there), and never a
        // private or reserved name (A1: a public host).
        const PRIVATE: [&str; 8] = [".local", ".localhost", ".internal", ".lan", ".home.arpa", ".test", ".invalid", ".corp"];
        if !host.contains('.') || host == "localhost" || PRIVATE.iter().any(|p| host.ends_with(p)) || super::ats_hosts().any(|h| host == h || host.ends_with(&format!(".{}", h.trim_start_matches("job-boards.").trim_start_matches("boards.").trim_start_matches("jobs.").trim_start_matches("apply.")))) {
            return None;
        }
        // D4: never a job board whose terms forbid automated forms.
        if no_automation_portal(&host).is_some() {
            return None;
        }
        let labels: Vec<&str> = host.split('.').filter(|l| !l.is_empty()).collect();
        let skip = ["www", "careers", "jobs", "apply", "boards", "job-boards", "career", "hire", "recruiting", "talent"];
        let employer = labels.iter().rev().skip(1).rev().find(|l| !skip.contains(l)).or(labels.first()).map(|l| l.to_string()).unwrap_or_default();
        Some(Listing { ats: Ats::Generic, listing_url: url.clone(), apply_url: url.clone(), target_host: host, employer })
    }
    fn page_markers(&self) -> &'static [Marker] {
        &[
            Marker::Selector("form :is(input[type=\"email\"], input[type=\"tel\"], input[type=\"file\"], textarea, select, input[type=\"radio\"])"),
            Marker::Selector("[role=\"form\"] :is(input[type=\"email\"], input[type=\"tel\"], input[type=\"file\"], textarea, select, input[type=\"radio\"])"),
            // An application built without a form element.
            Marker::Selector("main:not(:has(form, [role=\"form\"])) :is(input[type=\"email\"], input[type=\"tel\"], input[type=\"file\"], textarea)"),
        ]
    }
    fn form_selector(&self) -> &'static str {
        "form, [role=\"form\"], main:not(:has(form, [role=\"form\"]))"
    }
    fn submit_selector(&self) -> &'static str {
        "button[type=\"submit\"], input[type=\"submit\"], button:not([type]), main:not(:has(form, [role=\"form\"])) button[type=\"button\"]"
    }
    fn confirmation_markers(&self) -> &'static [Marker] {
        &[
            Marker::UrlPath(r"/(thanks|thank-you|thankyou|confirmation|success|submitted)/?$"),
            Marker::Text(r"thank you for (applying|your application)|application (has been |was )?(received|submitted)"),
        ]
    }
    fn error_markers(&self) -> &'static [Marker] {
        &[Marker::Selector("[role=\"alert\"]"), Marker::Selector(".error, .errors, .field-error")]
    }
    fn field_error_selector(&self) -> &'static str {
        "[data-for].error, [data-for].field-error"
    }
    fn classify(&self, _f: &ScannedField) -> Option<FieldKey> {
        None
    }
    fn steps(&self) -> Option<(&'static str, &'static str)> {
        Some((NEXT_RE, FINAL_RE))
    }
    fn pick_largest_form(&self) -> bool {
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn matches(u: &str) -> bool {
        Generic.match_url(&Url::parse(u).unwrap()).is_some()
    }

    /// desktop-security-hardening D4: every `no_automation` portal and its subdomains are refused.
    #[test]
    fn no_automation_portals_and_their_subdomains_are_refused() {
        let hosts: Vec<String> = crate::portals::catalogue()
            .iter()
            .filter(|p| p.no_automation)
            .map(|p| {
                let h = Url::parse(&p.url).unwrap().host_str().unwrap().to_string();
                h.strip_prefix("www.").map(str::to_string).unwrap_or(h)
            })
            .collect();
        assert!(hosts.len() >= 10, "the catalogue marks the big boards: {hosts:?}");
        for h in &hosts {
            for u in [format!("https://{h}/jobs/view/1001"), format!("https://www.{h}/jobs/1001"), format!("https://uk.{h}/viewjob?jk=1"), format!("https://{}/jobs/1", h.to_ascii_uppercase())] {
                assert!(!matches(&u), "{u} is on a no_automation portal");
                assert!(no_automation_portal(Url::parse(&u).unwrap().host_str().unwrap()).is_some(), "{u}");
            }
        }
        assert_eq!(no_automation_portal("www.linkedin.com").map(|p| p.id.as_str()), Some("linkedin"));
    }

    /// A host that only shares a suffix (or a prefix) with a no-automation portal is still accepted.
    #[test]
    fn look_alike_hosts_are_accepted() {
        for u in ["https://notlinkedin.example/jobs/1", "https://careers.notindeed.com/jobs/1", "https://linkedin.com.sample.example/jobs/1", "https://jobs.sample.example/indeed.com"] {
            assert!(matches(u), "{u} is not a no_automation portal");
            assert!(no_automation_portal(Url::parse(u).unwrap().host_str().unwrap()).is_none(), "{u}");
        }
        // An ordinary company site is unchanged.
        assert!(matches("https://careers.sample.example.com/jobs/ui-engineer"));
    }
}
