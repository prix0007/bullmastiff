//! Ashby (D7, D8, D10): `jobs.ashbyhq.com`, `/{org}/{posting}[/application]`; the form is on
//! `/application`. Its custom fields have UUID names, so labels decide.

use super::{posting_ok, segments, slug_ok, Ats, AtsAdapter, Marker};
use crate::apply::fields::{FieldKey, ScannedField};

pub struct Ashby;

impl AtsAdapter for Ashby {
    fn ats(&self) -> Ats {
        Ats::Ashby
    }
    fn label(&self) -> &'static str {
        "Ashby"
    }
    fn hosts(&self) -> &'static [&'static str] {
        &["jobs.ashbyhq.com"]
    }
    fn match_path(&self, path: &str) -> Option<(String, String)> {
        match segments(path)?.as_slice() {
            [org, posting] | [org, posting, "application"] if slug_ok(org) && posting_ok(posting) => Some((org.to_string(), format!("/{org}/{posting}/application"))),
            _ => None,
        }
    }
    fn page_markers(&self) -> &'static [Marker] {
        &[Marker::Selector("form.ashby-application-form"), Marker::Selector("[class*=\"ashby-application-form\"]")]
    }
    fn form_selector(&self) -> &'static str {
        "form.ashby-application-form, [class*=\"ashby-application-form-container\"] form"
    }
    fn submit_selector(&self) -> &'static str {
        ".ashby-application-form-submit-button"
    }
    fn confirmation_markers(&self) -> &'static [Marker] {
        &[Marker::Selector(".ashby-application-form-success-container"), Marker::Text(r"thanks for submitting your application")]
    }
    fn error_markers(&self) -> &'static [Marker] {
        &[Marker::Selector(".ashby-application-form-field-error"), Marker::Selector("form.ashby-application-form [role=\"alert\"]")]
    }
    fn field_error_selector(&self) -> &'static str {
        ".ashby-application-form-field-error[data-for]"
    }
    fn classify(&self, f: &ScannedField) -> Option<FieldKey> {
        use FieldKey::*;
        Some(match f.name.as_deref()? {
            "_systemfield_name" => FullName,
            "_systemfield_email" => Email,
            "_systemfield_resume" => Resume,
            "_systemfield_location" => Location,
            "_systemfield_eeoc_gender" => EeoGender,
            "_systemfield_eeoc_race" => EeoRace,
            "_systemfield_eeoc_veteran_status" => EeoVeteran,
            "_systemfield_eeoc_disability_status" => EeoDisability,
            _ => return None,
        })
    }
}
