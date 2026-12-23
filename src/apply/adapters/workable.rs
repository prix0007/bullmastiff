//! Workable (D7, D8, D10): `apply.workable.com`, `/{company}/j/{shortcode}/[apply/]`; the form is
//! on `/apply/`. Its questions are `QA_*`, so labels decide.

use super::{posting_ok, segments, slug_ok, Ats, AtsAdapter, Marker};
use crate::apply::fields::{FieldKey, ScannedField};

pub struct Workable;

impl AtsAdapter for Workable {
    fn ats(&self) -> Ats {
        Ats::Workable
    }
    fn label(&self) -> &'static str {
        "Workable"
    }
    fn hosts(&self) -> &'static [&'static str] {
        &["apply.workable.com"]
    }
    fn match_path(&self, path: &str) -> Option<(String, String)> {
        match segments(path)?.as_slice() {
            [company, "j", code] | [company, "j", code, "apply"] if slug_ok(company) && posting_ok(code) => Some((company.to_string(), format!("/{company}/j/{code}/apply/"))),
            _ => None,
        }
    }
    fn page_markers(&self) -> &'static [Marker] {
        &[Marker::Selector("form[data-ui=\"application-form\"]"), Marker::Selector("[data-ui=\"application-form\"]")]
    }
    fn form_selector(&self) -> &'static str {
        "form[data-ui=\"application-form\"]"
    }
    fn submit_selector(&self) -> &'static str {
        "button[data-ui=\"apply-button\"]"
    }
    fn confirmation_markers(&self) -> &'static [Marker] {
        &[Marker::UrlPath(r"/apply/success/?$"), Marker::Selector("[data-ui=\"application-success\"]"), Marker::Text(r"application submitted")]
    }
    fn error_markers(&self) -> &'static [Marker] {
        &[Marker::Selector("[data-ui=\"error\"]"), Marker::Selector("[data-ui=\"field-error\"]")]
    }
    fn field_error_selector(&self) -> &'static str {
        "[data-ui=\"field-error\"][data-for]"
    }
    fn classify(&self, f: &ScannedField) -> Option<FieldKey> {
        use FieldKey::*;
        Some(match f.name.as_deref()? {
            "firstname" => FirstName,
            "lastname" => LastName,
            "email" => Email,
            "phone" => Phone,
            "address" => Location,
            "resume" => Resume,
            "cover_letter" => CoverLetterText,
            _ => return None,
        })
    }
}
