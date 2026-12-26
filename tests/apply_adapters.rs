//! add-auto-apply A4 (design D7-D10): ATS detection by URL (no network), the adapters' markers
//! and name tables, the shared field classifier, and the page scripts' hygiene. The field lists
//! are the contract's scanned Greenhouse form and the D29 tables in `apply::fake`.

use resume::apply::adapters::{self, adapter, Ats, Marker};
use resume::apply::detect::{company_for, detect, DetectEnv};
use resume::apply::fake;
use resume::apply::fields::{classify, Control, FieldGroup, FieldKey, ScannedField};
use std::path::PathBuf;

fn none() -> DetectEnv {
    DetectEnv::none()
}

#[test]
fn every_d7_row_resolves_with_its_apply_url_host_and_employer() {
    let rows = [
        ("https://boards.greenhouse.io/demo-robotics/jobs/4001", Ats::Greenhouse, "https://boards.greenhouse.io/demo-robotics/jobs/4001", "boards.greenhouse.io", "demo-robotics"),
        ("https://job-boards.greenhouse.io/demo-robotics/jobs/4001/", Ats::Greenhouse, "https://job-boards.greenhouse.io/demo-robotics/jobs/4001/", "job-boards.greenhouse.io", "demo-robotics"),
        ("https://job-boards.eu.greenhouse.io/demo_robotics/jobs/4001?gh_src=x", Ats::Greenhouse, "https://job-boards.eu.greenhouse.io/demo_robotics/jobs/4001?gh_src=x", "job-boards.eu.greenhouse.io", "demo_robotics"),
        ("https://jobs.lever.co/demo-robotics/0001", Ats::Lever, "https://jobs.lever.co/demo-robotics/0001/apply", "jobs.lever.co", "demo-robotics"),
        ("https://jobs.eu.lever.co/demo-robotics/a1b2-c3d4/apply", Ats::Lever, "https://jobs.eu.lever.co/demo-robotics/a1b2-c3d4/apply", "jobs.eu.lever.co", "demo-robotics"),
        ("https://jobs.ashbyhq.com/demo-robotics/7d1e-0001", Ats::Ashby, "https://jobs.ashbyhq.com/demo-robotics/7d1e-0001/application", "jobs.ashbyhq.com", "demo-robotics"),
        ("https://jobs.ashbyhq.com/demo-robotics/7d1e-0001/application", Ats::Ashby, "https://jobs.ashbyhq.com/demo-robotics/7d1e-0001/application", "jobs.ashbyhq.com", "demo-robotics"),
        ("https://apply.workable.com/demo-robotics/j/ABC123/", Ats::Workable, "https://apply.workable.com/demo-robotics/j/ABC123/apply/", "apply.workable.com", "demo-robotics"),
        ("https://apply.workable.com/demo-robotics/j/ABC123/apply/", Ats::Workable, "https://apply.workable.com/demo-robotics/j/ABC123/apply/", "apply.workable.com", "demo-robotics"),
    ];
    for (url, ats, apply, host, employer) in rows {
        let l = detect(url, &none()).unwrap_or_else(|| panic!("{url} is supported"));
        assert_eq!(l.ats, ats, "{url}");
        assert_eq!(l.apply_url.as_str(), apply, "{url}");
        assert_eq!(l.target_host, host, "{url}");
        assert_eq!(l.employer, employer, "{url}");
        assert_eq!(l.listing_url.as_str(), url, "{url}");
    }
}

#[test]
fn embeds_other_boards_and_plain_http_are_unsupported() {
    // apply-agent A1: any other https host is the generic adapter's, never one of the four.
    for url in ["https://careers.example.com/jobs?gh_jid=123", "https://demo.wd5.myworkdayjobs.com/en-US/careers/job/x", "https://jobs.lever.co.evil.example.com/demo/0001"] {
        assert_eq!(detect(url, &none()).map(|l| l.ats), Some(Ats::Generic), "{url}");
    }
    for url in [
        "http://jobs.lever.co/demo-robotics/0001",
        "https://boards.greenhouse.io/demo-robotics",
        "https://boards.greenhouse.io/demo-robotics/jobs/abc",
        "https://jobs.lever.co/demo-robotics",
        "https://jobs.lever.co/demo-robotics/0001/apply/extra",
        "https://jobs.ashbyhq.com/demo-robotics",
        "https://apply.workable.com/demo-robotics/",
        "https://jobs.lever.co:8443/demo-robotics/0001",
        "https://user@jobs.lever.co/demo-robotics/0001",
        "http://127.0.0.1:7981/ats/lever/demo-robotics/0001",
        "not a url",
        "",
    ] {
        assert!(detect(url, &none()).is_none(), "{url} must be unsupported");
    }
}

#[test]
fn the_fixture_origin_hook_needs_both_switches() {
    let url = "http://127.0.0.1:7981/ats/lever/demo-robotics/0001";
    let get = |pairs: &'static [(&'static str, &'static str)]| move |k: &str| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string());
    let only_origin = DetectEnv::from_vars(get(&[("RESUME_APPLY_FIXTURE_ORIGIN", "http://127.0.0.1:7981")]));
    assert!(detect(url, &only_origin).is_none(), "the origin alone is not enough");
    let only_private = DetectEnv::from_vars(get(&[("RESUME_ALLOW_PRIVATE_FETCH", "1")]));
    assert!(detect(url, &only_private).is_none());
    let both = DetectEnv::from_vars(get(&[("RESUME_APPLY_FIXTURE_ORIGIN", "http://127.0.0.1:7981"), ("RESUME_ALLOW_PRIVATE_FETCH", "1")]));
    let l = detect(url, &both).unwrap();
    assert_eq!((l.ats, l.apply_url.as_str(), l.target_host.as_str(), l.employer.as_str()), (Ats::Lever, "http://127.0.0.1:7981/ats/lever/demo-robotics/0001/apply", "127.0.0.1:7981", "demo-robotics"));
    let gh = detect("http://127.0.0.1:7981/ats/greenhouse/demo-robotics/jobs/4001", &both).unwrap();
    assert_eq!(gh.apply_url.as_str(), "http://127.0.0.1:7981/ats/greenhouse/demo-robotics/jobs/4001");
    let wk = detect("http://127.0.0.1:7981/ats/workable/demo-robotics/j/ABC123/", &both).unwrap();
    assert_eq!(wk.apply_url.as_str(), "http://127.0.0.1:7981/ats/workable/demo-robotics/j/ABC123/apply/");
    let ab = detect("http://127.0.0.1:7981/ats/ashby/demo-robotics/7d1e-0001", &both).unwrap();
    assert_eq!(ab.apply_url.as_str(), "http://127.0.0.1:7981/ats/ashby/demo-robotics/7d1e-0001/application");
    // Another port, another loopback form, or a path outside /ats/ is still unsupported.
    for other in ["http://127.0.0.1:7982/ats/lever/demo-robotics/0001", "http://localhost:7981/ats/lever/demo-robotics/0001", "http://127.0.0.1:7981/jobs/lever/demo-robotics/0001", "http://127.0.0.1:7981/ats/workday/demo/1"] {
        assert!(detect(other, &both).is_none(), "{other}");
    }
    // A non-loopback origin is never honoured.
    let remote = DetectEnv::from_vars(get(&[("RESUME_APPLY_FIXTURE_ORIGIN", "http://10.0.0.5:7981"), ("RESUME_ALLOW_PRIVATE_FETCH", "1")]));
    assert!(detect("http://10.0.0.5:7981/ats/lever/demo-robotics/0001", &remote).is_none());
}

