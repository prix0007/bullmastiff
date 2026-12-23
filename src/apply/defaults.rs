//! Application defaults (add-auto-apply D14, D15): the user's own explicit answers to work
//! authorisation, sponsorship, notice period, salary expectation and, only when they chose to,
//! self-identification. Stored under the settings key `apply_defaults`; every EEO choice is
//! `null` (left for the user) unless set, and nothing here is ever inferred.

use crate::store::Store;
use anyhow::Result;
use serde::ser::SerializeMap;
use serde::{Serialize, Serializer};
use serde_json::{Map, Value};

pub const SETTINGS_KEY: &str = "apply_defaults";
/// Largest accepted body (bytes).
pub const MAX_BODY: usize = 4 * 1024;
const MAX_TEXT: usize = 60;
const MAX_LABEL: usize = 80;
const TOP_KEYS: [&str; 6] = ["v", "work_authorized", "needs_sponsorship", "notice_period", "salary_expectation", "eeo"];
pub const EEO_KEYS: [&str; 5] = ["gender", "race", "hispanic_latino", "veteran", "disability"];

/// A stored self-identification choice: decline, or one exact option label.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EeoChoice {
    Decline,
    Label(String),
}

impl Serialize for EeoChoice {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        match self {
            EeoChoice::Decline => s.serialize_str("decline"),
            EeoChoice::Label(l) => {
                let mut m = s.serialize_map(Some(1))?;
                m.serialize_entry("label", l)?;
                m.end()
            }
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Eeo {
    pub gender: Option<EeoChoice>,
    pub race: Option<EeoChoice>,
    pub hispanic_latino: Option<EeoChoice>,
    pub veteran: Option<EeoChoice>,
    pub disability: Option<EeoChoice>,
}

impl Eeo {
    pub fn get(&self, key: &str) -> Option<&EeoChoice> {
        match key {
            "gender" => self.gender.as_ref(),
            "race" => self.race.as_ref(),
            "hispanic_latino" => self.hispanic_latino.as_ref(),
            "veteran" => self.veteran.as_ref(),
            "disability" => self.disability.as_ref(),
            _ => None,
        }
    }

    fn slot(&mut self, key: &str) -> Option<&mut Option<EeoChoice>> {
        match key {
            "gender" => Some(&mut self.gender),
            "race" => Some(&mut self.race),
            "hispanic_latino" => Some(&mut self.hispanic_latino),
            "veteran" => Some(&mut self.veteran),
            "disability" => Some(&mut self.disability),
            _ => None,
        }
    }

