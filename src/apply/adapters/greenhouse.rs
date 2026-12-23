//! Greenhouse (D7, D8, D10): `boards.greenhouse.io`, `job-boards.greenhouse.io` and
//! `job-boards.eu.greenhouse.io`, `/{board}/jobs/{id}`; the form is on the listing page.

use super::{segments, slug_ok, Ats, AtsAdapter, Marker};
use crate::apply::fields::{FieldKey, ScannedField};

pub struct Greenhouse;

impl AtsAdapter for Greenhouse {
    fn ats(&self) -> Ats {
        Ats::Greenhouse
    }
    fn label(&self) -> &'static str {
        "Greenhouse"
    }
    fn hosts(&self) -> &'static [&'static str] {
        &["boards.greenhouse.io", "job-boards.greenhouse.io", "job-boards.eu.greenhouse.io"]
    }
    fn match_path(&self, path: &str) -> Option<(String, String)> {
        match segments(path)?.as_slice() {
            [board, "jobs", id] if slug_ok(board) && !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) => Some((board.to_string(), path.to_string())),
            _ => None,
        }
    }
    fn page_markers(&self) -> &'static [Marker] {
        &[Marker::Selector("form#application_form"), Marker::Selector("form#application-form"), Marker::Selector("#grnhse_app")]
    }
    fn form_selector(&self) -> &'static str {
        "form#application_form, form#application-form"
    }
    fn submit_selector(&self) -> &'static str {
        "#submit_app, form#application-form button[type=\"submit\"]"
    }
    fn confirmation_markers(&self) -> &'static [Marker] {
        &[Marker::UrlPath(r"/confirmation/?$"), Marker::Selector("#application_confirmation"), Marker::Text(r"thank you for applying")]
    }
    fn error_markers(&self) -> &'static [Marker] {
        &[Marker::Selector("#error_explanation"), Marker::Selector(".field-error-msg")]
    }
    fn field_error_selector(&self) -> &'static str {
        ".field-error-msg[data-for]"
    }
    fn classify(&self, f: &ScannedField) -> Option<FieldKey> {
        use FieldKey::*;
        Some(match f.name.as_deref()? {
            "first_name" => FirstName,
            "last_name" => LastName,
            "email" => Email,
            "phone" => Phone,
            "job_application[location]" => Location,
            "resume" => Resume,
            "cover_letter" => CoverLetterFile,
            "job_application[gender]" => EeoGender,
            "job_application[race]" => EeoRace,
            "job_application[hispanic_ethnicity]" => EeoHispanicLatino,
            "job_application[veteran_status]" => EeoVeteran,
            "job_application[disability_status]" => EeoDisability,
            _ => return None,
        })
    }
}