#[test]
fn the_company_name_comes_from_the_source_or_the_employer() {
    assert_eq!(company_for(Some("Demo Robotics Inc."), "demo-robotics"), "Demo Robotics Inc.");
    assert_eq!(company_for(None, "demo-robotics"), "Demo Robotics");
    assert_eq!(company_for(Some("  "), "demo_robotics_eu"), "Demo Robotics Eu");
    assert_eq!(company_for(None, &"a".repeat(100)).chars().count(), 60);
}

#[test]
fn every_adapter_carries_its_d8_markers() {
    let gh = adapter(Ats::Greenhouse);
    assert_eq!(gh.label(), "Greenhouse");
    assert_eq!(gh.submit_selector(), "#submit_app, form#application-form button[type=\"submit\"]");
    assert!(gh.page_markers().contains(&Marker::Selector("form#application_form")));
    assert!(gh.confirmation_markers().contains(&Marker::UrlPath(r"/confirmation/?$")));
    assert!(gh.confirmation_markers().contains(&Marker::Text("thank you for applying")));
    assert_eq!(gh.field_error_selector(), ".field-error-msg[data-for]");
    let lv = adapter(Ats::Lever);
    assert_eq!((lv.label(), lv.form_selector(), lv.submit_selector()), ("Lever", "form#application-form", "#btn-submit, form#application-form button[type=\"submit\"]"));
    assert!(lv.confirmation_markers().contains(&Marker::Selector(".template-thank-you")));
    let ab = adapter(Ats::Ashby);
    assert_eq!((ab.label(), ab.submit_selector()), ("Ashby", ".ashby-application-form-submit-button"));
    assert!(ab.confirmation_markers().contains(&Marker::Selector(".ashby-application-form-success-container")));
    let wk = adapter(Ats::Workable);
    assert_eq!((wk.label(), wk.form_selector(), wk.submit_selector()), ("Workable", "form[data-ui=\"application-form\"]", "button[data-ui=\"apply-button\"]"));
    assert!(wk.confirmation_markers().contains(&Marker::UrlPath(r"/apply/success/?$")));
    // apply-agent A1: the generic fallback is the fifth, with its Next and final-submit patterns.
    assert_eq!(adapters::adapters().len(), 5);
    let gn = adapter(Ats::Generic);
    assert_eq!(gn.label(), "Other site");
    assert!(gn.pick_largest_form() && gn.steps().is_some());
    let (next, fin) = gn.steps().unwrap();
    let (next, fin) = (regex::Regex::new(&format!("(?i){next}")).unwrap(), regex::Regex::new(&format!("(?i){fin}")).unwrap());
    for t in ["Next", "Continue", "Save and continue", "Next step"] {
        assert!(next.is_match(t) && !fin.is_match(t), "{t}");
    }
    for t in ["Submit application", "Submit", "Apply now", "Send application", "Finish"] {
        assert!(fin.is_match(t), "{t}");
    }
    // Markers serialise for probe.js.
    assert_eq!(Marker::Selector("#x").to_json(), serde_json::json!({"kind": "selector", "value": "#x"}));
    assert_eq!(Marker::UrlPath("/a$").to_json(), serde_json::json!({"kind": "url_path", "value": "/a$"}));
    assert_eq!(Marker::Text("ok").to_json(), serde_json::json!({"kind": "text", "value": "ok"}));
    // Every marker regex compiles.
    for a in adapters::adapters() {
        for m in a.page_markers().iter().chain(a.confirmation_markers()).chain(a.error_markers()) {
            if let Marker::UrlPath(r) | Marker::Text(r) = m {
                regex::Regex::new(r).unwrap();
            }
        }
    }
}

fn contract_scan() -> Vec<ScannedField> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/apply/contract/scan-greenhouse.json");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    serde_json::from_value(v["fields"].clone()).unwrap()
}

fn keys(ats: Ats, fields: &[ScannedField]) -> Vec<FieldKey> {
    fields.iter().map(|f| classify(adapter(ats), f)).collect()
}

#[test]
fn the_contract_greenhouse_scan_classifies_as_in_d10() {
    use FieldKey::*;
    let fields = contract_scan();
    assert_eq!(keys(Ats::Greenhouse, &fields), vec![FirstName, LastName, Email, Phone, Location, Resume, CoverLetterFile, Linkedin, CustomQuestion, WorkAuthorized, EeoGender]);
}

#[test]
fn the_d29_greenhouse_form_classifies_as_in_d10() {
    use FieldKey::*;
    let k = keys(Ats::Greenhouse, &fake::greenhouse_form());
    assert_eq!(
        k,
        vec![
            FirstName, LastName, Email, Phone, Location, Resume, CoverLetterFile, Linkedin, Portfolio, CustomQuestion, WorkAuthorized, NeedsSponsorship, NoticePeriod,
            SalaryExpectation, EeoGender, EeoRace, EeoVeteran, EeoDisability
        ]
    );
}

#[test]
fn the_d29_lever_form_classifies_as_in_d10() {
    use FieldKey::*;
    let k = keys(Ats::Lever, &fake::lever_form());
    assert_eq!(
        k,
        vec![
            Resume, FullName, Email, Phone, Location, CurrentCompany, Linkedin, Github, X, Portfolio, CustomChoice, CustomQuestion, CustomQuestion, EeoGender, EeoRace,
            EeoVeteran, EeoDisability, Consent
        ]
    );
    let comments = fake::lever_form().into_iter().find(|f| f.name.as_deref() == Some("comments")).unwrap();
    assert!(adapter(Ats::Lever).skip(&comments), "Lever's optional Additional information is skipped");
    let mut as_cover = comments.clone();
    as_cover.label = "Cover letter".into();
    assert_eq!(classify(adapter(Ats::Lever), &as_cover), CoverLetterText);
    assert!(!adapter(Ats::Lever).skip(&as_cover), "unless its label says cover letter");
    let unknown = fake::lever_0002().fields.into_iter().last().unwrap();
    assert_eq!(classify(adapter(Ats::Lever), &unknown), Unknown);
}

