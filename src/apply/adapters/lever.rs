//! Lever (D7, D8, D10): `jobs.lever.co` and `jobs.eu.lever.co`, `/{company}/{posting}[/apply]`;
//! the form is on `/apply`.

use super::{posting_ok, segments, slug_ok, Ats, AtsAdapter, Marker};
use crate::apply::fields::{FieldKey, ScannedField};

pub struct Lever;

fn says_cover_letter(f: &ScannedField) -> bool {
    f.label.to_lowercase().contains("cover letter")
}

impl AtsAdapter for Lever {
    fn ats(&self) -> Ats {
        Ats::Lever
    }
    fn label(&self) -> &'static str {
        "Lever"
    }
    fn hosts(&self) -> &'static [&'static str] {
        &["jobs.lever.co", "jobs.eu.lever.co"]
    }
    fn match_path(&self, path: &str) -> Option<(String, String)> {
        match segments(path)?.as_slice() {
            [company, posting] | [company, posting, "apply"] if slug_ok(company) && posting_ok(posting) => Some((company.to_string(), format!("/{company}/{posting}/apply"))),
            _ => None,
        }
    }
    fn page_markers(&self) -> &'static [Marker] {
        &[Marker::Selector("form#application-form"), Marker::Selector(".application-page"), Marker::Selector(".posting-page")]
    }
    fn form_selector(&self) -> &'static str {
        "form#application-form"
    }
    fn submit_selector(&self) -> &'static str {
        "#btn-submit, form#application-form button[type=\"submit\"]"
    }
    fn confirmation_markers(&self) -> &'static [Marker] {
        &[Marker::UrlPath(r"/thanks/?$"), Marker::Selector(".template-thank-you"), Marker::Text(r"application submitted")]
    }
    fn error_markers(&self) -> &'static [Marker] {
        &[Marker::Selector(".application-error"), Marker::Selector(".error-message")]
    }
    fn field_error_selector(&self) -> &'static str {
        ".error-message[data-for]"
    }
    fn classify(&self, f: &ScannedField) -> Option<FieldKey> {
        use FieldKey::*;
        let name = f.name.as_deref()?;
        if name.starts_with("consent[") {
            return Some(Consent);
        }
        Some(match name {
            "name" => FullName,
            "email" => Email,
            "phone" => Phone,
            "location" => Location,
            "org" => CurrentCompany,
            "urls[LinkedIn]" => Linkedin,
            "urls[GitHub]" => Github,
            "urls[Twitter]" => X,
            "urls[Portfolio]" => Portfolio,
            "urls[Other]" => OtherLink,
            "resume" => Resume,
            "eeo[gender]" => EeoGender,
            "eeo[race]" => EeoRace,
            "eeo[veteran]" => EeoVeteran,
            "eeo[disability]" => EeoDisability,
            _ => return None,
        })
    }
    fn skip(&self, f: &ScannedField) -> bool {
        f.name.as_deref() == Some("comments") && !f.required && !says_cover_letter(f)
    }
}