    pub fn set(&mut self, key: &str, c: Option<EeoChoice>) -> bool {
        match self.slot(key) {
            Some(s) => {
                *s = c;
                true
            }
            None => false,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ApplyDefaults {
    pub v: u8,
    pub work_authorized: Option<bool>,
    pub needs_sponsorship: Option<bool>,
    pub notice_period: Option<String>,
    pub salary_expectation: Option<String>,
    pub eeo: Eeo,
}

impl Default for ApplyDefaults {
    fn default() -> Self {
        ApplyDefaults { v: 1, work_authorized: None, needs_sponsorship: None, notice_period: None, salary_expectation: None, eeo: Eeo::default() }
    }
}

/// One validation problem: the field path (`notice_period`, `eeo.gender`, ...), a code and a sentence.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct DefaultsError {
    pub field: String,
    pub code: &'static str,
    pub message: String,
}

fn err(field: &str, code: &'static str, message: &str) -> DefaultsError {
    DefaultsError { field: field.to_string(), code, message: message.to_string() }
}

/// A one-line answer of 1-60 characters with no link, email or `@` (D14).
pub fn check_text(field: &str, s: &str) -> Option<DefaultsError> {
    let t = s.trim();
    if t.is_empty() {
        return Some(err(field, "empty", "Write an answer, or leave it not set."));
    }
    if t.contains(['\n', '\r']) || t.chars().any(char::is_control) {
        return Some(err(field, "one_line", "Keep it to one line."));
    }
    if t.chars().count() > MAX_TEXT {
        return Some(err(field, "too_long", "Keep it to 60 characters or fewer."));
    }
    let lower = t.to_lowercase();
    if t.contains('@') || lower.contains("://") || lower.contains("www.") {
        return Some(err(field, "no_contact", "Leave out links and email addresses."));
    }
    None
}

fn check_label(field: &str, l: &str) -> Option<DefaultsError> {
    let t = l.trim();
    if t.is_empty() {
        return Some(err(field, "empty", "Type the option exactly as the site shows it."));
    }
    if t.chars().any(char::is_control) || t.chars().count() > MAX_LABEL {
        return Some(err(field, "too_long", "Keep it to 80 characters or fewer, on one line."));
    }
    None
}

fn parse_bool(field: &str, v: &Value, errors: &mut Vec<DefaultsError>) -> Option<bool> {
    match v {
        Value::Null => None,
        Value::Bool(b) => Some(*b),
        _ => {
            errors.push(err(field, "not_boolean", "Choose Yes, No or Not set."));
            None
        }
    }
}

fn parse_text(field: &str, v: &Value, errors: &mut Vec<DefaultsError>) -> Option<String> {
    match v {
        Value::Null => None,
        Value::String(s) => match check_text(field, s) {
            Some(e) => {
                errors.push(e);
                None
            }
            None => Some(s.trim().to_string()),
        },
        _ => {
            errors.push(err(field, "not_text", "Write an answer, or leave it not set."));
            None
        }
    }
}

fn parse_choice(field: &str, v: &Value, errors: &mut Vec<DefaultsError>) -> Option<EeoChoice> {
    match v {
        Value::Null => None,
        Value::String(s) if s == "decline" => Some(EeoChoice::Decline),
        Value::Object(o) if o.len() == 1 && o.get("label").is_some_and(Value::is_string) => {
            let l = o["label"].as_str().unwrap_or("");
            match check_label(field, l) {
                Some(e) => {
                    errors.push(e);
                    None
                }
                None => Some(EeoChoice::Label(l.trim().to_string())),
            }
        }
        _ => {
            errors.push(err(field, "bad_choice", "Choose Not set, Decline to self-identify, or an answer."));
            None
        }
    }
}

impl ApplyDefaults {
    /// Parse and validate a `PUT /api/apply/defaults` body: every problem, with its field path.
    pub fn parse(body: &[u8]) -> Result<ApplyDefaults, Vec<DefaultsError>> {
        if body.len() > MAX_BODY {
            return Err(vec![err("body", "too_large", "The answers are too large (at most 4 KiB).")]);
        }
        let Ok(Value::Object(m)) = serde_json::from_slice::<Value>(body) else {
            return Err(vec![err("body", "bad_request", "Send the answers as a JSON object.")]);
        };
        Self::from_map(&m)
    }

    fn from_map(m: &Map<String, Value>) -> Result<ApplyDefaults, Vec<DefaultsError>> {
        let mut errors = vec![];
        for k in m.keys().filter(|k| !TOP_KEYS.contains(&k.as_str())) {
            errors.push(err(k, "unknown_key", "This isn't one of the application answers."));
        }
        if m.get("v").is_some_and(|v| v.as_u64() != Some(1)) {
            errors.push(err("v", "bad_version", "Only version 1 is supported."));
        }
        let null = Value::Null;
        let mut d = ApplyDefaults {
            v: 1,
            work_authorized: parse_bool("work_authorized", m.get("work_authorized").unwrap_or(&null), &mut errors),
            needs_sponsorship: parse_bool("needs_sponsorship", m.get("needs_sponsorship").unwrap_or(&null), &mut errors),
            notice_period: parse_text("notice_period", m.get("notice_period").unwrap_or(&null), &mut errors),
            salary_expectation: parse_text("salary_expectation", m.get("salary_expectation").unwrap_or(&null), &mut errors),
            eeo: Eeo::default(),
        };
        match m.get("eeo").unwrap_or(&null) {
            Value::Null => {}
            Value::Object(e) => {
                for (k, v) in e {
                    let field = format!("eeo.{k}");
                    if !EEO_KEYS.contains(&k.as_str()) {
                        errors.push(err(&field, "unknown_key", "This isn't one of the self-identification questions."));
                        continue;
                    }
                    let c = parse_choice(&field, v, &mut errors);
                    d.eeo.set(k, c);
                }
            }
            _ => errors.push(err("eeo", "bad_choice", "Self-identification answers are an object.")),
        }
        if errors.is_empty() {
            Ok(d)
        } else {
            Err(errors)
        }
    }

    /// The stored defaults; all not set when nothing is stored (or the stored value is unreadable).
    pub fn load(store: &Store) -> Result<ApplyDefaults> {
        Ok(match store.settings().get(SETTINGS_KEY)? {
            Some(Value::Object(m)) => Self::from_map(&m).unwrap_or_default(),
            _ => ApplyDefaults::default(),
        })
    }

    pub fn save(&self, store: &Store) -> Result<()> {
        store.settings().set(SETTINGS_KEY, &serde_json::to_value(self)?)
    }
}

// ------------------------------------------------------------------ "Let Claude fill every field" (apply-agent A7)

/// The settings key of the fill-all switch: separate from `apply_defaults`, so a defaults save (or
/// the assistant's `settings.set`, which doesn't know this key) never turns it on.
pub const FILL_ALL_KEY: &str = "apply_fill_all";

/// The fill-all switch: off unless the user turned it on with an explicit confirm.
#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct FillAll {
    pub enabled: bool,
    /// When it was last turned on (ms), None while off.
    #[serde(default)]
    pub since_ms: Option<u64>,
}

impl FillAll {
    /// The stored switch; anything unreadable is off.
    pub fn load(s: &Store) -> Result<FillAll> {
        Ok(s.settings().get_as::<FillAll>(FILL_ALL_KEY).ok().flatten().unwrap_or_default())
    }

    pub fn save(s: &Store, enabled: bool) -> Result<FillAll> {
        let v = FillAll { enabled, since_ms: enabled.then(crate::tracker::now_ms) };
        s.settings().set_as(FILL_ALL_KEY, &v)?;
        Ok(v)
    }
}