#[test]
fn the_d29_ashby_and_workable_forms_classify_as_in_d10() {
    use FieldKey::*;
    assert_eq!(keys(Ats::Ashby, &fake::ashby_form()), vec![FullName, Email, Phone, Location, Linkedin, Github, Resume, CustomQuestion, EeoGender, EeoRace, EeoVeteran, EeoDisability]);
    assert_eq!(keys(Ats::Workable, &fake::workable_form()), vec![FirstName, LastName, Email, Phone, Location, Resume, CoverLetterText, CustomQuestion, NeedsSponsorship, SalaryExpectation, CustomQuestion]);
}

fn plain(control: Control, label: &str) -> ScannedField {
    ScannedField { selector: "#q".into(), control, name: Some("q_1".into()), id: Some("q".into()), label: label.into(), required: false, autocomplete: None, max_length: None, accept: None, options: None, value: String::new(), visible: true, help: None, section: None, error: None }
}

#[test]
fn the_shared_label_patterns_match_d10() {
    use Control::{Checkbox, Radio, Select, Text, Textarea, Url};
    use FieldKey::*;
    let gh = adapter(Ats::Greenhouse);
    let rows: &[(Control, &str, FieldKey)] = &[
        (Text, "Name", FullName),
        (Text, "Full name", FullName),
        (Text, "Given name", FirstName),
        (Text, "Surname", LastName),
        (Text, "E-mail address", Email),
        (Text, "Mobile number", Phone),
        (Text, "City", Location),
        (Text, "Where are you based?", Location),
        (Text, "Current employer", CurrentCompany),
        (Text, "Current role", CurrentTitle),
        (Url, "LinkedIn profile", Linkedin),
        (Url, "GitHub", Github),
        (Text, "X profile", X),
        (Text, "Twitter", X),
        (Text, "Personal website", Portfolio),
        (Text, "Website", Portfolio),
        (Text, "Other link", OtherLink),
        (Textarea, "Cover letter", CoverLetterText),
        (Select, "Do you have the right to work in the EU?", WorkAuthorized),
        (Radio, "Are you authorised to work in the UK?", WorkAuthorized),
        (Select, "Will you require sponsorship?", NeedsSponsorship),
        (Text, "When can you start?", NoticePeriod),
        (Text, "Earliest start date", NoticePeriod),
        (Text, "Compensation expectations", SalaryExpectation),
        (Text, "Expected compensation", SalaryExpectation),
        (Select, "Pronouns", EeoGender),
        (Select, "Race", EeoRace),
        (Select, "Ethnicity", EeoRace),
        (Select, "Are you Hispanic or Latino?", EeoHispanicLatino),
        (Select, "Protected veteran status", EeoVeteran),
        (Select, "Disability", EeoDisability),
        (Select, "Sexual orientation", EeoOther),
        (Checkbox, "I agree to the privacy notice", Consent),
        (Checkbox, "I certify that the information is true", Consent),
        // Yes/no qualification questions and other choices are never matched to a key.
        (Radio, "Do you have 5+ years of experience with Kubernetes?", CustomChoice),
        (Select, "How did you hear about us?", CustomChoice),
        (Checkbox, "Subscribe to job alerts", CustomChoice),
        (Textarea, "Describe your experience with Rust", CustomQuestion),
        (Text, "What interests you about this role?", CustomQuestion),
        (Control::Unknown, "Describe your ideal team", FieldKey::Unknown),
    ];
    for (c, label, want) in rows {
        assert_eq!(classify(gh, &plain(*c, label)), *want, "{label:?} on a {c:?}");
    }
}

#[test]
fn autocomplete_and_control_types_come_before_labels() {
    let gh = adapter(Ats::Greenhouse);
    let mut f = plain(Control::Text, "Something odd");
    for (ac, want) in [("given-name", FieldKey::FirstName), ("family-name", FieldKey::LastName), ("name", FieldKey::FullName), ("email", FieldKey::Email), ("tel", FieldKey::Phone), ("address-level2", FieldKey::Location), ("organization", FieldKey::CurrentCompany), ("organization-title", FieldKey::CurrentTitle)] {
        f.autocomplete = Some(ac.into());
        assert_eq!(classify(gh, &f), want, "{ac}");
    }
    assert_eq!(classify(gh, &plain(Control::Email, "Where can we reach you?")), FieldKey::Email);
    assert_eq!(classify(gh, &plain(Control::Tel, "Number")), FieldKey::Phone);
    assert_eq!(classify(gh, &plain(Control::File, "Upload your CV")), FieldKey::Resume);
    assert_eq!(classify(gh, &plain(Control::File, "Cover letter (PDF)")), FieldKey::CoverLetterFile);
}

#[test]
fn every_key_has_its_review_card_group() {
    use FieldGroup::*;
    use FieldKey::*;
    for (k, g) in [(FullName, About), (CurrentTitle, About), (X, Links), (OtherLink, Links), (Resume, Documents), (CoverLetterText, Documents), (CustomChoice, Questions), (Consent, Questions), (SalaryExpectation, Eligibility), (EeoOther, SelfId), (FieldKey::Unknown, Unrecognised)] {
        assert_eq!(k.group(), g, "{k:?}");
    }
    assert_eq!(serde_json::to_value(FieldKey::EeoHispanicLatino).unwrap(), "eeo_hispanic_latino");
    assert_eq!(serde_json::to_value(FieldKey::X).unwrap(), "x");
    assert_eq!(serde_json::to_value(FieldGroup::SelfId).unwrap(), "self_id");
}

// ------------------------------------------------------------------ page scripts (D9)

fn scripts() -> [(&'static str, &'static str); 4] {
    [("scan", resume::apply::js::SCAN), ("fill", resume::apply::js::FILL), ("probe", resume::apply::js::PROBE), ("submit", resume::apply::js::SUBMIT)]
}

#[test]
fn a_solved_captcha_is_not_a_hand_off() {
    // A real reCAPTCHA v2 widget stays visible once solved: its response token decides (D9).
    let probe = resume::apply::js::PROBE;
    for token in ["g-recaptcha-response", "h-captcha-response", "cf-turnstile-response"] {
        assert!(probe.contains(token), "probe.js checks {token}");
    }
    assert!(probe.contains("solved"), "the CAPTCHA flag is off once a token is present");
    assert!(resume::apply::js::SCAN.contains("(g-recaptcha|h-captcha|cf-turnstile)-response"), "the answer is never read as a form field");
    assert!(!resume::apply::js::FILL.contains("captcha") && !resume::apply::js::ACT.contains("captcha"), "nothing fills or presses a CAPTCHA");
}

#[test]
fn the_page_scripts_make_no_requests_and_hide_nothing() {
    for (name, src) in scripts() {
        for banned in ["fetch(", "XMLHttpRequest", "navigator.webdriver", "sendBeacon", "WebSocket", "EventSource", "importScripts", "setAttribute(", "addEventListener", "eval(", "Function(", "localStorage", "document.cookie"] {
            assert!(!src.contains(banned), "{name}.js contains {banned}");
        }
    }
}

#[test]
fn the_page_scripts_are_valid_function_expressions() {
    let Ok(out) = std::process::Command::new("node").arg("--version").output() else {
        eprintln!("node is not installed: syntax check skipped (the hygiene test still ran)");
        return;
    };
    assert!(out.status.success());
    let dir = tempfile::tempdir().unwrap();
    for (name, src) in scripts() {
        let p = dir.path().join(format!("{name}.js"));
        std::fs::write(&p, format!("const f = ({src});\nif (typeof f !== 'function') throw new Error('not a function');\n")).unwrap();
        let r = std::process::Command::new("node").arg("--check").arg(&p).output().unwrap();
        assert!(r.status.success(), "{name}.js: {}", String::from_utf8_lossy(&r.stderr));
        let run = std::process::Command::new("node").arg(&p).output().unwrap();
        assert!(run.status.success(), "{name}.js evaluates to a function: {}", String::from_utf8_lossy(&run.stderr));
    }
}

// ------------------------------------------------------------------ A5: value resolution (D11-D17)

mod resolution {
    use resume::apply::adapters::{adapter, Ats};
    use resume::apply::defaults::{ApplyDefaults, EeoChoice};
    use resume::apply::fields::{
        self, classify, guard, resolve, split_answers, ApprovedAnswers, Control, CoverState, Docs, DraftAnswers, DraftItem, FieldKey, FieldSource,
        FieldStatus, ResolveCtx, ScannedField, SelectOption,
    };
    use resume::generate::document::{DocStatus, GenInput};
    use resume::keywords::Lexicon;
    use resume::profile::Profile;
    use std::path::{Path, PathBuf};

    pub fn root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
    }

    /// The fictional profile (never tests/fixtures/profile.toml).
    pub fn jordan() -> (Profile, Lexicon) {
        let p = Profile::load(&root().join("tests/fixtures/apply/profile.toml")).unwrap();
        let lex = Lexicon::load(&root().join("tests/fixtures/lexicon.txt"), &p.all_skill_items()).unwrap();
        (p, lex)
    }

    fn input() -> GenInput {
        GenInput {
            jd: "Demo Robotics is hiring a Data Analyst to build SQL and Python dashboards and weekly reports.".into(),
            company: Some("Demo Robotics".into()),
            role: Some("Frontend Engineer".into()),
            questions: vec![],
        }
    }

    struct World {
        profile: Profile,
        lex: Lexicon,
        input: GenInput,
        defaults: ApplyDefaults,
        docs: Docs,
        resume: PathBuf,
    }

    fn world() -> World {
        let (profile, lex) = jordan();
        World { profile, lex, input: input(), defaults: ApplyDefaults::default(), docs: Docs::default(), resume: PathBuf::from("/data/output/Jordan-Demo-Robotics-Frontend-Resume.pdf") }
    }

    impl World {
        fn ctx(&self) -> ResolveCtx<'_> {
            ResolveCtx::new(&self.profile, &self.lex, &self.input, &self.defaults, &self.resume, &self.docs)
        }
        fn get(&self, f: &ScannedField) -> fields::Resolved {
            let key = classify(adapter(Ats::Greenhouse), f);
            resolve(f, key, &self.ctx())
        }
    }

    fn f(control: Control, label: &str, required: bool) -> ScannedField {
        ScannedField { selector: "#q".into(), control, name: None, id: None, label: label.into(), required, autocomplete: None, max_length: None, accept: None, options: None, value: String::new(), visible: true, help: None, section: None, error: None }
    }

    fn with_opts(mut x: ScannedField, labels: &[&str]) -> ScannedField {
        x.options = Some(labels.iter().enumerate().map(|(i, l)| SelectOption { value: format!("v{i}"), label: l.to_string() }).collect());
        x
    }

    fn named(control: Control, name: &str, label: &str, required: bool) -> ScannedField {
        let mut x = f(control, label, required);
        x.name = Some(name.into());
        x
    }

    #[test]
    fn profile_basics_and_links_come_from_the_profile() {
        let w = world();
        let rows = [
            (named(Control::Text, "first_name", "First Name", true), "Jordan"),
            (named(Control::Text, "last_name", "Last Name", true), "Sample"),
            (f(Control::Text, "Full name", true), "Jordan Sample"),
            (named(Control::Email, "email", "Email", true), "jordan.sample@example.com"),
            (named(Control::Tel, "phone", "Phone", true), "+1 555 010 0199"),
            (f(Control::Text, "Location (City)", false), "Springfield, Illinois"),
            (f(Control::Text, "Current company", false), "Example Analytics"),
            (f(Control::Text, "Current title", false), "Data Analyst"),
            (f(Control::Url, "LinkedIn Profile", false), "https://www.linkedin.com/in/demo-jordan-sample/"),
            (f(Control::Url, "GitHub", false), "https://github.com/demo-jordan-sample"),
            (f(Control::Text, "Website", false), "https://jordan.example.com"),
        ];
        for (field, want) in rows {
            let r = w.get(&field);
            assert_eq!((r.value.as_str(), r.source, r.status), (want, FieldSource::Profile, FieldStatus::Filled), "{}", field.label);
            assert!(r.fill, "{} is filled into the page", field.label);
        }
        assert_eq!(w.get(&f(Control::Url, "Twitter", false)).value, "https://x.com/demo_jsample");
        // No other link: an optional field is skipped, a required one needs you.
        let x = w.get(&f(Control::Url, "Other link", false));
        assert_eq!((x.value.as_str(), x.source, x.status, x.fill), ("", FieldSource::Skipped, FieldStatus::Skipped, false));
        let other = w.get(&f(Control::Url, "Other link", true));
        assert_eq!((other.source, other.status, other.fill), (FieldSource::NeedsYou, FieldStatus::NeedsInput, false));
    }

    #[test]
    fn the_last_name_is_derived_only_from_the_profile() {
        let mut w = world();
        let raw = std::fs::read_to_string(root().join("tests/fixtures/apply/profile.toml")).unwrap().replace("name = \"Jordan Sample\"", "name = \"Sample Jordan\"");
        w.profile = Profile::parse(&raw).unwrap();
        let r = w.get(&named(Control::Text, "last_name", "Last Name", true));
        assert_eq!((r.value.as_str(), r.source, r.status, r.fill), ("", FieldSource::NeedsYou, FieldStatus::NeedsInput, false));
        assert!(r.blocking(true));
        // An empty phone counts as none.
        let raw = std::fs::read_to_string(root().join("tests/fixtures/apply/profile.toml")).unwrap().replace("phone = \"+1 555 010 0199\"", "phone = \"\"");
        w.profile = Profile::parse(&raw).unwrap();
        let r = w.get(&named(Control::Tel, "phone", "Phone", false));
        assert_eq!((r.source, r.status), (FieldSource::Skipped, FieldStatus::Skipped));
    }

    #[test]
    fn an_invalid_stored_link_is_never_used() {
        let mut w = world();
        let raw = std::fs::read_to_string(root().join("tests/fixtures/apply/profile.toml"))
            .unwrap()
            .replace("{ label = \"jordan.example.com\", url = \"https://jordan.example.com\" },", "{ label = \"jordan.example.com\", url = \"http://jordan.example.com\" },");
        w.profile = Profile::parse(&raw).unwrap();
        let r = w.get(&f(Control::Text, "Website", false));
        assert_ne!(r.value, "http://jordan.example.com");
        assert_eq!(r.source, FieldSource::Skipped);
    }

    #[test]
    fn the_tailored_resume_is_uploaded() {
        let w = world();
        let r = w.get(&named(Control::File, "resume", "Resume/CV", true));
        assert_eq!((r.value.as_str(), r.source, r.status), ("Jordan-Demo-Robotics-Frontend-Resume.pdf", FieldSource::Resume, FieldStatus::Filled));
        assert_eq!(r.upload.as_deref(), Some(Path::new("/data/output/Jordan-Demo-Robotics-Frontend-Resume.pdf")));
    }

    #[test]
    fn choice_fields_take_only_an_exact_option_label() {
        let mut w = world();
        w.defaults.notice_period = Some("4 weeks".into());
        let notice = with_opts(f(Control::Select, "Notice period", true), &["Immediately", "1 month", "2 months"]);
        let r = w.get(&notice);
        assert_eq!((r.source, r.status, r.fill), (FieldSource::NeedsYou, FieldStatus::NeedsInput, false));
        let exact = with_opts(f(Control::Select, "Notice period", true), &["Immediately", "4 WEEKS", "2 months"]);
        let r = w.get(&exact);
        assert_eq!((r.value.as_str(), r.source, r.status), ("v1", FieldSource::Preference, FieldStatus::Filled), "case-insensitive exact match picks the option value");
        let loc = with_opts(f(Control::Select, "Location", true), &["Remote", "Chicago"]);
        assert_eq!(w.get(&loc).status, FieldStatus::NeedsInput, "a profile value never fuzzy-matches an option");
    }

    #[test]
    fn eligibility_defaults_fill_yes_no_choices_and_text() {
        let mut w = world();
        w.defaults.work_authorized = Some(true);
        w.defaults.needs_sponsorship = Some(false);
        let auth = with_opts(f(Control::Select, "Are you legally authorized to work in the country where this job is located?", true), &["Please select", "Yes", "No"]);
        let r = w.get(&auth);
        assert_eq!((r.value.as_str(), r.source, r.status), ("v1", FieldSource::Preference, FieldStatus::Filled));
        let sponsor = with_opts(f(Control::Radio, "Will you require visa sponsorship?", true), &["Yes, I will", "No, I won't"]);
        assert_eq!(w.get(&sponsor).value, "v1");
        let text = w.get(&f(Control::Text, "Do you need sponsorship?", false));
        assert_eq!((text.value.as_str(), text.source), ("No", FieldSource::Preference));
        let odd = with_opts(f(Control::Select, "Will you require sponsorship?", true), &["Maybe", "Unsure"]);
        assert_eq!(w.get(&odd).status, FieldStatus::NeedsInput, "no yes/no option: needs you");
        // Not set: required needs you, optional is skipped.
        w.defaults = ApplyDefaults::default();
        let r = w.get(&f(Control::Text, "What is your notice period?", true));
        assert_eq!((r.source, r.status), (FieldSource::NeedsYou, FieldStatus::NeedsInput));
        assert!(r.blocking(true));
        let r = w.get(&f(Control::Text, "What are your salary expectations?", false));
        assert_eq!((r.source, r.status), (FieldSource::Skipped, FieldStatus::Skipped));
    }

    #[test]
    fn qualification_questions_custom_choices_and_consent_are_never_filled() {
        let w = world();
        let k8s = with_opts(f(Control::Radio, "Do you have 5+ years of experience with Kubernetes?", true), &["Yes", "No"]);
        let r = w.get(&k8s);
        assert_eq!((r.value.as_str(), r.source, r.status, r.fill), ("", FieldSource::NeedsYou, FieldStatus::NeedsInput, false));
        let consent = f(Control::Checkbox, "I agree to the privacy notice", true);
        let r = w.get(&consent);
        assert_eq!((r.source, r.status, r.fill), (FieldSource::NeedsYou, FieldStatus::NeedsInput, false));
        assert_eq!(r.note.as_deref(), Some("Tick it on the form"));
        let optional = f(Control::Checkbox, "I consent to being contacted about other roles", false);
        assert_eq!(w.get(&optional).status, FieldStatus::Skipped);
        let hear = with_opts(f(Control::Select, "How did you hear about us?", false), &["LinkedIn", "Friend"]);
        assert_eq!((w.get(&hear).status, w.get(&hear).fill), (FieldStatus::Skipped, false));
        let unknown = f(Control::Unknown, "Describe your ideal team", false);
        let r = w.get(&unknown);
        assert_eq!((r.status, r.note.as_deref()), (FieldStatus::Skipped, Some("Not recognised: fill it in the browser if you want")));
    }

    #[test]
    fn self_identification_is_left_for_you_unless_a_choice_is_stored() {
        let mut w = world();
        let gender = with_opts(named(Control::Select, "job_application[gender]", "Gender", false), &["Please select", "Male", "Female", "Decline To Self Identify"]);
        let r = w.get(&gender);
        assert_eq!((r.value.as_str(), r.source, r.status, r.fill), ("", FieldSource::NeedsYou, FieldStatus::LeftForYou, false));
        assert!(!r.blocking(false), "an optional EEO field doesn't block");
        assert_eq!(fields::decline_option(gender.options.as_deref().unwrap()).unwrap().label, "Decline To Self Identify");
        // Required without a choice: blocking.
        let disability = with_opts(named(Control::Select, "job_application[disability_status]", "Disability Status", true), &["Please select", "Yes", "No", "I don't wish to answer"]);
        let r = w.get(&disability);
        assert_eq!(r.status, FieldStatus::NeedsInput);
        assert!(r.blocking(true));
        // A stored decline picks the decline option; with none, it is left for you.
        w.defaults.eeo.veteran = Some(EeoChoice::Decline);
        let vet = with_opts(named(Control::Select, "job_application[veteran_status]", "Veteran Status", false), &["Please select", "I am not a protected veteran", "Decline To Self Identify"]);
        let r = w.get(&vet);
        assert_eq!((r.value.as_str(), r.source, r.status), ("v2", FieldSource::Declined, FieldStatus::Filled));
        let vet_no_decline = with_opts(named(Control::Select, "job_application[veteran_status]", "Veteran Status", false), &["Yes", "No"]);
        assert_eq!(w.get(&vet_no_decline).status, FieldStatus::LeftForYou);
        // A stored label picks exactly that option.
        w.defaults.eeo.gender = Some(EeoChoice::Label("Female".into()));
        let r = w.get(&gender);
        assert_eq!((r.value.as_str(), r.source, r.status), ("v2", FieldSource::Preference, FieldStatus::Filled));
        w.defaults.eeo.gender = Some(EeoChoice::Label("Woman".into()));
        assert_eq!(w.get(&gender).status, FieldStatus::LeftForYou, "never a near match");
    }

    #[test]
    fn a_value_longer_than_the_field_is_never_cut() {
        let mut w = world();
        let long = format!("Q: Why do you want to work at Demo Robotics?\n{}", "I build SQL dashboards in Tableau. ".repeat(18).trim());
        w.docs.answers = Some(ApprovedAnswers::new("doc-1-a", &long));
        let mut q = f(Control::Textarea, "Why do you want to work at Demo Robotics? *", true);
        q.max_length = Some(500);
        let r = w.get(&q);
        let n = r.value.chars().count();
        assert!(n > 500, "{n}");
        assert_eq!((r.source, r.status, r.fill), (FieldSource::ApprovedAnswer, FieldStatus::NeedsReview, false));
        assert_eq!(r.note.unwrap(), format!("Too long for this field ({n} of 500 characters). Shorten it here."));
    }

    #[test]
    fn split_answers_and_question_matching() {
        let body = "Q: Why do you want to work at Demo Robotics?\nBecause I build React.\n\nQ: Tell us about a project you are proud of\nThe Demo Board.\nIt has tests.";
        assert_eq!(
            split_answers(body),
            vec![
                ("Why do you want to work at Demo Robotics?".to_string(), "Because I build React.".to_string()),
                ("Tell us about a project you are proud of".to_string(), "The Demo Board.\nIt has tests.".to_string())
            ]
        );
        assert_eq!(fields::normalise_question("  Why do you want to work at   Demo Robotics? * "), "why do you want to work at demo robotics");
        assert_eq!(fields::normalise_question("Notice:"), "notice");
    }

    #[test]
    fn approved_answers_are_used_and_guarded() {
        let mut w = world();
        w.docs.answers = Some(ApprovedAnswers::new("doc-1-a", "Q: Why do you want to work at Demo Robotics?\nI build SQL and Python dashboards, which is the work Demo Robotics asks for."));
        let r = w.get(&f(Control::Textarea, "Why do you want to work at Demo Robotics? *", true));
        assert_eq!((r.source, r.status, r.fill), (FieldSource::ApprovedAnswer, FieldStatus::Filled, true));
        assert!(r.value.starts_with("I build SQL and Python"));
        // An approved body that adds a claim the profile doesn't support is refused.
        w.docs.answers = Some(ApprovedAnswers::new("doc-1-a", "Q: Why do you want to work at Demo Robotics?\nI led a team of 40 engineers at Initech."));
        let r = w.get(&f(Control::Textarea, "Why do you want to work at Demo Robotics?", true));
        assert_eq!((r.source, r.status, r.fill), (FieldSource::NeedsYou, FieldStatus::NeedsInput, false));
        let note = r.note.unwrap();
        assert!(note.ends_with(". Remove that claim, or add it to your profile first if it is true."), "{note}");
    }

    #[test]
    fn draft_answers_need_review_and_unanswerable_or_gap_questions_are_never_filled() {
        let mut w = world();
        w.docs.drafts = Some(DraftAnswers {
            id: "doc-2-d".into(),
            version: 2,
            items: vec![
                ("Tell us about a project you are proud of".into(), DraftItem { text: "A project I would pick: Built a weekly sales dashboard in SQL and Python (Example Analytics).".into(), answered: true, note: Some("Add the situation in your own words.".into()), gaps: vec![] }),
                ("What motivates you?".into(), DraftItem { text: resume::generate::answers::NOT_IN_PROFILE.into(), answered: false, note: Some("Your profile has nothing on this. Answer it yourself.".into()), gaps: vec![] }),
                ("Describe your experience with Rust".into(), DraftItem { text: resume::generate::answers::NOT_IN_PROFILE.into(), answered: false, note: None, gaps: vec!["Rust".into()] }),
            ],
        });
        let r = w.get(&f(Control::Textarea, "Tell us about a project you are proud of", true));
        assert_eq!((r.source, r.status, r.fill), (FieldSource::DraftAnswer, FieldStatus::NeedsReview, true), "drafts are filled so you see them, but block");
        assert!(r.blocking(true) && r.blocking(false), "needs_review always blocks");
        assert_eq!(r.note.as_deref(), Some("Add the situation in your own words."));
        let r = w.get(&f(Control::Textarea, "What motivates you?", true));
        assert_eq!((r.value.as_str(), r.source, r.status, r.fill), ("", FieldSource::NeedsYou, FieldStatus::NeedsInput, false));
        let r = w.get(&f(Control::Textarea, "Describe your experience with Rust", true));
        assert_eq!((r.value.as_str(), r.status, r.note.as_deref()), ("", FieldStatus::NeedsInput, Some("Your profile doesn't show Rust. Answer it yourself, honestly.")));
        // A question that got no draft (beyond 20, or drafting failed) needs you.
        let r = w.get(&f(Control::Textarea, "Anything else?", true));
        assert_eq!((r.source, r.status), (FieldSource::NeedsYou, FieldStatus::NeedsInput));
        w.docs.drafts_failed = true;
        let r = w.get(&f(Control::Textarea, "Anything else?", true));
        assert_eq!(r.note.as_deref(), Some("Couldn't draft an answer in time. Write your own."));
    }

    #[test]
    fn cover_letters_are_used_only_when_approved() {
        let mut w = world();
        let file = named(Control::File, "cover_letter", "Cover Letter", false);
        let text = named(Control::Textarea, "cover_letter", "Cover letter", false);
        let wk = |w: &World, x: &ScannedField| resolve(x, classify(adapter(Ats::Workable), x), &w.ctx());
        // None: optional skipped, required needs you with the generate note.
        let r = w.get(&file);
        assert_eq!((r.source, r.status), (FieldSource::Skipped, FieldStatus::Skipped));
        let mut req = file.clone();
        req.required = true;
        let r = w.get(&req);
        assert_eq!(r.status, FieldStatus::NeedsInput);
        assert_eq!(r.note.as_deref(), Some("No approved cover letter for this mission. Generate one in Resumes → Generate, approve it, then press Re-check."));
        // A draft: needs input with the draft note and the doc to approve, never uploaded.
        w.docs.cover = CoverState::Draft { id: "doc-3-c".into(), version: 7 };
        let r = w.get(&file);
        assert_eq!((r.source, r.status, r.fill, r.upload.is_none()), (FieldSource::NeedsYou, FieldStatus::NeedsInput, false, true));
        assert_eq!(r.note.as_deref(), Some("Your cover letter is a draft."));
        assert_eq!((r.draft_doc_id.as_deref(), r.draft_version), (Some("doc-3-c"), Some(7)));
        assert!(!r.blocking(false), "optional: approve or skip, not blocking");
        assert_eq!(wk(&w, &text).status, FieldStatus::NeedsInput);
        // Approved: the PDF is uploaded, the text is pasted (and guarded).
        w.docs.cover = CoverState::Approved { id: "doc-3-c".into(), version: Some(8), text: "Dear Demo Robotics team, I build SQL and Python dashboards at Example Analytics.".into(), pdf: Some(PathBuf::from("/data/output/documents/Jordan-CoverLetter-Demo-3-c.pdf")) };
        let r = w.get(&file);
        assert_eq!((r.source, r.status, r.value.as_str()), (FieldSource::CoverLetter, FieldStatus::Filled, "Jordan-CoverLetter-Demo-3-c.pdf"));
        assert!(r.upload.is_some());
        let r = wk(&w, &text);
        assert_eq!((r.source, r.status, r.fill), (FieldSource::CoverLetter, FieldStatus::Filled, true));
        w.docs.cover = CoverState::Approved { id: "doc-3-c".into(), version: Some(8), text: "I managed 40 engineers at Initech.".into(), pdf: None };
        let r = wk(&w, &text);
        assert_eq!((r.status, r.fill), (FieldStatus::NeedsInput, false), "an approved text that fails the guard is not pasted");
    }

    #[test]
    fn a_number_question_is_never_answered_with_a_draft() {
        // Workable QA_9004 (Track C fixture): a count of years is a qualification, never drafted.
        let mut w = world();
        w.docs.drafts = Some(DraftAnswers { id: "doc-2-d".into(), version: 2, items: vec![("How many years of professional experience do you have?".into(), DraftItem { text: "Six years of SQL.".into(), answered: true, note: None, gaps: vec![] })] });
        let optional = f(Control::Number, "How many years of professional experience do you have?", false);
        let r = w.get(&optional);
        assert_eq!((r.source, r.status, r.fill), (FieldSource::Skipped, FieldStatus::Skipped, false));
        let mut required = optional.clone();
        required.required = true;
        let r = w.get(&required);
        assert_eq!((r.value.as_str(), r.source, r.status, r.fill), ("", FieldSource::NeedsYou, FieldStatus::NeedsInput, false));
        assert!(!fields::draftable(&required), "and no draft is made for it");
        assert!(fields::draftable(&f(Control::Textarea, "Why Demo Robotics?", true)));
    }

    #[test]
    fn a_combobox_takes_the_profile_text_and_lets_the_site_pick_the_option() {
        // Ashby's location (Track C fixture): no options until you type; fill.js picks the match.
        let w = world();
        let mut loc = named(Control::Combobox, "_systemfield_location", "Location", false);
        let r = resolve(&loc, classify(adapter(Ats::Ashby), &loc), &w.ctx());
        assert_eq!((r.value.as_str(), r.source, r.status, r.fill), ("Springfield, Illinois", FieldSource::Profile, FieldStatus::Filled, true));
        // With known options, only an exact label.
        loc.options = Some(vec![SelectOption { value: "x".into(), label: "Chicago, Illinois".into() }]);
        let r = resolve(&loc, classify(adapter(Ats::Ashby), &loc), &w.ctx());
        assert_eq!(r.status, FieldStatus::NeedsInput);
    }

    #[test]
    fn the_fact_guard_refuses_invented_numbers_and_names() {
        let w = world();
        let ctx = w.ctx();
        assert!(guard("I led a team of 40 engineers at Initech", &ctx).is_some());
        assert!(guard("I worked at Globex Corporation", &ctx).is_some());
        assert!(guard("I build SQL and Python dashboards at Example Analytics.", &ctx).is_none());
    }

    #[test]
    fn a_key_asked_twice_is_filled_twice_with_a_note() {
        let w = world();
        let ctx = w.ctx();
        let first = named(Control::Email, "email", "Email", true);
        let mut second = named(Control::Email, "email_confirm", "Confirm email", true);
        second.selector = "#email2".into();
        let out = fields::resolve_all(&[first, second], Ats::Greenhouse, &ctx);
        assert_eq!(out[0].1.value, out[1].1.value);
        assert_eq!(out[1].1.note.as_deref(), Some("Asked twice on this form."));
    }

    // ---------------------------------------------------------------- the real library (D31)

    #[test]
    fn a_cover_letter_edited_after_approval_is_not_used() {
        use resume::generate::document::{GeneratedDocument, GuardReport};
        let shared = resume::store::SharedStore::in_memory().unwrap();
        let mut t = resume::tracker::Tracker::load(shared.clone()).unwrap();
        let app = t
            .record_build(resume::tracker::BuildRecord {
                job: "Demo Robotics Frontend".into(),
                slug: "Demo-Robotics-Frontend".into(),
                jd_file: PathBuf::from("jobs/x.txt"),
                pdf: PathBuf::from("output/x.pdf"),
                tex: PathBuf::from("output/x.tex"),
                report: Default::default(),
            })
            .unwrap();
        let mut d = GeneratedDocument {
            id: "doc-1765090000000-1".into(),
            kind: resume::generate::document::DocKind::CoverLetter,
            app_id: Some(app.clone()),
            job: "Demo Robotics Frontend".into(),
            inputs_hash: "h".into(),
            inputs: input(),
            body: "Dear Demo Robotics team.".into(),
            status: DocStatus::Approved,
            guard: GuardReport::default(),
            covered: vec![],
            missing: vec![],
            notes: vec![],
            items: vec![],
            polished: false,
            created_ms: 1,
            updated_ms: 2,
            approved_ms: Some(2),
            edited_ms: None,
        };
        shared.with(|s| s.documents().insert(&d)).unwrap();
        let pdf = |_id: &str| Ok(PathBuf::from("/data/output/documents/x.pdf"));
        let docs = shared.with(|s| fields::load_docs(s, &app, &pdf)).unwrap();
        assert!(matches!(docs.cover, CoverState::Approved { ref id, .. } if id == "doc-1765090000000-1"), "approved: used ({:?})", docs.cover);
        // Edited after approval: the generator stores it as a draft again (generate_api `edit`).
        d.body = "Dear Demo Robotics team, edited.".into();
        d.status = DocStatus::Draft;
        d.approved_ms = None;
        d.updated_ms = 3;
        d.edited_ms = Some(3);
        shared.with(|s| s.documents().update(&d).map(drop)).unwrap();
        let docs = shared.with(|s| fields::load_docs(s, &app, &pdf)).unwrap();
        assert_eq!(docs.cover, CoverState::Draft { id: d.id.clone(), version: 3 });
        // Approved answers come through the same library call and are matched by question.
        let mut a = d.clone();
        a.id = "doc-1765090000000-2".into();
        a.kind = resume::generate::document::DocKind::Answers;
        a.body = "Q: Why do you want to work at Demo Robotics?\nI build SQL dashboards.".into();
        a.status = DocStatus::Approved;
        a.approved_ms = Some(4);
        a.updated_ms = 4;
        a.edited_ms = None;
        shared.with(|s| s.documents().insert(&a)).unwrap();
        let docs = shared.with(|s| fields::load_docs(s, &app, &pdf)).unwrap();
        assert_eq!(docs.answers.as_ref().map(|x| x.id.as_str()), Some("doc-1765090000000-2"));
        let w = World { docs, ..world() };
        let r = w.get(&f(Control::Textarea, "Why do you want to work at Demo Robotics?", true));
        assert_eq!((r.source, r.value.as_str()), (FieldSource::ApprovedAnswer, "I build SQL dashboards."));
        let r = w.get(&named(Control::File, "cover_letter", "Cover Letter", false));
        assert_eq!((r.status, r.note.as_deref(), r.fill), (FieldStatus::NeedsInput, Some("Your cover letter is a draft."), false));
    }

    #[test]
    fn drafts_are_created_deterministically_and_stored_as_a_draft() {
        let shared = resume::store::SharedStore::in_memory().unwrap();
        let mut t = resume::tracker::Tracker::load(shared.clone()).unwrap();
        let app = t
            .record_build(resume::tracker::BuildRecord {
                job: "Demo Robotics Frontend".into(),
                slug: "Demo-Robotics-Frontend".into(),
                jd_file: PathBuf::from("jobs/x.txt"),
                pdf: PathBuf::from("output/x.pdf"),
                tex: PathBuf::from("output/x.tex"),
                report: Default::default(),
            })
            .unwrap();
        let (p, lex) = jordan();
        let questions = vec!["Tell us about a project you are proud of".to_string(), "Describe your experience with Rust".to_string()];
        let drafts = fields::create_drafts(&shared, &p, &lex, "raw", &app, "Demo Robotics Frontend", &input(), &questions).unwrap();
        assert_eq!(drafts.items.len(), 2);
        let stored = shared.with(|s| s.documents().get(&drafts.id)).unwrap().unwrap();
        assert_eq!((stored.status, stored.polished, stored.app_id.as_deref()), (DocStatus::Draft, false, Some(app.as_str())));
        assert_eq!(stored.inputs.questions, questions);
        let rust = &drafts.items[1].1;
        assert!(!rust.answered);
        assert_eq!(rust.gaps, vec!["Rust".to_string()]);
        assert!(drafts.items[0].1.answered);
    }

    // ---------------------------------------------------------------- D14 validation

    #[test]
    fn defaults_are_validated_with_field_codes() {
        let ok = ApplyDefaults::parse(br#"{"v":1,"work_authorized":true,"needs_sponsorship":false,"notice_period":"4 weeks","salary_expectation":null,"eeo":{"gender":null,"race":null,"hispanic_latino":null,"veteran":"decline","disability":{"label":"I do not want to answer"}}}"#).unwrap();
        assert_eq!(ok.notice_period.as_deref(), Some("4 weeks"));
        assert_eq!(ok.eeo.veteran, Some(EeoChoice::Decline));
        assert_eq!(ok.eeo.disability, Some(EeoChoice::Label("I do not want to answer".into())));
        let round: serde_json::Value = serde_json::to_value(&ok).unwrap();
        assert_eq!(round["eeo"]["veteran"], "decline");
        assert_eq!(round["eeo"]["disability"], serde_json::json!({"label": "I do not want to answer"}));
        assert_eq!(serde_json::to_value(ApplyDefaults::default()).unwrap()["eeo"]["gender"], serde_json::Value::Null);
        let code = |body: &str| -> Vec<(String, String)> {
            ApplyDefaults::parse(body.as_bytes()).unwrap_err().into_iter().map(|e| (e.field, e.code.to_string())).collect()
        };
        assert_eq!(code(&format!(r#"{{"v":1,"salary_expectation":"{}"}}"#, "x".repeat(61))), vec![("salary_expectation".to_string(), "too_long".to_string())]);
        assert_eq!(code(r#"{"v":1,"salary_expectation":"EUR 70k @ demo"}"#), vec![("salary_expectation".to_string(), "no_contact".to_string())]);
        assert_eq!(code(r#"{"v":1,"notice_period":"see https://example.com"}"#), vec![("notice_period".to_string(), "no_contact".to_string())]);
        assert_eq!(code(r#"{"v":1,"notice_period":"two\nlines"}"#), vec![("notice_period".to_string(), "one_line".to_string())]);
        assert_eq!(code(r#"{"v":1,"notice_period":""}"#), vec![("notice_period".to_string(), "empty".to_string())]);
        assert_eq!(code(r#"{"v":1,"eeo":{"gender":{"label":""}}}"#), vec![("eeo.gender".to_string(), "empty".to_string())]);
        assert_eq!(code(&format!(r#"{{"v":1,"eeo":{{"race":{{"label":"{}"}}}}}}"#, "x".repeat(81))), vec![("eeo.race".to_string(), "too_long".to_string())]);
        assert_eq!(code(r#"{"v":1,"eeo":{"race":"maybe"}}"#), vec![("eeo.race".to_string(), "bad_choice".to_string())]);
        assert_eq!(code(r#"{"v":1,"pets":true}"#), vec![("pets".to_string(), "unknown_key".to_string())]);
        assert_eq!(code(r#"{"v":1,"eeo":{"zodiac":null}}"#), vec![("eeo.zodiac".to_string(), "unknown_key".to_string())]);
        assert_eq!(code(r#"{"v":2}"#), vec![("v".to_string(), "bad_version".to_string())]);
        assert_eq!(code(r#"{"v":1,"work_authorized":"yes"}"#), vec![("work_authorized".to_string(), "not_boolean".to_string())]);
        assert_eq!(code("[1]"), vec![("body".to_string(), "bad_request".to_string())]);
        let big = format!(r#"{{"v":1,"notice_period":"4 weeks","x":"{}"}}"#, "y".repeat(5000));
        assert_eq!(code(&big), vec![("body".to_string(), "too_large".to_string())]);
    }

    #[test]
    fn defaults_round_trip_through_settings() {
        let s = resume::store::Store::open_in_memory().unwrap();
        assert_eq!(ApplyDefaults::load(&s).unwrap(), ApplyDefaults::default(), "all null when unset");
        let mut d = ApplyDefaults { notice_period: Some("4 weeks".into()), ..Default::default() };
        d.eeo.gender = Some(EeoChoice::Decline);
        d.save(&s).unwrap();
        assert_eq!(ApplyDefaults::load(&s).unwrap(), d);
        assert!(s.settings().get("apply_defaults").unwrap().is_some());
        let _ = FieldKey::NoticePeriod;
    }
}
