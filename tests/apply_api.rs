//! add-auto-apply A6 and A7 (design D5, D6, D19-D22, D26, D27): the session runner and its state
//! machine with the scripted fake browser, then the HTTP routes and the event stream.
//!
//! Every test runs on its own temporary data directory seeded with the FICTIONAL profile
//! (`tests/fixtures/apply/profile.toml`), never tests/fixtures/profile.toml or data/. No real
//! browser is launched and nothing leaves the machine.

use resume::apply::fake::{self, FakeControl, FakeFactory, FakePage, SubmitOutcome};
use resume::apply::session::{ApplyConfig, ApplyError, ApplyState, Override, OverridesRequest, Snapshot};
use resume::apply::state::{allowed, Ev, St};
use resume::apply::Timeouts;
use resume::engine::{Paths, Report, Source};
use resume::store::audit::{AuditKind, AuditOutcome};
use resume::store::SharedStore;
use resume::tracker::{BuildRecord, Status, Tracker};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// desktop-security-hardening D4: the Apply refusal for a portal whose terms forbid automation.
pub const NO_AUTOMATION_COPY: &str = "This site's terms don't allow automated forms. Use Copy details instead.";

pub fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

pub fn fast() -> Timeouts {
    Timeouts {
        launch: Duration::from_secs(2),
        navigation: Duration::from_millis(300),
        markers: Duration::from_millis(150),
        field_fill: Duration::from_millis(300),
        whole_fill: Duration::from_secs(5),
        drafts: Duration::from_secs(5),
        command: Duration::from_secs(3),
        confirmation: Duration::from_millis(400),
        idle: Duration::from_secs(30),
        session: Duration::from_secs(60),
        submit_gap: Duration::from_millis(300),
        rescan_gap: Duration::from_millis(200),
        watch_every: Duration::from_millis(10),
        close_after_confirm: Duration::from_millis(10),
        keep_finished: Duration::from_secs(60),
        failed_window: Duration::from_secs(60),
    }
}

pub struct Ws {
    pub dir: tempfile::TempDir,
    pub data: PathBuf,
    pub out: PathBuf,
    pub store: SharedStore,
    pub apply: Arc<ApplyState>,
    pub ctl: FakeControl,
}

impl Ws {
    pub fn tracker(&self) -> Tracker {
        Tracker::load(self.store.clone()).unwrap()
    }
}

/// A temp data dir with the fictional profile, and the fake browser serving `pages`.
pub fn ws_with(pages: Vec<FakePage>, t: Timeouts) -> Ws {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    let out = dir.path().join("output");
    std::fs::create_dir_all(&data).unwrap();
    std::fs::create_dir_all(out.join("documents")).unwrap();
    std::fs::create_dir_all(dir.path().join("jobs")).unwrap();
    std::fs::copy(root().join("tests/fixtures/apply/profile.toml"), data.join("profile.toml")).unwrap();
    std::fs::copy(root().join("tests/fixtures/lexicon.txt"), data.join("lexicon.txt")).unwrap();
    let store = resume::store::import::open_data_dir(&data).unwrap().store;
    let mut paths = Paths::new(&data.join("profile.toml"), &data.join("lexicon.txt"));
    paths.out = out.clone();
    paths.jobs = dir.path().join("jobs");
    let factory = FakeFactory::new(pages);
    let ctl = factory.control();
    let out2 = out.clone();
    let cfg = ApplyConfig {
        data_dir: data.clone(),
        out_dir: out.clone(),
        paths,
        timeouts: t,
        detect: resume::apply::detect::DetectEnv::none(),
        cover_pdf: Arc::new(move |id: &str| {
            let p = out2.join("documents").join(format!("Jordan-CoverLetter-{id}.pdf"));
            std::fs::write(&p, b"%PDF-1.4 approved")?;
            Ok(p)
        }),
    };
    let apply = Arc::new(ApplyState::new(cfg, Arc::new(factory), store.clone()));
    Ws { dir, data, out, store, apply, ctl }
}

pub fn ws() -> Ws {
    ws_with(fake::all_pages(), fast())
}

/// A mission built from `url`, with its PDF and JD on disk.
pub fn mission(ws: &Ws, slug: &str, url: &str) -> String {
    let jd = ws.dir.path().join("jobs").join(format!("{slug}.txt"));
    std::fs::write(&jd, "Demo Robotics is hiring a Data Analyst to build SQL and Python dashboards and weekly reports for regional teams.").unwrap();
    let pdf = ws.out.join(format!("Jordan-{slug}-Resume.pdf"));
    std::fs::write(&pdf, b"%PDF-1.4 fake").unwrap();
    let source = Source { url: url.into(), strategy: "jsonld".into(), title: Some("Frontend Engineer".into()), company: Some("Demo Robotics".into()), quality: 1.0, checks: vec![] };
    let report = Report { match_pct: 80.0, source: Some(source), ..Default::default() };
    ws.tracker().record_build(BuildRecord { job: slug.replace('-', " "), slug: slug.into(), jd_file: jd, pdf: pdf.clone(), tex: pdf.with_extension("tex"), report }).unwrap()
}

pub fn start(ws: &Ws, app: &str) -> Snapshot {
    let a = ws.tracker().get(app).cloned().unwrap();
    ws.apply.start(&a).unwrap()
}

pub fn wait(ws: &Ws, sid: &str, pred: impl Fn(&Snapshot) -> bool) -> Snapshot {
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        let s = ws.apply.get(sid).unwrap();
        if pred(&s) {
            return s;
        }
        assert!(Instant::now() < until, "timed out waiting; last state {} step {:?} error {:?} handoff {:?}", s.state.as_str(), s.step, s.error, s.handoff);
        std::thread::sleep(Duration::from_millis(5));
    }
}

pub fn wait_state(ws: &Ws, sid: &str, st: St) -> Snapshot {
    wait(ws, sid, |s| s.state == st)
}

pub fn field<'a>(s: &'a Snapshot, key: &str) -> &'a resume::apply::session::ApplyField {
    s.fields.iter().find(|f| f.key.as_str() == key).unwrap_or_else(|| panic!("no {key} field"))
}

fn set(id: &str, value: &str) -> Override {
    Override { field_id: id.into(), action: "set".into(), value: Some(value.into()), save_to_defaults: false }
}

fn act(id: &str, action: &str) -> Override {
    Override { field_id: id.into(), action: action.into(), value: None, save_to_defaults: false }
}

fn code(e: ApplyError) -> (u16, &'static str) {
    (e.status, e.code)
}

/// Greenhouse 4001 to review: notice period typed, the draft accepted.
fn to_review(ws: &Ws, sid: &str) -> Snapshot {
    let s = wait_state(ws, sid, St::NeedsInput);
    let notice = field(&s, "notice_period").id.clone();
    let why = field(&s, "custom_question").id.clone();
    let auth = field(&s, "work_authorized").id.clone();
    let sponsor = field(&s, "needs_sponsorship").id.clone();
    let o = vec![set(&notice, "4 weeks"), act(&why, "accept_draft"), set(&auth, "1"), set(&sponsor, "0")];
    let s = ws.apply.overrides(sid, &OverridesRequest { review_rev: s.review_rev, overrides: o }).unwrap();
    assert_eq!(s.state, St::Review, "{:?}", s.blocking);
    s
}

// ------------------------------------------------------------------ the state table (D6)

#[test]
fn every_row_of_the_d6_table() {
    use Ev::*;
    let rows: &[(St, Ev, Option<St>)] = &[
        (St::Detecting, Launched, Some(St::Opening)),
        (St::Detecting, LaunchFailed, Some(St::Failed)),
        (St::Opening, PageReady, Some(St::Filling)),
        (St::Opening, Blocker, Some(St::Handoff)),
        (St::Opening, LoadTimeout, Some(St::Failed)),
        (St::Filling, Clean, Some(St::Review)),
        (St::Filling, Blocking, Some(St::NeedsInput)),
        (St::Filling, Blocker, Some(St::Handoff)),
        (St::Review, Blocking, Some(St::NeedsInput)),
        (St::NeedsInput, Clean, Some(St::Review)),
        (St::Review, Blocker, Some(St::Handoff)),
        (St::NeedsInput, Blocker, Some(St::Handoff)),
        (St::Handoff, BlockerGone, Some(St::Filling)),
        (St::Handoff, Blocker, Some(St::Handoff)),
        (St::Review, Submit, Some(St::Submitting)),
        (St::NeedsInput, Submit, None),
        (St::Submitting, Confirmed, Some(St::Submitted)),
        (St::Submitting, SiteErrorsMapped, Some(St::NeedsInput)),
        (St::Submitting, SiteErrorsUnmapped, Some(St::Review)),
        (St::Submitting, Blocker, Some(St::Handoff)),
        (St::Submitting, NoConfirmation, Some(St::Failed)),
        (St::Review, ConfirmedByUser, Some(St::Submitted)),
        (St::NeedsInput, ConfirmedByUser, Some(St::Submitted)),
        (St::Handoff, ConfirmedByUser, Some(St::Submitted)),
        (St::Handoff, Confirmed, Some(St::Submitted)),
        (St::Review, Confirmed, None),
        (St::Submitting, Cancel, None),
        (St::Submitting, Expired, Some(St::Failed)),
        (St::Submitted, Cancel, None),
        (St::Failed, Cancel, None),
        (St::Cancelled, BrowserClosed, None),
    ];
    for (from, ev, to) in rows {
        assert_eq!(allowed(*from, *ev), *to, "{from:?} + {ev:?}");
    }
    for s in [St::Detecting, St::Opening, St::Filling, St::Review, St::NeedsInput, St::Handoff] {
        assert_eq!(allowed(s, Cancel), Some(St::Cancelled), "{s:?}");
        assert_eq!(allowed(s, Expired), Some(St::Cancelled), "{s:?}");
    }
    for s in [St::Detecting, St::Opening, St::Filling, St::Review, St::NeedsInput, St::Handoff, St::Submitting] {
        assert_eq!(allowed(s, BrowserClosed), Some(St::Failed), "{s:?}");
        assert_eq!(allowed(s, Internal), Some(St::Failed), "{s:?}");
    }
}

// ------------------------------------------------------------------ the happy path (D19, D20)

#[test]
fn greenhouse_fills_reviews_and_submits_only_on_the_click() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let s = start(&ws, &app);
    assert_eq!(s.state, St::Detecting);
    let sid = s.session_id.clone();
    assert!(resume::store::apply::valid_attempt_id(&sid), "{sid}");
    let s = wait_state(&ws, &sid, St::NeedsInput);
    assert_eq!(ws.ctl.last_profile(), Some(ws.data.join("apply-browser")), "the dedicated profile under the data dir");
    assert_eq!((field(&s, "first_name").value.as_str(), field(&s, "last_name").value.as_str()), ("Jordan", "Sample"));
    assert_eq!(field(&s, "email").source.as_str(), "profile");
    assert_eq!(field(&s, "resume").value, "Jordan-Demo-Robotics-Frontend-Resume.pdf");
    assert_eq!(field(&s, "custom_question").source.as_str(), "draft_answer");
    assert!(field(&s, "notice_period").blocking);
    assert_eq!(field(&s, "eeo_gender").status.as_str(), "left_for_you");
    assert!(s.documents.answers_draft_id.is_some(), "a draft answers document was stored");
    assert_eq!(ws.ctl.value("#first_name").as_deref(), Some("Jordan"), "the form was filled");
    assert_eq!(ws.ctl.uploads()[0].1, vec![ws.out.join("Jordan-Demo-Robotics-Frontend-Resume.pdf").canonicalize().unwrap()]);
    assert_eq!(s.submit_label, "Submit application to Demo Robotics");
    assert_eq!(s.counts.filled + s.counts.needs_you + s.counts.skipped, s.fields.len());
    assert_eq!(ws.ctl.submit_clicks(), 0);
    let s = to_review(&ws, &sid);
    assert!(s.can_submit);
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(ws.ctl.submit_clicks(), 0, "review alone never submits");
    let s = ws.apply.submit(&sid, s.review_rev, true).unwrap();
    assert_eq!(s.state, St::Submitting);
    let s = wait_state(&ws, &sid, St::Submitted);
    assert_eq!(ws.ctl.submit_clicks(), 1);
    let r = s.result.clone().unwrap();
    assert_eq!((r.submitted_by.as_str(), r.applied), ("app", true));
    assert_eq!(r.screenshot_url.as_deref(), Some(format!("/api/apply/attempts/{sid}/screenshot").as_str()));
    // The mission is Applied with the apply event.
    let a = ws.tracker().get(&app).cloned().unwrap();
    assert_eq!(a.status, Status::Applied);
    assert_eq!(a.events.last().unwrap().detail, format!("greenhouse {} {sid}", fake::GREENHOUSE_4001));
    // The audit entry was written pending, then finished ok, with counts only.
    let page = ws.store.with(|s| s.audit().page(Some(AuditKind::Apply), None, 10)).unwrap();
    assert_eq!(page.entries.len(), 1);
    assert_eq!(page.entries[0].outcome, AuditOutcome::Ok);
    assert!(page.entries[0].summary.starts_with("Applied to Demo Robotics via Greenhouse (job-boards.greenhouse.io): "), "{}", page.entries[0].summary);
    assert!(!page.entries[0].summary.contains("Jordan") && !page.entries[0].summary.contains('@'));
    // The screenshot: 0600 in a 0700 folder.
    let png = ws.data.join("apply").join(&sid).join("confirmation.png");
    assert!(png.exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&png).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(std::fs::metadata(png.parent().unwrap()).unwrap().permissions().mode() & 0o777, 0o700);
    }
    let row = ws.store.with(|s| s.apply_attempts().get(&sid)).unwrap().unwrap();
    assert_eq!((row.state.as_str(), row.submitted_by.as_deref()), ("submitted", Some("app")));
    assert_eq!(row.screenshot.as_deref(), Some(format!("{sid}/confirmation.png").as_str()));
    assert!(row.field_summary.total as usize >= 15);
    wait(&ws, &sid, |_| ws.ctl.closed());
}

// ------------------------------------------------------------------ the one-click rule (D19)

#[test]
fn no_submit_click_without_a_submit_command_with_the_current_rev_and_confirm() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = wait_state(&ws, &sid, St::NeedsInput);
    assert_eq!(ws.ctl.submit_clicks(), 0, "after filling");
    // Submit while fields block: refused with the list, no click.
    let e = ws.apply.submit(&sid, s.review_rev, true).unwrap_err();
    assert_eq!(code(e.clone()), (409, "blocked_fields"));
    assert_eq!(e.extra["blocking"].as_array().unwrap().len(), s.blocking.len());
    assert!(e.message.ends_with("need you before you can submit."), "{}", e.message);
    let s = to_review(&ws, &sid);
    assert_eq!(ws.ctl.submit_clicks(), 0, "after overrides");
    // A re-check: no click.
    let s2 = ws.apply.rescan(&sid).unwrap();
    assert_eq!(ws.ctl.submit_clicks(), 0, "after a re-check");
    // A stale rev, a missing confirm: refused, no click.
    assert_eq!(code(ws.apply.submit(&sid, s.review_rev.saturating_sub(1), true).unwrap_err()), (409, "rev_conflict"));
    assert_eq!(code(ws.apply.submit(&sid, s2.review_rev, false).unwrap_err()), (400, "bad_request"));
    assert_eq!(ws.ctl.submit_clicks(), 0, "after refused submits");
    // Hand-off and cancel: no click.
    ws.ctl.set_captcha_wall(true);
    wait_state(&ws, &sid, St::Handoff);
    assert_eq!(code(ws.apply.submit(&sid, s2.review_rev, true).unwrap_err()), (409, "bad_state"));
    ws.apply.cancel(&sid).unwrap();
    assert_eq!(ws.ctl.submit_clicks(), 0, "after hand-off and cancel");
    let a = ws.tracker().get(&app).cloned().unwrap();
    assert_eq!(a.status, Status::Generated, "cancel changes nothing");
}

#[test]
fn only_the_submit_handler_clicks_submit() {
    let src = std::fs::read_to_string(root().join("src/apply/session.rs")).unwrap();
    assert_eq!(src.matches("js::SUBMIT").count(), 1, "exactly one use of the submit script");
    let at = src.find("js::SUBMIT").unwrap();
    let fn_start = src[..at].rfind("fn ").unwrap();
    assert!(src[fn_start..].starts_with("fn click_submit("), "the submit script is used only in click_submit");
    assert_eq!(src.matches("click_submit(").count(), 2, "click_submit is defined once and called once");
    let call = src.rfind("click_submit(").unwrap();
    let caller = src[..call].rfind("fn ").unwrap();
    assert!(src[caller..].starts_with("fn handle_submit("), "and only from the Submit command handler");
    for other in ["fake.rs", "cdp.rs", "browser.rs", "fields.rs", "detect.rs", "state.rs", "defaults.rs"] {
        let s = std::fs::read_to_string(root().join("src/apply").join(other)).unwrap();
        assert!(!s.contains("click_submit") && !(other != "fake.rs" && s.contains("js::SUBMIT")), "{other}");
    }
    for api in std::fs::read_dir(root().join("src/api")).unwrap() {
        let s = std::fs::read_to_string(api.unwrap().path()).unwrap();
        assert!(!s.contains("js::SUBMIT") && !s.contains("click_submit"));
    }
}

#[test]
fn a_value_changed_in_brave_before_submit_is_form_changed() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    ws.ctl.set_value("#email", "jordan.s@example.com");
    let e = ws.apply.submit(&sid, s.review_rev, true).unwrap_err();
    assert_eq!(code(e.clone()), (409, "form_changed"));
    let snap: Snapshot = serde_json::from_value(e.extra["session"].clone()).unwrap();
    assert!(snap.review_rev > s.review_rev);
    let email = field(&snap, "email");
    assert_eq!((email.value.as_str(), email.source.as_str()), ("jordan.s@example.com", "browser"));
    assert_eq!(ws.ctl.submit_clicks(), 0);
    // Confirming what will actually be sent: the next submit clicks.
    ws.apply.submit(&sid, snap.review_rev, true).unwrap();
    wait_state(&ws, &sid, St::Submitted);
    assert_eq!(ws.ctl.submit_clicks(), 1);
}

#[test]
fn a_brave_edit_to_a_free_text_answer_is_fact_guarded() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    let why = field(&s, "custom_question").clone();
    let sel = "#job_application_answers_attributes_2_text_value";
    ws.ctl.set_value(sel, "I led a team of 40 engineers at Initech.");
    std::thread::sleep(Duration::from_millis(250));
    let s = ws.apply.rescan(&sid).unwrap();
    let f = s.fields.iter().find(|f| f.id == why.id).unwrap();
    assert_eq!((f.source.as_str(), f.status.as_str(), f.blocking), ("browser", "needs_input", true));
    assert!(f.note.as_deref().unwrap().ends_with("Remove that claim, or add it to your profile first if it is true."));
    assert_eq!(s.state, St::NeedsInput);
}

#[test]
fn blocked_fields_and_the_audit_entry_come_before_any_click() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    // The audit log can't be written: 500 audit_failed and nothing is clicked.
    ws.store.with(|s| Ok(s.conn().execute_batch("DROP TABLE audit_log")?)).unwrap();
    assert_eq!(code(ws.apply.submit(&sid, s.review_rev, true).unwrap_err()), (500, "audit_failed"));
    assert_eq!(ws.ctl.submit_clicks(), 0);
    assert_eq!(ws.apply.get(&sid).unwrap().state, St::Review);
}

#[test]
fn overrides_are_all_or_none_and_validated() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = wait_state(&ws, &sid, St::NeedsInput);
    let rev = s.review_rev;
    let notice = field(&s, "notice_period").id.clone();
    let auth = field(&s, "work_authorized").id.clone();
    let resume_f = field(&s, "resume").id.clone();
    let gender = field(&s, "eeo_gender").id.clone();
    let why = field(&s, "custom_question").id.clone();
    let req = |o: Vec<Override>| OverridesRequest { review_rev: rev, overrides: o };
    let e = ws.apply.overrides(&sid, &req(vec![set(&notice, "4 weeks"), set(&auth, "maybe")])).unwrap_err();
    assert_eq!(code(e.clone()), (400, "invalid_override"));
    assert_eq!(e.extra["errors"][0]["code"], "not_an_option");
    assert_eq!(e.extra["errors"][0]["field"], auth.as_str());
    let now = ws.apply.get(&sid).unwrap();
    assert_eq!(field(&now, "notice_period").value, "", "neither field changed");
    assert_eq!(now.review_rev, rev);
    for (o, want) in [
        (set(&resume_f, "x.pdf"), "not_settable"),
        (set("f99", "x"), "unknown_field"),
        (act(&notice, "set"), "missing_value"),
        (act(&notice, "accept_draft"), "not_settable"),
        (act(&field(&s, "email").id, "decline"), "cannot_decline"),
    ] {
        let e = ws.apply.overrides(&sid, &req(vec![o])).unwrap_err();
        assert_eq!((e.code, e.extra["errors"][0]["code"].as_str().unwrap()), ("invalid_override", want));
    }
    assert_eq!(code(ws.apply.overrides(&sid, &req(vec![act(&notice, "skip")])).unwrap_err()), (400, "required_field"));
    assert_eq!(code(ws.apply.overrides(&sid, &OverridesRequest { review_rev: rev + 5, overrides: vec![set(&notice, "4 weeks")] }).unwrap_err()), (409, "rev_conflict"));
    let e = ws.apply.overrides(&sid, &req(vec![set(&why, "I led a team of 40 engineers at Initech.")])).unwrap_err();
    assert_eq!(code(e.clone()), (422, "fact_guard"));
    assert_eq!(e.extra["field_id"], why.as_str());
    assert!(e.extra["problem"].as_str().is_some());
    // Decline picks the site's decline option; save for next time writes the default.
    let mut save = set(&notice, "4 weeks");
    save.save_to_defaults = true;
    let s = ws.apply.overrides(&sid, &req(vec![save, act(&gender, "decline")])).unwrap();
    assert_eq!(s.review_rev, rev + 1);
    assert_eq!((field(&s, "notice_period").source.as_str(), field(&s, "eeo_gender").source.as_str()), ("you", "declined"));
    assert_eq!(ws.ctl.value("#job_application_gender").as_deref(), Some("9"));
    let d = ws.store.with(resume::apply::defaults::ApplyDefaults::load).unwrap();
    assert_eq!(d.notice_period.as_deref(), Some("4 weeks"));
    // Too long for the field.
    let s2 = ws.apply.get(&sid).unwrap();
    let e = ws.apply.overrides(&sid, &OverridesRequest { review_rev: s2.review_rev, overrides: vec![set(&notice, &"x".repeat(300))] }).unwrap_err();
    assert_eq!(e.extra["errors"][0]["code"], "too_long");
}

#[test]
fn site_errors_need_input_then_a_fixed_resubmit_succeeds_after_the_cooldown() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4005);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    let s = wait_state(&ws, &sid, St::NeedsInput);
    let phone = field(&s, "phone");
    assert_eq!((phone.status.as_str(), phone.site_error.as_deref()), ("site_error", Some("Phone number is invalid.")));
    assert_eq!(s.site_errors[0].message, "Phone number is invalid.");
    assert_eq!(s.site_errors[0].field_id.as_deref(), Some(phone.id.as_str()));
    let audit = ws.store.with(|s| s.audit().page(Some(AuditKind::Apply), None, 10)).unwrap();
    assert_eq!(audit.entries[0].outcome, AuditOutcome::Failed);
    assert_eq!(ws.tracker().get(&app).unwrap().status, Status::Generated);
    let s = ws.apply.overrides(&sid, &OverridesRequest { review_rev: s.review_rev, overrides: vec![set(&phone.id, "+1 555 010 0100")] }).unwrap();
    assert_eq!(s.state, St::Review);
    let e = ws.apply.submit(&sid, s.review_rev, true).unwrap_err();
    assert_eq!(code(e.clone()), (429, "cooldown"));
    assert!(e.extra["retry_after_ms"].as_u64().unwrap() > 0);
    assert!(s.cooldown_until_ms.is_some());
    std::thread::sleep(Duration::from_millis(320));
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    wait_state(&ws, &sid, St::Submitted);
    assert_eq!(ws.ctl.submit_clicks(), 2);
    assert_eq!(ws.tracker().get(&app).unwrap().status, Status::Applied);
}

#[test]
fn a_captcha_after_the_click_hands_off_then_confirmation_counts_as_the_apps() {
    let mut p = fake::greenhouse_4001();
    p.on_submit = vec![SubmitOutcome::Captcha];
    let ws = ws_with(vec![p], fast());
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    let s = wait_state(&ws, &sid, St::Handoff);
    let h = s.handoff.clone().unwrap();
    assert_eq!((h.reason.as_str(), h.submit_clicked), ("captcha", true));
    assert!(ws.ctl.fronts() >= 1, "Brave was brought to the front");
    assert_eq!(code(ws.apply.cancel(&sid).unwrap_err()).1, "too_late", "the click happened: no cancel that pretends nothing was sent");
    ws.ctl.confirm_in_browser();
    let s = wait_state(&ws, &sid, St::Submitted);
    assert_eq!(s.result.unwrap().submitted_by, "app");
    assert_eq!(ws.tracker().get(&app).unwrap().status, Status::Applied);
}

#[test]
fn no_confirmation_fails_without_marking_applied() {
    let mut p = fake::greenhouse_4001();
    p.on_submit = vec![SubmitOutcome::Nothing];
    let ws = ws_with(vec![p], fast());
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    assert_eq!(code(ws.apply.cancel(&sid).unwrap_err()), (409, "too_late"));
    let s = wait_state(&ws, &sid, St::Failed);
    let e = s.error.unwrap();
    assert_eq!((e.code.as_str(), e.retryable), ("no_confirmation", false));
    assert_eq!(e.message, "We couldn't see a confirmation. Check the auto-apply window: if it was sent, set the status to Applied yourself.");
    assert_eq!(ws.tracker().get(&app).unwrap().status, Status::Generated);
    let audit = ws.store.with(|s| s.audit().page(Some(AuditKind::Apply), None, 10)).unwrap();
    assert_eq!(audit.entries[0].outcome, AuditOutcome::Failed);
    assert!(!ws.ctl.closed(), "the window stays open so the user can check");
    ws.apply.cancel(&sid).unwrap();
    wait(&ws, &sid, |_| ws.ctl.closed());
    assert_eq!(ws.apply.get(&sid).unwrap().state, St::Failed, "cancel on failed keeps failed");
}

// ------------------------------------------------------------------ user decision: no silent Applied

#[test]
fn a_confirmation_the_user_sent_in_brave_asks_before_marking_applied() {
    let ws = ws_with(vec![walled_4002()], fast());
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4002);
    let sid = start(&ws, &app).session_id;
    let s = wait_state(&ws, &sid, St::Handoff);
    assert_eq!(s.handoff.unwrap().reason, "captcha");
    ws.ctl.confirm_in_browser();
    let s = wait_state(&ws, &sid, St::Submitted);
    let r = s.result.clone().unwrap();
    assert_eq!((r.submitted_by.as_str(), r.applied, r.needs_mark_applied), ("you_in_brave", false, true));
    assert_eq!(ws.ctl.submit_clicks(), 0, "the app never clicked");
    assert_eq!(ws.tracker().get(&app).unwrap().status, Status::Generated, "not marked Applied without the user's click");
    assert!(ws.store.with(|s| s.audit().page(Some(AuditKind::Apply), None, 10)).unwrap().entries.is_empty());
    let row = ws.store.with(|s| s.apply_attempts().get(&sid)).unwrap().unwrap();
    assert_eq!((row.state.as_str(), row.submitted_by.as_deref()), ("submitted", Some("you_in_brave")));
    // One click: Mark as Applied.
    let s = ws.apply.mark_applied(&sid).unwrap();
    let r = s.result.unwrap();
    assert_eq!((r.applied, r.needs_mark_applied), (true, false));
    assert_eq!(ws.tracker().get(&app).unwrap().status, Status::Applied);
    let audit = ws.store.with(|s| s.audit().page(Some(AuditKind::Apply), None, 10)).unwrap();
    assert!(audit.entries[0].summary.starts_with("Sent in the browser by you: "));
    assert_eq!(code(ws.apply.mark_applied(&sid).unwrap_err()), (409, "bad_state"), "only once");
}

#[test]
fn mark_applied_is_refused_for_the_apps_own_submission_and_while_running() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    wait_state(&ws, &sid, St::NeedsInput);
    assert_eq!(code(ws.apply.mark_applied(&sid).unwrap_err()), (409, "bad_state"));
}

// ------------------------------------------------------------------ hand-offs (D21)

/// 4002 with its CAPTCHA in front of the whole page.
pub fn walled_4002() -> FakePage {
    let mut p = fake::greenhouse_4002();
    p.captcha_wall = true;
    p
}

#[test]
fn a_captcha_box_on_the_form_is_left_for_last_and_holds_submit() {
    let notices = Arc::new(std::sync::Mutex::new(vec![]));
    let sink = notices.clone();
    resume::scheduler::notify::set_native_sink(Some(Arc::new(move |n| sink.lock().unwrap().push(n))));
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Captcha-Box", fake::GREENHOUSE_4002);
    let sid = start(&ws, &app).session_id;
    let s = wait(&ws, &sid, |s| matches!(s.state, St::NeedsInput | St::Review | St::Handoff));
    assert_ne!(s.state, St::Handoff, "the rest is filled in first");
    assert_eq!(field(&s, "last_name").value, "Sample");
    assert!(s.captcha_waiting);
    let s = to_review(&ws, &sid);
    assert!(s.captcha_waiting && !s.can_submit);
    let fronts = ws.ctl.fronts();
    let refused = |rev| assert_eq!(code(ws.apply.submit(&sid, rev, true).unwrap_err()), (409, "captcha_waiting"));
    refused(s.review_rev);
    assert!(ws.ctl.fronts() > fronts, "the window with the CAPTCHA comes to the front");
    // Told once the box has waited a few looks: a slow machine takes longer over them.
    let told = || notices.lock().unwrap().iter().filter(|n: &&resume::scheduler::notify::Native| n.app_id.as_deref() == Some(app.as_str())).cloned().collect::<Vec<_>>();
    wait(&ws, &sid, |_| !told().is_empty());
    // The picture puzzle opened from the box is still the user's turn, not a new hand-off.
    ws.ctl.set_captcha_wall(true);
    std::thread::sleep(Duration::from_millis(100));
    let s = ws.apply.get(&sid).unwrap();
    assert_eq!((s.state, s.captcha_waiting, s.can_submit), (St::Review, true, false));
    refused(s.review_rev);
    // Done: Submit opens. The answer expires: it closes again.
    ws.ctl.set_captcha_wall(false);
    wait(&ws, &sid, |s| s.can_submit && !s.captcha_waiting);
    ws.ctl.set_captcha(true);
    wait(&ws, &sid, |s| !s.can_submit && s.captcha_waiting);
    ws.ctl.set_captcha(false);
    let s = wait(&ws, &sid, |s| s.can_submit);
    assert_eq!(ws.ctl.submit_clicks(), 0, "completing the CAPTCHA never submits");
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    wait_state(&ws, &sid, St::Submitted);
    assert_eq!(ws.ctl.submit_clicks(), 1);
    let told = told();
    assert_eq!(told.len(), 1, "one notification: {told:?}");
    assert!(told[0].title.ends_with(" needs you") && told[0].body.contains("CAPTCHA"), "{told:?}");
}

#[test]
fn a_check_after_the_submit_click_never_carries_on_by_itself() {
    let mut p = fake::greenhouse_4001();
    p.on_submit = vec![SubmitOutcome::Captcha];
    let ws = ws_with(vec![p], fast());
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    wait_state(&ws, &sid, St::Handoff);
    ws.ctl.set_captcha(false);
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(ws.apply.get(&sid).unwrap().state, St::Handoff, "the site may be sending it");
    ws.ctl.confirm_in_browser();
    assert_eq!(wait_state(&ws, &sid, St::Submitted).result.unwrap().submitted_by, "app");
}

#[test]
fn hand_offs_name_their_reason_and_fill_nothing() {
    let ws = ws_with(vec![walled_4002(), fake::greenhouse_4003()], fast());
    let cases = [
        (fake::GREENHOUSE_4002, "captcha", "This site wants you to prove you're human. Complete the check in the auto-apply window yourself. Bullmastiff never solves these."),
        (fake::GREENHOUSE_4003, "login", "This listing asks you to sign in. Sign in in the auto-apply window (it's a separate browser profile just for auto-apply), then press Continue. Bullmastiff never creates accounts or types passwords."),
    ];
    for (i, (url, reason, message)) in cases.iter().enumerate() {
        let app = mission(&ws, &format!("Demo-Robotics-Handoff-{i}"), url);
        let fills = ws.ctl.fills().len();
        let sid = start(&ws, &app).session_id;
        let s = wait_state(&ws, &sid, St::Handoff);
        let h = s.handoff.unwrap();
        assert_eq!((h.reason.as_str(), h.message.as_str(), h.submit_clicked), (*reason, *message, false));
        assert_eq!(ws.ctl.fills().len(), fills, "nothing filled");
        assert_eq!(s.step, "Waiting for you in the browser");
        // Continue while still blocked: stays, then a quick second Continue is a cooldown.
        let s = ws.apply.rescan(&sid).unwrap();
        assert_eq!(s.state, St::Handoff);
        assert_eq!(code(ws.apply.rescan(&sid).unwrap_err()), (429, "cooldown"));
        ws.apply.cancel(&sid).unwrap();
        wait_state(&ws, &sid, St::Cancelled);
    }
}

#[test]
fn an_unknown_required_element_hands_off_with_its_label() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Platform", "https://jobs.lever.co/demo-robotics/0002");
    let sid = start(&ws, &app).session_id;
    let s = wait_state(&ws, &sid, St::Handoff);
    let h = s.handoff.unwrap();
    assert_eq!(h.reason, "unknown_element");
    assert_eq!(h.message, "The form has a part Bullmastiff doesn't recognise: \"Describe your ideal team\". Fill it in the auto-apply window, then press Continue.");
}

#[test]
fn missing_markers_hand_off_as_unknown_page_and_continue_after_the_user_fixes_it() {
    let mut p = fake::greenhouse_4001();
    p.markers = false;
    let ws = ws_with(vec![p], fast());
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = wait_state(&ws, &sid, St::Handoff);
    let h = s.handoff.unwrap();
    assert_eq!((h.reason.as_str(), h.message.as_str()), ("unknown_page", "This doesn't look like a Greenhouse application form. Check the auto-apply window, then press Continue, or Cancel."));
    assert!(ws.ctl.fills().is_empty());
}

#[test]
fn a_completed_check_carries_on_without_continue_and_keeps_what_the_user_typed() {
    let ws = ws_with(vec![walled_4002()], fast());
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4002);
    let sid = start(&ws, &app).session_id;
    wait_state(&ws, &sid, St::Handoff);
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(ws.apply.get(&sid).unwrap().state, St::Handoff, "nothing moves until the user has done it");
    assert!(ws.ctl.fills().is_empty());
    ws.ctl.set_value("#first_name", "Jo");
    ws.ctl.set_captcha_wall(false);
    let s = wait(&ws, &sid, |s| matches!(s.state, St::NeedsInput | St::Review));
    let first = field(&s, "first_name");
    assert_eq!((first.value.as_str(), first.source.as_str()), ("Jo", "browser"));
    assert_eq!(ws.ctl.value("#first_name").as_deref(), Some("Jo"), "never overwritten");
    assert_eq!(field(&s, "last_name").value, "Sample", "empty fields were filled");
}

#[test]
fn leaving_the_ats_host_hands_off_and_stops_filling() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = wait_state(&ws, &sid, St::NeedsInput);
    ws.ctl.navigate("https://evil.example.com/phish");
    let s2 = wait_state(&ws, &sid, St::Handoff);
    let h = s2.handoff.unwrap();
    assert_eq!(h.reason, "off_domain");
    assert_eq!(h.message, "The page moved to evil.example.com, outside job-boards.greenhouse.io. Bullmastiff stopped filling. Go back in the browser, then press Continue, or Cancel.");
    let notice = field(&s, "notice_period").id.clone();
    assert_eq!(code(ws.apply.overrides(&sid, &OverridesRequest { review_rev: s2.review_rev, overrides: vec![set(&notice, "4 weeks")] }).unwrap_err()), (409, "bad_state"));
    assert!(ws.ctl.fills().iter().all(|(_, host)| host == "job-boards.greenhouse.io"), "nothing filled elsewhere");
}

// ------------------------------------------------------------------ failures, cancel and expiry (D5)

#[test]
fn a_page_that_never_loads_fails_with_page_timeout() {
    let mut p = fake::greenhouse_4001();
    p.hang_on_load = true;
    let ws = ws_with(vec![p], fast());
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = wait_state(&ws, &sid, St::Failed);
    let e = s.error.unwrap();
    assert_eq!((e.code.as_str(), e.retryable), ("page_timeout", true));
    let row = ws.store.with(|s| s.apply_attempts().get(&sid)).unwrap().unwrap();
    assert_eq!((row.state.as_str(), row.error_code.as_deref()), ("failed", Some("page_timeout")));
}

#[test]
fn cancel_while_filling_sends_nothing_and_changes_nothing() {
    let ws = ws();
    ws.ctl.set_fill_delay(Duration::from_millis(100));
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    wait_state(&ws, &sid, St::Filling);
    let t = Instant::now();
    let s = ws.apply.cancel(&sid).unwrap();
    assert_eq!(s.state, St::Cancelled);
    assert!(t.elapsed() < Duration::from_secs(1));
    assert_eq!(s.error.unwrap().code, "cancelled");
    wait(&ws, &sid, |_| ws.ctl.closed());
    assert_eq!(ws.ctl.submit_clicks(), 0);
    assert_eq!(ws.tracker().get(&app).unwrap().status, Status::Generated);
    let row = ws.store.with(|s| s.apply_attempts().get(&sid)).unwrap().unwrap();
    assert_eq!(row.state, "cancelled");
    assert_eq!(code(ws.apply.cancel(&sid).unwrap_err()), (409, "bad_state"));
}

#[test]
fn an_idle_review_expires_as_cancelled() {
    let t = Timeouts { idle: Duration::from_millis(300), ..fast() };
    let ws = ws_with(fake::all_pages(), t);
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    wait_state(&ws, &sid, St::NeedsInput);
    // Reads don't count as activity here: wait without touching the session.
    std::thread::sleep(Duration::from_millis(700));
    let s = ws.apply.get(&sid).unwrap();
    assert_eq!(s.state, St::Cancelled);
    assert_eq!(s.error.unwrap().code, "expired");
    assert_eq!(ws.ctl.submit_clicks(), 0);
    assert!(ws.ctl.closed());
}

#[test]
fn a_closed_browser_fails_the_session() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    wait_state(&ws, &sid, St::NeedsInput);
    ws.ctl.close_browser();
    let s = wait_state(&ws, &sid, St::Failed);
    assert_eq!(s.error.unwrap().code, "browser_closed");
}

#[test]
fn one_session_at_a_time_and_start_preconditions() {
    let ws = ws();
    let a = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let b = mission(&ws, "Demo-Robotics-Platform", fake::LEVER_0001);
    let sid = start(&ws, &a).session_id;
    wait(&ws, &sid, |s| s.state != St::Detecting);
    let app_b = ws.tracker().get(&b).cloned().unwrap();
    let e = ws.apply.start(&app_b).unwrap_err();
    assert_eq!(code(e.clone()), (409, "apply_busy"));
    assert_eq!(e.extra["session_id"], sid.as_str());
    assert_eq!(ws.ctl.launches(), 1, "no second browser");
    ws.apply.cancel(&sid).unwrap();
    // No link, unsupported site, missing resume.
    let pasted = ws.tracker().record_build(BuildRecord { job: "Pasted".into(), slug: "Pasted".into(), jd_file: ws.dir.path().join("jobs/p.txt"), pdf: ws.out.join("p.pdf"), tex: ws.out.join("p.tex"), report: Report::default() }).unwrap();
    assert_eq!(code(ws.apply.start(&ws.tracker().get(&pasted).cloned().unwrap()).unwrap_err()), (422, "no_listing_url"));
    let other = mission(&ws, "Sample-Co-UI", "http://careers.sample.example.com/jobs/ui-engineer");
    assert_eq!(code(ws.apply.start(&ws.tracker().get(&other).cloned().unwrap()).unwrap_err()), (422, "unsupported_site"));
    // desktop-security-hardening D4: a board whose terms forbid automation is refused with its reason.
    let board = mission(&ws, "Sample-Co-Board", "https://www.linkedin.com/jobs/view/1001");
    let e = ws.apply.start(&ws.tracker().get(&board).cloned().unwrap()).unwrap_err();
    assert_eq!(code(e.clone()), (422, "portal_forbids_automation"));
    assert_eq!(e.message, NO_AUTOMATION_COPY);
    let sub = mission(&ws, "Sample-Co-Board-Uk", "https://uk.indeed.com/viewjob?jk=1001");
    assert_eq!(code(ws.apply.start(&ws.tracker().get(&sub).cloned().unwrap()).unwrap_err()), (422, "portal_forbids_automation"));
    assert_eq!(ws.ctl.launches(), 1, "a refused portal never launches the browser");
    let gone = mission(&ws, "Demo-Robotics-Gone", fake::ASHBY_0001);
    std::fs::remove_file(ws.out.join("Jordan-Demo-Robotics-Gone-Resume.pdf")).unwrap();
    assert_eq!(code(ws.apply.start(&ws.tracker().get(&gone).cloned().unwrap()).unwrap_err()), (422, "resume_missing"));
    assert_eq!(ws.ctl.launches(), 1);
}

#[test]
fn brave_missing_is_503_and_stores_no_attempt() {
    let dir = tempfile::tempdir().unwrap();
    let _ = dir;
    let ws = ws();
    let a = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let cfg_apply = ApplyState::new(
        ApplyConfig { data_dir: ws.data.clone(), out_dir: ws.out.clone(), paths: Paths::new(&ws.data.join("profile.toml"), &ws.data.join("lexicon.txt")), timeouts: fast(), detect: resume::apply::detect::DetectEnv::none(), cover_pdf: Arc::new(|_: &str| anyhow::bail!("none")) },
        Arc::new(FakeFactory::unavailable(resume::apply::browser::NOT_INSTALLED)),
        ws.store.clone(),
    );
    let e = cfg_apply.start(&ws.tracker().get(&a).cloned().unwrap()).unwrap_err();
    assert_eq!((e.status, e.code, e.message.as_str()), (503, "browser_unavailable", "No supported browser found. Install Brave, Chrome or Edge, then Check again."));
    assert!(ws.store.with(|s| s.apply_attempts().list_for_app(&a)).unwrap().is_empty());
}

#[test]
fn an_already_submitted_mission_is_refused() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    wait_state(&ws, &sid, St::Submitted);
    let e = ws.apply.start(&ws.tracker().get(&app).cloned().unwrap()).unwrap_err();
    assert_eq!(code(e.clone()), (409, "already_submitted"));
    assert_eq!(e.extra["attempt_id"], sid.as_str());
}

// ------------------------------------------------------------------ review finding: never apply twice by accident (D32)

/// The safety rule: once the app clicked submit for a mission (whatever came of it), or the user
/// sent it in Brave, a new start must carry the user's explicit "Apply again anyway".
fn assert_maybe_applied(ws: &Ws, app: &str, by: &str) {
    let a = ws.tracker().get(app).cloned().unwrap();
    let launches = ws.ctl.launches();
    let e = ws.apply.start(&a).unwrap_err();
    assert_eq!(code(e.clone()), (409, "maybe_applied"), "{}", e.message);
    assert!(e.message.starts_with("You may have already applied to Demo Robotics on "), "{}", e.message);
    assert_eq!(e.extra["by"], by);
    assert_eq!(e.extra["company"], "Demo Robotics");
    assert!(e.extra["at_ms"].as_u64().is_some_and(|ms| ms > 1_700_000_000_000), "{:?}", e.extra);
    assert_eq!(ws.ctl.launches(), launches, "no browser before the user confirms");
    let e = ws.apply.start_confirmed(&a, false).unwrap_err();
    assert_eq!(code(e), (409, "maybe_applied"), "confirm: false is no confirmation");
    let s = ws.apply.start_confirmed(&a, true).expect("Apply again anyway starts");
    assert_eq!(s.state, St::Detecting);
    ws.apply.cancel(&s.session_id).unwrap();
}

#[test]
fn a_click_with_no_confirmation_needs_apply_again_anyway() {
    let mut p = fake::greenhouse_4001();
    p.on_submit = vec![SubmitOutcome::Nothing];
    let ws = ws_with(vec![p], fast());
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    wait_state(&ws, &sid, St::Failed);
    ws.apply.cancel(&sid).unwrap();
    wait(&ws, &sid, |_| ws.ctl.closed());
    assert_maybe_applied(&ws, &app, "app");
}

#[test]
fn a_click_the_site_refused_then_cancelled_needs_apply_again_anyway() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4005);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    wait_state(&ws, &sid, St::NeedsInput);
    ws.apply.cancel(&sid).unwrap();
    assert_maybe_applied(&ws, &app, "app");
}

#[test]
fn a_hand_sent_confirmation_not_marked_needs_apply_again_anyway() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4002);
    let sid = start(&ws, &app).session_id;
    wait_state(&ws, &sid, St::NeedsInput);
    ws.ctl.confirm_in_browser();
    wait_state(&ws, &sid, St::Submitted);
    // "Not now": the mission stays Generated, and the next start asks first.
    assert_maybe_applied(&ws, &app, "you_in_brave");
}

/// Review round 1 (#5): the D32 refusal comes before anything else: the failed session's window,
/// which the user was told to check, stays open.
#[test]
fn a_refused_restart_leaves_the_window_to_check_open() {
    let mut p = fake::greenhouse_4001();
    p.on_submit = vec![SubmitOutcome::Nothing];
    let ws = ws_with(vec![p], fast());
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    let s = to_review(&ws, &sid);
    ws.apply.submit(&sid, s.review_rev, true).unwrap();
    wait_state(&ws, &sid, St::Failed);
    let a = ws.tracker().get(&app).cloned().unwrap();
    assert_eq!(ws.apply.start(&a).unwrap_err().code, "maybe_applied");
    std::thread::sleep(Duration::from_millis(50));
    assert!(!ws.ctl.closed(), "the no_confirmation window stays open for the user to check");
}

/// Review round 1 (#6): when the store can't say whether a submit happened, start refuses.
#[test]
fn maybe_applied_fails_closed_when_the_store_cannot_answer() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    ws.store.with(|s| Ok(s.conn().execute_batch("ALTER TABLE audit_log RENAME TO audit_log_away")?)).unwrap();
    let e = ws.apply.start(&ws.tracker().get(&app).cloned().unwrap()).unwrap_err();
    assert_eq!(code(e), (500, "internal"));
    assert_eq!(ws.ctl.launches(), 0);
    ws.store.with(|s| Ok(s.conn().execute_batch("ALTER TABLE audit_log_away RENAME TO audit_log")?)).unwrap();
}

/// Review round 2: Mark as Applied writes an `apply` audit entry too; the warning still says the
/// user sent it in Brave, never that Bullmastiff pressed Submit.
#[test]
fn a_marked_hand_send_set_back_to_generated_warns_as_sent_in_brave() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4002);
    let sid = start(&ws, &app).session_id;
    wait_state(&ws, &sid, St::NeedsInput);
    ws.ctl.confirm_in_browser();
    wait_state(&ws, &sid, St::Submitted);
    ws.apply.mark_applied(&sid).unwrap();
    ws.tracker().set_status(&app, Status::Generated).unwrap();
    let e = ws.apply.start(&ws.tracker().get(&app).cloned().unwrap()).unwrap_err();
    assert_eq!(e.code, "maybe_applied");
    assert_eq!(e.extra["by"], "you_in_brave");
}

#[test]
fn an_attempt_without_a_click_starts_again_without_asking() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    to_review(&ws, &sid);
    ws.apply.cancel(&sid).unwrap();
    let again = start(&ws, &app);
    assert_eq!(again.state, St::Detecting);
    ws.apply.cancel(&again.session_id).unwrap();
}

#[test]
fn lever_never_answers_the_kubernetes_radio_or_the_consent() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Platform", "https://jobs.lever.co/demo-robotics/0001");
    let sid = start(&ws, &app).session_id;
    let s = wait_state(&ws, &sid, St::NeedsInput);
    let k8s = s.fields.iter().find(|f| f.key.as_str() == "custom_choice").unwrap();
    assert_eq!((k8s.source.as_str(), k8s.value.as_str(), k8s.blocking), ("needs_you", "", true));
    let consent = field(&s, "consent");
    assert_eq!((consent.source.as_str(), consent.value.as_str(), consent.blocking), ("needs_you", "false", true));
    assert_eq!(ws.ctl.value("input[name=\"consent[store]\"]").as_deref(), Some("false"));
    assert_eq!(ws.ctl.value("input[name=\"cards[demo-card-1][field1]\"]").as_deref(), Some(""));
    assert_eq!(field(&s, "full_name").value, "Jordan Sample");
    assert_eq!(field(&s, "x").source.as_str(), "profile", "the fictional profile has an X link");
}

#[test]
fn stale_attempts_are_closed_on_start_up() {
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    ws.store
        .with(|s| {
            s.apply_attempts().insert(&resume::store::apply::NewAttempt {
                id: "ap-1765100000000-000001",
                app_id: &app,
                ats: "greenhouse",
                listing_url: fake::GREENHOUSE_4001,
                target_host: "job-boards.greenhouse.io",
                state: "filling",
                started_ms: 1,
            })
        })
        .unwrap();
    let _again = ApplyState::new(
        ApplyConfig { data_dir: ws.data.clone(), out_dir: ws.out.clone(), paths: Paths::new(&ws.data.join("profile.toml"), &ws.data.join("lexicon.txt")), timeouts: fast(), detect: resume::apply::detect::DetectEnv::none(), cover_pdf: Arc::new(|_: &str| anyhow::bail!("none")) },
        Arc::new(FakeFactory::new(vec![])),
        ws.store.clone(),
    );
    let row = ws.store.with(|s| s.apply_attempts().get("ap-1765100000000-000001")).unwrap().unwrap();
    assert_eq!((row.state.as_str(), row.error_code.as_deref()), ("failed", Some("server_restarted")));
}

#[test]
fn uploads_outside_the_output_folder_are_refused() {
    let ws = ws();
    // A mission whose PDF path points outside output/.
    let outside = ws.dir.path().join("elsewhere.pdf");
    std::fs::write(&outside, b"%PDF").unwrap();
    let source = Source { url: fake::GREENHOUSE_4001.into(), strategy: "jsonld".into(), title: None, company: None, quality: 1.0, checks: vec![] };
    let app = ws.tracker().record_build(BuildRecord { job: "Odd".into(), slug: "Odd".into(), jd_file: ws.dir.path().join("jobs/o.txt"), pdf: outside, tex: ws.out.join("o.tex"), report: Report { source: Some(source), ..Default::default() } }).unwrap();
    assert_eq!(code(ws.apply.start(&ws.tracker().get(&app).cloned().unwrap()).unwrap_err()), (422, "resume_missing"));
    let _ = Path::new("/");
}

// ================================================================== A7: the HTTP API (D26, D27)

pub mod http {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Method, Request, StatusCode};
    use axum::Router;
    use http_body_util::BodyExt;
    use resume::server::{router, AccountConfig, AppConfig, AppState, PrivacyConfig};
    use serde_json::{json, Value};
    use std::collections::BTreeSet;
    use tower::ServiceExt;

    pub struct Hws {
        pub ws: Ws,
        pub app: Router,
    }

    /// The server around a [`Ws`] (fake browser, fictional profile, temp data dir).
    pub fn hws_with(pages: Vec<FakePage>, t: Timeouts, unavailable: bool) -> Hws {
        let mut ws = ws_with(pages, t.clone());
        if unavailable {
            let cfg = ApplyConfig {
                data_dir: ws.data.clone(),
                out_dir: ws.out.clone(),
                paths: { let mut p = Paths::new(&ws.data.join("profile.toml"), &ws.data.join("lexicon.txt")); p.out = ws.out.clone(); p },
                timeouts: t,
                detect: resume::apply::detect::DetectEnv::none(),
                cover_pdf: Arc::new(|_: &str| anyhow::bail!("none")),
            };
            ws.apply = Arc::new(ApplyState::new(cfg, Arc::new(FakeFactory::unavailable(resume::apply::browser::NOT_INSTALLED)), ws.store.clone()));
        }
        let cfg = AppConfig {
            store: ws.store.clone(),
            jobs_dir: ws.dir.path().join("jobs"),
            out_dir: ws.out.clone(),
            builder: Arc::new(|_: &str, _: &resume::engine::TailorOpts, _: &mut dyn FnMut(String)| anyhow::bail!("no builds here")),
            analyzer: Arc::new(|_: &str| anyhow::bail!("unused")),
            fetcher: Arc::new(|_: &str, _: &mut dyn FnMut(String)| anyhow::bail!("no fetch in tests")),
        };
        let state = AppState::new(cfg).unwrap();
        state.enable_account(AccountConfig { profile: ws.data.join("profile.toml") }).unwrap();
        state.enable_privacy(PrivacyConfig { data_dir: ws.data.clone(), profile: ws.data.join("profile.toml") }).unwrap();
        state.enable_apply(ws.apply.clone()).unwrap();
        Hws { ws, app: router(state) }
    }

    pub fn hws() -> Hws {
        hws_with(fake::all_pages(), fast(), false)
    }

    pub fn req(method: Method, uri: &str, body: Option<Value>, tutorial: bool) -> Request<Body> {
        let mut b = Request::builder().method(method).uri(uri).header(header::HOST, "127.0.0.1:8180");
        if tutorial {
            b = b.header("x-resume-tutorial", "1");
        }
        match body {
            Some(v) => b.header(header::CONTENT_TYPE, "application/json").body(Body::from(v.to_string())).unwrap(),
            None => b.body(Body::empty()).unwrap(),
        }
    }

    pub async fn call(app: &Router, r: Request<Body>) -> (StatusCode, Value) {
        let res = app.clone().oneshot(r).await.unwrap();
        let s = res.status();
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }

    pub async fn sign_in(h: &Hws) {
        let (s, v) = call(&h.app, req(Method::PUT, "/api/account", Some(json!({"name": "Jordan Sample", "email": "jordan.sample@example.com"})), false)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
    }

    fn contract(name: &str) -> Value {
        let p = root().join("tests/fixtures/apply/contract").join(name);
        serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap()
    }

    /// The same keys at every level (objects; arrays by their first element), like the contract.
    pub fn same_shape(want: &Value, got: &Value, path: &str) {
        match (want, got) {
            (Value::Object(w), Value::Object(g)) => {
                let wk: BTreeSet<&String> = w.keys().filter(|k| !k.starts_with('$')).collect();
                let gk: BTreeSet<&String> = g.keys().collect();
                // `$ref` placeholders and maps keyed by data (counts by source/status) aren't shapes.
                if w.contains_key("$ref") || path.ends_with("by_source") || path.ends_with("by_status") {
                    return;
                }
                assert_eq!(wk, gk, "keys at {path}");
                for k in wk {
                    same_shape(&w[k], &g[k], &format!("{path}.{k}"));
                }
            }
            (Value::Array(w), Value::Array(g)) => {
                if let (Some(a), Some(b)) = (w.first(), g.first()) {
                    same_shape(a, b, &format!("{path}[0]"));
                }
            }
            (Value::Null, _) | (_, Value::Null) => {}
            (w, g) => {
                let kind = |v: &Value| match v {
                    Value::Bool(_) => "bool",
                    Value::Number(_) => "number",
                    Value::String(_) => "string",
                    _ => "other",
                };
                assert_eq!(kind(w), kind(g), "type at {path}: {w} vs {g}");
            }
        }
    }

    async fn wait_http(h: &Hws, sid: &str, st: &str) -> Value {
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            let (_, v) = call(&h.app, req(Method::GET, &format!("/api/apply/sessions/{sid}"), None, false)).await;
            if v["state"] == st {
                return v;
            }
            assert!(Instant::now() < until, "waiting for {st}: {}", v["state"]);
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    }

    fn fid(s: &Value, key: &str) -> String {
        s["fields"].as_array().unwrap().iter().find(|f| f["key"] == key).unwrap()["id"].as_str().unwrap().to_string()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn every_route_answers_the_contract_shape() {
        let h = hws();
        sign_in(&h).await;
        let app = mission(&h.ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let _pasted = mission(&h.ws, "Sample-Co-UI", "http://careers.sample.example.com/jobs/ui-engineer");
        // #1 missions
        let (s, v) = call(&h.app, req(Method::GET, "/api/apply/missions", None, false)).await;
        assert_eq!(s, StatusCode::OK);
        same_shape(&contract("missions.json"), &v, "missions");
        let gh = v["missions"].as_array().unwrap().iter().find(|m| m["app_id"] == app.as_str()).unwrap();
        assert_eq!((gh["supported"].clone(), gh["ats"].clone(), gh["company"].clone()), (json!(true), json!("greenhouse"), json!("Demo Robotics")));
        let other = v["missions"].as_array().unwrap().iter().find(|m| m["reason"] == "unsupported_site").unwrap();
        assert_eq!(other["supported"], false);
        let board = mission(&h.ws, "Sample-Co-Board", "https://www.linkedin.com/jobs/view/1001");
        let (_, v) = call(&h.app, req(Method::GET, "/api/apply/missions", None, false)).await;
        let m = v["missions"].as_array().unwrap().iter().find(|m| m["app_id"] == board.as_str()).unwrap();
        assert_eq!((m["supported"].clone(), m["reason"].clone()), (json!(false), json!("portal_forbids_automation")), "{m}");
        // #2 details
        let (s, v) = call(&h.app, req(Method::GET, &format!("/api/apply/{app}/details"), None, false)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        same_shape(&contract("details.json"), &v, "details");
        assert!(v["rows"].as_array().unwrap().iter().any(|r| r["key"] == "email" && r["copyable"] == true));
        // #14/#15 defaults
        let (s, v) = call(&h.app, req(Method::GET, "/api/apply/defaults", None, false)).await;
        assert_eq!((s, v.clone()), (StatusCode::OK, contract("defaults-empty.json")));
        let (s, v) = call(&h.app, req(Method::PUT, "/api/apply/defaults", Some(contract("defaults.json")), false)).await;
        assert_eq!((s, v), (StatusCode::OK, contract("defaults.json")));
        // #4 current before
        let (_, v) = call(&h.app, req(Method::GET, "/api/apply/current", None, false)).await;
        assert_eq!(v, contract("current-none.json"));
        // #3 start
        let (s, v) = call(&h.app, req(Method::POST, &format!("/api/apply/{app}/start"), Some(json!({})), false)).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        same_shape(&contract("start-response.json"), &v, "start");
        let sid = v["session_id"].as_str().unwrap().to_string();
        let (_, cur) = call(&h.app, req(Method::GET, "/api/apply/current", None, false)).await;
        assert_eq!(cur["session"]["session_id"], sid.as_str());
        // #5 needs input
        let s1 = wait_http(&h, &sid, "needs_input").await;
        same_shape(&contract("session-needs-input.json"), &s1, "needs_input");
        // #7 overrides -> review (work authorisation and sponsorship come from the stored defaults)
        let body = json!({"review_rev": s1["review_rev"], "overrides": [{"field_id": fid(&s1, "custom_question"), "action": "accept_draft"}]});
        let (s, v) = call(&h.app, req(Method::POST, &format!("/api/apply/sessions/{sid}/fill-overrides"), Some(body), false)).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(v["state"], "review", "{}", v["blocking"]);
        same_shape(&contract("session-review.json"), &v, "review");
        // #11 focus
        let (s, v) = call(&h.app, req(Method::POST, &format!("/api/apply/sessions/{sid}/focus"), Some(json!({})), false)).await;
        assert_eq!((s, v), (StatusCode::OK, json!({"ok": true})));
        // #9 submit
        let rev = v_rev(&h, &sid).await;
        let (s, v) = call(&h.app, req(Method::POST, &format!("/api/apply/sessions/{sid}/submit"), Some(json!({"review_rev": rev, "confirm": true})), false)).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        same_shape(&contract("submit-response.json"), &v, "submit");
        let done = wait_http(&h, &sid, "submitted").await;
        same_shape(&contract("session-submitted.json"), &done, "submitted");
        // #12 attempts and #13 screenshot
        let (s, v) = call(&h.app, req(Method::GET, &format!("/api/apply/attempts?app_id={app}"), None, false)).await;
        assert_eq!(s, StatusCode::OK);
        same_shape(&contract("attempts.json"), &v, "attempts");
        let res = h.app.clone().oneshot(req(Method::GET, &format!("/api/apply/attempts/{sid}/screenshot"), None, false)).await.unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        assert_eq!(res.headers()[header::CONTENT_TYPE], "image/png");
        assert_eq!(res.headers()[header::CACHE_CONTROL], "no-store");
        // #4 current after: nothing running.
        let (_, v) = call(&h.app, req(Method::GET, "/api/apply/current", None, false)).await;
        assert_eq!(v, contract("current-none.json"));
    }

    async fn v_rev(h: &Hws, sid: &str) -> u64 {
        let (_, v) = call(&h.app, req(Method::GET, &format!("/api/apply/sessions/{sid}"), None, false)).await;
        v["review_rev"].as_u64().unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn handoff_failed_cancel_and_mark_applied_shapes() {
        let mut hang = fake::greenhouse_4005();
        hang.url = fake::GREENHOUSE_4001.into();
        hang.hang_on_load = true;
        let h = hws_with(vec![walled_4002(), hang], fast(), false);
        sign_in(&h).await;
        let a = mission(&h.ws, "Demo-Robotics-Captcha", fake::GREENHOUSE_4002);
        let (_, v) = call(&h.app, req(Method::POST, &format!("/api/apply/{a}/start"), Some(json!({})), false)).await;
        let sid = v["session_id"].as_str().unwrap().to_string();
        let s = wait_http(&h, &sid, "handoff").await;
        same_shape(&contract("session-handoff.json"), &s, "handoff");
        // The user submits in Brave: the Mark as Applied prompt, then the one click.
        h.ws.ctl.confirm_in_browser();
        let s = wait_http(&h, &sid, "submitted").await;
        same_shape(&contract("session-you-in-brave.json"), &s, "you_in_brave");
        assert_eq!((s["result"]["applied"].clone(), s["result"]["needs_mark_applied"].clone()), (json!(false), json!(true)));
        let (_, cur) = call(&h.app, req(Method::GET, "/api/apply/current", None, false)).await;
        assert_eq!(cur["session"]["session_id"], sid.as_str(), "current keeps a session waiting for Mark as Applied");
        let (s2, v) = call(&h.app, req(Method::POST, &format!("/api/apply/sessions/{sid}/mark-applied"), Some(json!({})), false)).await;
        assert_eq!(s2, StatusCode::OK, "{v}");
        same_shape(&contract("mark-applied-response.json"), &v, "mark_applied");
        assert_eq!(v["result"]["applied"], true);
        let (_, cur) = call(&h.app, req(Method::GET, "/api/apply/current", None, false)).await;
        assert_eq!(cur, contract("current-none.json"));
        // A page that never loads: failed; then a cancel response on a fresh session.
        let b = mission(&h.ws, "Demo-Robotics-Hang", fake::GREENHOUSE_4001);
        let (_, v) = call(&h.app, req(Method::POST, &format!("/api/apply/{b}/start"), Some(json!({})), false)).await;
        let sid = v["session_id"].as_str().unwrap().to_string();
        let s = wait_http(&h, &sid, "failed").await;
        same_shape(&contract("session-failed.json"), &s, "failed");
        let (s3, v) = call(&h.app, req(Method::POST, &format!("/api/apply/sessions/{sid}/cancel"), Some(json!({})), false)).await;
        assert_eq!(s3, StatusCode::OK, "{v}");
        assert_eq!(v["state"], "failed", "cancel on failed closes the window and keeps failed");
        same_shape(&contract("cancel-response.json"), &v, "cancel");
    }

    /// Review finding (D32): a mission whose submit the app clicked starts again only with `confirm: true`.
    #[tokio::test(flavor = "multi_thread")]
    async fn a_second_start_after_a_click_needs_confirm_true() {
        let mut p = fake::greenhouse_4001();
        p.on_submit = vec![SubmitOutcome::Nothing];
        let h = hws_with(vec![p], fast(), false);
        sign_in(&h).await;
        let app = mission(&h.ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let post = |uri: String, body: Value| req(Method::POST, &uri, Some(body), false);
        let mine = |v: &Value| v["missions"].as_array().unwrap().iter().find(|m| m["app_id"] == app.as_str()).unwrap().clone();
        let (_, v) = call(&h.app, req(Method::GET, "/api/apply/missions", None, false)).await;
        assert_eq!(mine(&v)["maybe_applied"], Value::Null, "{v}");
        let (s, v) = call(&h.app, post(format!("/api/apply/{app}/start"), json!({}))).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        let sid = v["session_id"].as_str().unwrap().to_string();
        let s1 = wait_http(&h, &sid, "needs_input").await;
        let body = json!({"review_rev": s1["review_rev"], "overrides": [
            {"field_id": fid(&s1, "notice_period"), "action": "set", "value": "4 weeks"},
            {"field_id": fid(&s1, "custom_question"), "action": "accept_draft"},
            {"field_id": fid(&s1, "work_authorized"), "action": "set", "value": "1"},
            {"field_id": fid(&s1, "needs_sponsorship"), "action": "set", "value": "0"}]});
        let (_, v) = call(&h.app, post(format!("/api/apply/sessions/{sid}/fill-overrides"), body)).await;
        assert_eq!(v["state"], "review", "{v}");
        let (s, _) = call(&h.app, post(format!("/api/apply/sessions/{sid}/submit"), json!({"review_rev": v["review_rev"], "confirm": true}))).await;
        assert_eq!(s, StatusCode::ACCEPTED);
        wait_http(&h, &sid, "failed").await;
        let _ = call(&h.app, post(format!("/api/apply/sessions/{sid}/cancel"), json!({}))).await;
        // The missions doc says so before any start, so the HUD can warn first.
        let (_, v) = call(&h.app, req(Method::GET, "/api/apply/missions", None, false)).await;
        let m = mine(&v);
        assert_eq!(m["maybe_applied"]["by"], "app", "{m}");
        assert!(m["maybe_applied"]["at_ms"].as_u64().is_some_and(|ms| ms > 1_700_000_000_000), "{m}");
        // Refused without the flag, with what the warning needs.
        for body in [json!({}), json!({"confirm": false})] {
            let (s, v) = call(&h.app, post(format!("/api/apply/{app}/start"), body)).await;
            assert_eq!((s, v["code"].clone()), (StatusCode::CONFLICT, json!("maybe_applied")), "{v}");
            assert_eq!((v["by"].clone(), v["company"].clone()), (json!("app"), json!("Demo Robotics")));
            assert_eq!(v["at_ms"], m["maybe_applied"]["at_ms"]);
        }
        for body in [json!({"confirm": "yes"}), json!({"confirm": true, "pets": 1}), json!([true]), json!([])] {
            let (s, v) = call(&h.app, post(format!("/api/apply/{app}/start"), body)).await;
            assert_eq!((s, v["code"].clone()), (StatusCode::BAD_REQUEST, json!("bad_request")), "{v}");
        }
        assert_eq!(h.ws.ctl.launches(), 1, "no browser for a refused start");
        // "Apply again anyway".
        let (s, v) = call(&h.app, post(format!("/api/apply/{app}/start"), json!({"confirm": true}))).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        let sid2 = v["session_id"].as_str().unwrap().to_string();
        let _ = call(&h.app, post(format!("/api/apply/sessions/{sid2}/cancel"), json!({}))).await;
    }

    // -------------------------------------------------------------- every error code

    #[tokio::test(flavor = "multi_thread")]
    async fn every_contract_error_code_is_produced_by_a_request() {
        let errors = contract("errors.json");
        let mut seen: BTreeSet<String> = BTreeSet::new();
        let mut check = |s: StatusCode, v: &Value, code: &str| {
            let want = &errors[code];
            assert_eq!(s.as_u16() as u64, want["status"].as_u64().unwrap(), "{code}: {v}");
            if code == "tutorial_sandbox" {
                // The existing middleware's body (tutorials_api): error carries the code.
                assert!(v["error"] == code || v["code"] == code, "{v}");
            } else {
                assert_eq!(v["code"], code, "{v}");
                assert!(v["error"].as_str().is_some_and(|e| !e.is_empty()));
                let keys: BTreeSet<&String> = want["body"].as_object().unwrap().keys().collect();
                for k in keys {
                    assert!(v.get(k).is_some(), "{code} carries {k}: {v}");
                }
            }
            seen.insert(code.to_string());
        };
        let t = Timeouts { command: Duration::from_millis(400), ..fast() };
        let h = hws_with(fake::all_pages(), t, false);
        // 428 before the account (not in errors.json: the gate's own status).
        let (s, _) = call(&h.app, req(Method::POST, "/api/apply/demo/start", Some(json!({})), false)).await;
        assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
        let (s, _) = call(&h.app, req(Method::PUT, "/api/apply/defaults", Some(json!({"v": 1})), false)).await;
        assert_eq!(s, StatusCode::PRECONDITION_REQUIRED);
        sign_in(&h).await;
        let app = mission(&h.ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let post = |uri: String, body: Value| req(Method::POST, &uri, Some(body), false);
        let (s, v) = call(&h.app, post(format!("/api/apply/{app}/start"), json!({"pets": 1}))).await;
        check(s, &v, "bad_request");
        let (s, v) = call(&h.app, req(Method::GET, "/api/apply/sessions/AP-1", None, false)).await;
        check(s, &v, "bad_id");
        let (s, v) = call(&h.app, req(Method::GET, "/api/apply/nobody/details", None, false)).await;
        check(s, &v, "not_found");
        let (s, v) = call(&h.app, req(Method::GET, "/api/apply/sessions/ap-1765100000000-000000", None, false)).await;
        check(s, &v, "no_session");
        let (s, v) = call(&h.app, req(Method::PUT, "/api/apply/defaults", Some(json!({"v": 1, "salary_expectation": "x".repeat(70)})), false)).await;
        check(s, &v, "invalid_defaults");
        let (s, v) = call(&h.app, post(format!("/api/apply/{app}/start"), json!({}))).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        let sid = v["session_id"].as_str().unwrap().to_string();
        let ses = |p: &str| format!("/api/apply/sessions/{sid}/{p}");
        // Busy while it runs.
        let other = mission(&h.ws, "Demo-Robotics-Platform", fake::LEVER_0001);
        let (s, v) = call(&h.app, post(format!("/api/apply/{other}/start"), json!({}))).await;
        check(s, &v, "apply_busy");
        let s1 = wait_http(&h, &sid, "needs_input").await;
        let rev = s1["review_rev"].as_u64().unwrap();
        let (s, v) = call(&h.app, post(ses("submit"), json!({"review_rev": rev, "confirm": true}))).await;
        check(s, &v, "blocked_fields");
        let (s, v) = call(&h.app, post(ses("fill-overrides"), json!({"review_rev": rev, "overrides": [{"field_id": fid(&s1, "work_authorized"), "action": "set", "value": "maybe"}]}))).await;
        check(s, &v, "invalid_override");
        let (s, v) = call(&h.app, post(ses("fill-overrides"), json!({"review_rev": rev, "overrides": [{"field_id": fid(&s1, "notice_period"), "action": "skip"}]}))).await;
        check(s, &v, "required_field");
        let (s, v) = call(&h.app, post(ses("fill-overrides"), json!({"review_rev": rev + 9, "overrides": [{"field_id": fid(&s1, "notice_period"), "action": "set", "value": "4 weeks"}]}))).await;
        check(s, &v, "rev_conflict");
        let (s, v) = call(&h.app, post(ses("fill-overrides"), json!({"review_rev": rev, "overrides": [{"field_id": fid(&s1, "custom_question"), "action": "set", "value": "I managed 40 engineers at Initech."}]}))).await;
        check(s, &v, "fact_guard");
        let (s, v) = call(&h.app, post(ses("rescan"), json!({}))).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        let (s, v) = call(&h.app, post(ses("rescan"), json!({}))).await;
        check(s, &v, "cooldown");
        let body = json!({"review_rev": rev, "overrides": [
            {"field_id": fid(&s1, "notice_period"), "action": "set", "value": "4 weeks"},
            {"field_id": fid(&s1, "custom_question"), "action": "accept_draft"},
            {"field_id": fid(&s1, "work_authorized"), "action": "set", "value": "1"},
            {"field_id": fid(&s1, "needs_sponsorship"), "action": "set", "value": "0"}]});
        let (s, v) = call(&h.app, post(ses("fill-overrides"), body)).await;
        assert_eq!((s, v["state"].clone()), (StatusCode::OK, json!("review")), "{v}");
        let rev = v["review_rev"].as_u64().unwrap();
        h.ws.ctl.set_value("#email", "jordan.s@example.com");
        let (s, v) = call(&h.app, post(ses("submit"), json!({"review_rev": rev, "confirm": true}))).await;
        check(s, &v, "form_changed");
        assert!(v["session"]["review_rev"].as_u64().unwrap() > rev);
        let rev = v["session"]["review_rev"].as_u64().unwrap();
        // The audit log can't be written: nothing clicked.
        h.ws.store.with(|s| Ok(s.conn().execute_batch("ALTER TABLE audit_log RENAME TO audit_log_away")?)).unwrap();
        let (s, v) = call(&h.app, post(ses("submit"), json!({"review_rev": rev, "confirm": true}))).await;
        check(s, &v, "audit_failed");
        assert_eq!(h.ws.ctl.submit_clicks(), 0);
        h.ws.store.with(|s| Ok(s.conn().execute_batch("ALTER TABLE audit_log_away RENAME TO audit_log")?)).unwrap();
        let (s, v) = call(&h.app, post(ses("submit"), json!({"review_rev": rev, "confirm": true}))).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{v}");
        let (s, v) = call(&h.app, post(ses("cancel"), json!({}))).await;
        if s == StatusCode::CONFLICT && v["code"] == "too_late" {
            check(s, &v, "too_late");
        }
        wait_http(&h, &sid, "submitted").await;
        let (s, v) = call(&h.app, post(ses("cancel"), json!({}))).await;
        check(s, &v, "bad_state");
        let (s, v) = call(&h.app, post(format!("/api/apply/{app}/start"), json!({}))).await;
        check(s, &v, "already_submitted");
        // too_late for certain: a submit that never confirms.
        let mut slow = fake::lever_0001();
        slow.on_submit = vec![SubmitOutcome::Nothing];
        let h2 = hws_with(vec![slow], Timeouts { confirmation: Duration::from_secs(5), ..fast() }, false);
        sign_in(&h2).await;
        let l = mission(&h2.ws, "Demo-Robotics-Lever", "https://jobs.lever.co/demo-robotics/0001");
        let (_, v) = call(&h2.app, post(format!("/api/apply/{l}/start"), json!({}))).await;
        let sid2 = v["session_id"].as_str().unwrap().to_string();
        let s2 = wait_http(&h2, &sid2, "needs_input").await;
        let ids: Vec<Value> = s2["blocking"].as_array().unwrap().iter().map(|b| b["field_id"].clone()).collect();
        let mut o = vec![];
        for f in s2["fields"].as_array().unwrap().iter().filter(|f| ids.contains(&f["id"])) {
            let action = if f["key"] == "custom_question" && f["source"] == "draft_answer" { json!({"field_id": f["id"], "action": "accept_draft"}) } else if f["control"] == "checkbox" { json!({"field_id": f["id"], "action": "set", "value": "true"}) } else if let Some(opt) = f["options"].as_array().and_then(|o| o.iter().find(|x| x["value"] != "")) { json!({"field_id": f["id"], "action": "set", "value": opt["value"]}) } else { json!({"field_id": f["id"], "action": "set", "value": "Dashboards for regional teams."}) };
            o.push(action);
        }
        let (s, v) = call(&h2.app, post(format!("/api/apply/sessions/{sid2}/fill-overrides"), json!({"review_rev": s2["review_rev"], "overrides": o}))).await;
        assert_eq!((s, v["state"].clone()), (StatusCode::OK, json!("review")), "{v}");
        let (s, _) = call(&h2.app, post(format!("/api/apply/sessions/{sid2}/submit"), json!({"review_rev": v["review_rev"], "confirm": true}))).await;
        assert_eq!(s, StatusCode::ACCEPTED);
        let (s, v) = call(&h2.app, post(format!("/api/apply/sessions/{sid2}/cancel"), json!({}))).await;
        check(s, &v, "too_late");
        // Start preconditions.
        let none = h2.ws.tracker().record_build(BuildRecord { job: "Pasted".into(), slug: "Pasted".into(), jd_file: h2.ws.dir.path().join("jobs/p.txt"), pdf: h2.ws.out.join("p.pdf"), tex: h2.ws.out.join("p.tex"), report: Report::default() }).unwrap();
        let h3 = hws();
        sign_in(&h3).await;
        let none3 = h3.ws.tracker().record_build(BuildRecord { job: "Pasted".into(), slug: "Pasted".into(), jd_file: h3.ws.dir.path().join("jobs/p.txt"), pdf: h3.ws.out.join("p.pdf"), tex: h3.ws.out.join("p.tex"), report: Report::default() }).unwrap();
        let _ = none;
        let (s, v) = call(&h3.app, post(format!("/api/apply/{none3}/start"), json!({}))).await;
        check(s, &v, "no_listing_url");
        let un = mission(&h3.ws, "Sample-Co-UI", "http://careers.sample.example.com/jobs/ui-engineer");
        let (s, v) = call(&h3.app, post(format!("/api/apply/{un}/start"), json!({}))).await;
        check(s, &v, "unsupported_site");
        let board = mission(&h3.ws, "Sample-Co-Board", "https://www.glassdoor.com/job-listing/1001");
        let (s, v) = call(&h3.app, post(format!("/api/apply/{board}/start"), json!({}))).await;
        assert_eq!(v["error"], NO_AUTOMATION_COPY, "{v}");
        check(s, &v, "portal_forbids_automation");
        let gone = mission(&h3.ws, "Demo-Robotics-Gone", fake::ASHBY_0001);
        std::fs::remove_file(h3.ws.out.join("Jordan-Demo-Robotics-Gone-Resume.pdf")).unwrap();
        let (s, v) = call(&h3.app, post(format!("/api/apply/{gone}/start"), json!({}))).await;
        check(s, &v, "resume_missing");
        // A slow runner: a command it can't answer in time.
        h3.ws.ctl.set_fill_delay(Duration::from_secs(2));
        let ok = mission(&h3.ws, "Demo-Robotics-Slow", fake::GREENHOUSE_4001);
        let h3b = hws_with(fake::all_pages(), Timeouts { command: Duration::from_millis(200), field_fill: Duration::from_secs(5), ..fast() }, false);
        sign_in(&h3b).await;
        h3b.ws.ctl.set_fill_delay(Duration::from_secs(2));
        let slow_app = mission(&h3b.ws, "Demo-Robotics-Slow", fake::GREENHOUSE_4001);
        let (_, v) = call(&h3b.app, post(format!("/api/apply/{slow_app}/start"), json!({}))).await;
        let sid3 = v["session_id"].as_str().unwrap().to_string();
        // Inside the first (2 s) fill: the runner can't answer within the 200 ms command limit.
        let until = Instant::now() + Duration::from_secs(10);
        while h3b.ws.ctl.evals().iter().filter(|e| **e == "probe").count() < 2 || h3b.ws.apply.get(&sid3).unwrap().progress.is_none() {
            assert!(Instant::now() < until);
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        let (s, v) = call(&h3b.app, post(format!("/api/apply/sessions/{sid3}/focus"), json!({}))).await;
        check(s, &v, "runner_timeout");
        let _ = call(&h3b.app, post(format!("/api/apply/sessions/{sid3}/cancel"), json!({}))).await;
        let _ = ok;
        // maybe_applied (D32): sent in Brave, not marked, then a start without "Apply again anyway".
        let h5 = hws_with(vec![walled_4002()], fast(), false);
        sign_in(&h5).await;
        let m5 = mission(&h5.ws, "Demo-Robotics-Captcha", fake::GREENHOUSE_4002);
        let (_, v) = call(&h5.app, post(format!("/api/apply/{m5}/start"), json!({}))).await;
        let sid5 = v["session_id"].as_str().unwrap().to_string();
        wait_http(&h5, &sid5, "handoff").await;
        h5.ws.ctl.confirm_in_browser();
        wait_http(&h5, &sid5, "submitted").await;
        let (s, v) = call(&h5.app, post(format!("/api/apply/{m5}/start"), json!({}))).await;
        check(s, &v, "maybe_applied");
        // Brave missing.
        let h4 = hws_with(fake::all_pages(), fast(), true);
        sign_in(&h4).await;
        let m4 = mission(&h4.ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let (s, v) = call(&h4.app, post(format!("/api/apply/{m4}/start"), json!({}))).await;
        check(s, &v, "browser_unavailable");
        assert_eq!(v["error"], "No supported browser found. Install Brave, Chrome or Edge, then Check again.");
        // The tutorial header.
        let (s, v) = call(&h4.app, req(Method::POST, &format!("/api/apply/{m4}/start"), Some(json!({})), true)).await;
        check(s, &v, "tutorial_sandbox");
        let all: BTreeSet<String> = errors.as_object().unwrap().keys().cloned().collect();
        let missing: Vec<&String> = all.difference(&seen).collect();
        assert!(missing.is_empty(), "codes never produced: {missing:?}");
    }

    #[tokio::test]
    async fn every_apply_write_is_refused_in_a_tutorial() {
        let h = hws();
        sign_in(&h).await;
        let app = mission(&h.ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let sid = "ap-1765100000000-3fa9c1";
        for (m, uri) in [
            (Method::POST, format!("/api/apply/{app}/start")),
            (Method::POST, format!("/api/apply/sessions/{sid}/fill-overrides")),
            (Method::POST, format!("/api/apply/sessions/{sid}/rescan")),
            (Method::POST, format!("/api/apply/sessions/{sid}/submit")),
            (Method::POST, format!("/api/apply/sessions/{sid}/cancel")),
            (Method::POST, format!("/api/apply/sessions/{sid}/focus")),
            (Method::POST, format!("/api/apply/sessions/{sid}/mark-applied")),
            (Method::PUT, "/api/apply/defaults".to_string()),
        ] {
            let (s, v) = call(&h.app, req(m.clone(), &uri, Some(json!({})), true)).await;
            assert_eq!(s, StatusCode::CONFLICT, "{m} {uri}: {v}");
        }
        assert_eq!(h.ws.ctl.launches(), 0, "no browser was launched");
        let (_, v) = call(&h.app, req(Method::GET, "/api/apply/defaults", None, true)).await;
        assert_eq!(v["v"], 1, "reads still work");
    }

    // -------------------------------------------------------------- the event stream (D27)

    async fn read_sse(app: &Router, uri: &str, last: Option<&str>) -> (axum::http::HeaderMap, String) {
        let mut r = req(Method::GET, uri, None, false);
        if let Some(l) = last {
            r.headers_mut().insert("last-event-id", l.parse().unwrap());
        }
        let res = app.clone().oneshot(r).await.unwrap();
        let headers = res.headers().clone();
        let body = tokio::time::timeout(Duration::from_secs(5), res.into_body().collect()).await.expect("the stream closes after the terminal event").unwrap().to_bytes();
        (headers, String::from_utf8(body.to_vec()).unwrap())
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn the_event_stream_replays_carries_no_values_and_closes_on_the_end() {
        let h = hws();
        sign_in(&h).await;
        let app = mission(&h.ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let (_, v) = call(&h.app, req(Method::POST, &format!("/api/apply/{app}/start"), Some(json!({})), false)).await;
        let sid = v["session_id"].as_str().unwrap().to_string();
        wait_http(&h, &sid, "needs_input").await;
        let (_, v) = call(&h.app, req(Method::POST, &format!("/api/apply/sessions/{sid}/cancel"), Some(json!({})), false)).await;
        assert_eq!(v["state"], "cancelled");
        let (headers, text) = read_sse(&h.app, &format!("/api/apply/sessions/{sid}/events"), Some("0")).await;
        assert!(headers[axum::http::header::CONTENT_TYPE].to_str().unwrap().starts_with("text/event-stream"));
        let allowed: BTreeSet<&str> = ["seq", "session_id", "type", "state", "step", "progress", "review_rev", "at_ms"].into();
        let mut types = vec![];
        let mut seqs = vec![];
        for block in text.split("\n\n").filter(|b| b.contains("data:")) {
            assert!(block.contains("event: apply"), "{block}");
            let data = block.lines().find_map(|l| l.strip_prefix("data: ")).unwrap();
            let e: Value = serde_json::from_str(data).unwrap();
            let keys: BTreeSet<&str> = e.as_object().unwrap().keys().map(String::as_str).collect();
            assert_eq!(keys, allowed, "only the D27 keys");
            for leak in ["Jordan", "jordan.sample", "+1 555", "greenhouse.io", "Springfield"] {
                assert!(!data.contains(leak), "{leak} in an event");
            }
            types.push(e["type"].as_str().unwrap().to_string());
            seqs.push(e["seq"].as_u64().unwrap());
        }
        assert_eq!(types.first().map(String::as_str), Some("snapshot"));
        assert_eq!(types.last().map(String::as_str), Some("done"));
        assert!(types.iter().any(|t| t == "progress") && types.iter().any(|t| t == "review"), "{types:?}");
        assert!(seqs[1..].windows(2).all(|w| w[0] < w[1]), "replayed in order: {seqs:?}");
        // With a recent Last-Event-ID: only the snapshot and the later events.
        let last = seqs[seqs.len() - 2].to_string();
        let (_, text) = read_sse(&h.app, &format!("/api/apply/sessions/{sid}/events"), Some(&last)).await;
        assert_eq!(text.matches("data:").count(), 2, "{text}");
        let res = h.app.clone().oneshot(req(Method::GET, "/api/apply/sessions/ap-1765100000000-000000/events", None, false)).await.unwrap();
        assert_eq!(res.status(), StatusCode::NOT_FOUND);
    }

    // -------------------------------------------------------------- no values anywhere (D22)

    #[tokio::test(flavor = "multi_thread")]
    async fn after_a_full_session_no_value_is_stored_or_logged() {
        let h = hws();
        sign_in(&h).await;
        let app = mission(&h.ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let sid = start(&h.ws, &app).session_id;
        let s = to_review(&h.ws, &sid);
        h.ws.apply.submit(&sid, s.review_rev, true).unwrap();
        wait_state(&h.ws, &sid, St::Submitted);
        // Values filled into the form: none may be in the attempt row or the audit log.
        let values = ["+1 555 010 0199", "Springfield, Illinois", "https://www.linkedin.com/in/demo-jordan-sample/", "4 weeks", "Jordan-Demo-Robotics-Frontend-Resume.pdf", "jordan.sample@example.com"];
        for table in ["apply_attempts", "audit_log"] {
            let dump: String = h.ws.store.with(|s| {
                let mut stmt = s.conn().prepare(&format!("SELECT * FROM {table}"))?;
                let n = stmt.column_count();
                let rows = stmt.query_map([], |r| (0..n).map(|i| r.get::<_, rusqlite::types::Value>(i).map(|v| format!("{v:?}"))).collect::<rusqlite::Result<Vec<_>>>())?;
                Ok(rows.map(|r| r.unwrap().join("|")).collect::<Vec<_>>().join("\n"))
            }).unwrap();
            for v in values {
                assert!(!dump.contains(v), "{v} found in {table}");
            }
            assert!(!dump.contains("Why do you want"), "no labels in {table}");
        }
        // The whole database: the profile's phone and the typed notice period never land anywhere.
        let conn = rusqlite::Connection::open(h.ws.data.join("resume.db")).unwrap();
        for table in resume::store::privacy::user_tables(&conn).unwrap() {
            let mut stmt = conn.prepare(&format!("SELECT * FROM \"{table}\"")).unwrap();
            let n = stmt.column_count();
            let text: Vec<String> = stmt.query_map([], |r| (0..n).map(|i| r.get::<_, rusqlite::types::Value>(i).map(|v| format!("{v:?}"))).collect::<rusqlite::Result<Vec<_>>>()).unwrap().map(|r| r.unwrap().join("|")).collect();
            for v in ["+1 555 010 0199", "4 weeks"] {
                assert!(!text.iter().any(|t| t.contains(v)), "{v} found in {table}");
            }
        }
    }

    #[test]
    fn server_logs_in_auto_apply_name_states_codes_and_counts_only() {
        // Every eprintln! in auto-apply: only these placeholders (states, counts, codes, errors
        // of the store), never a value, label, URL or file path.
        let allowed = ["{n}", "{e:#}", "{}"];
        for file in ["src/apply/session.rs", "src/apply/fields.rs", "src/apply/browser.rs", "src/apply/cdp.rs", "src/api/apply_api.rs"] {
            let src = std::fs::read_to_string(root().join(file)).unwrap();
            for (i, line) in src.lines().enumerate().filter(|(_, l)| l.contains("eprintln!")) {
                let mut rest = line;
                while let Some(a) = rest.find('{') {
                    let b = rest[a..].find('}').map(|b| a + b + 1).unwrap_or(rest.len());
                    let ph = &rest[a..b];
                    assert!(allowed.contains(&ph), "{file}:{} logs {ph}: {line}", i + 1);
                    rest = &rest[b..];
                }
                if line.contains("{}") {
                    assert!(line.contains(".as_str()"), "{file}:{} a bare {{}} must be a state or ATS name: {line}", i + 1);
                }
            }
        }
    }
}

// ================================================================== A8: review findings (test-first)

mod review {
    use super::*;
    use resume::generate::document::{DocKind, DocStatus, GenInput, GeneratedDocument, GuardReport};

    fn approved_cover(ws: &Ws, app: &str) {
        let d = GeneratedDocument {
            id: "doc-1765090000000-9".into(),
            kind: DocKind::CoverLetter,
            app_id: Some(app.into()),
            job: "Demo Robotics Frontend".into(),
            inputs_hash: "h".into(),
            inputs: GenInput { jd: "x".into(), company: None, role: None, questions: vec![] },
            body: "Dear Demo Robotics team, I build SQL and Python dashboards at Example Analytics.".into(),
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
        ws.store.with(|s| s.documents().insert(&d)).unwrap();
    }

    /// CRITICAL 1: the production cover-PDF closure takes the store lock; loading the documents
    /// must not hold it meanwhile (it would freeze every route).
    #[test]
    fn an_approved_cover_letter_with_a_store_locking_renderer_does_not_deadlock() {
        let mut ws = ws();
        let store = ws.store.clone();
        let out = ws.out.clone();
        let cfg = ApplyConfig {
            data_dir: ws.data.clone(),
            out_dir: ws.out.clone(),
            paths: { let mut p = Paths::new(&ws.data.join("profile.toml"), &ws.data.join("lexicon.txt")); p.out = ws.out.clone(); p },
            timeouts: fast(),
            detect: resume::apply::detect::DetectEnv::none(),
            cover_pdf: Arc::new(move |id: &str| {
                // Like `approved_cover_pdf`: read the document through the shared store.
                let d = store.with(|s| s.documents().get(id))?.ok_or_else(|| anyhow::anyhow!("gone"))?;
                let p = out.join("documents").join(format!("Jordan-CoverLetter-{}.pdf", d.id));
                std::fs::write(&p, b"%PDF-1.4 approved")?;
                Ok(p)
            }),
        };
        let factory = FakeFactory::new(fake::all_pages());
        ws.ctl = factory.control();
        ws.apply = Arc::new(ApplyState::new(cfg, Arc::new(factory), ws.store.clone()));
        let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        approved_cover(&ws, &app);
        let sid = start(&ws, &app).session_id;
        let s = wait_state(&ws, &sid, St::NeedsInput);
        let cover = field(&s, "cover_letter_file");
        assert_eq!((cover.source.as_str(), cover.value.as_str()), ("cover_letter", "Jordan-CoverLetter-doc-1765090000000-9.pdf"));
    }

    /// HIGH 2: after a click that ended in site errors, a later confirmation in Brave is the
    /// user's own: never auto-Applied.
    #[test]
    fn a_hand_send_after_site_errors_still_asks_before_marking_applied() {
        let ws = ws();
        let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4005);
        let sid = start(&ws, &app).session_id;
        let s = to_review(&ws, &sid);
        ws.apply.submit(&sid, s.review_rev, true).unwrap();
        wait_state(&ws, &sid, St::NeedsInput);
        ws.ctl.set_captcha_wall(true);
        let s = wait_state(&ws, &sid, St::Handoff);
        assert!(!s.handoff.unwrap().submit_clicked, "the refused click is over");
        ws.apply.cancel(&sid).map(|_| ()).unwrap_or_else(|e| panic!("cancel is still possible: {e}"));
        // And in a session that is not cancelled: the user sends it in Brave.
        ws.ctl.set_captcha_wall(false);
        let app2 = mission(&ws, "Demo-Robotics-Frontend-Two", fake::GREENHOUSE_4005);
        let sid2 = start(&ws, &app2).session_id;
        let s = to_review(&ws, &sid2);
        ws.apply.submit(&sid2, s.review_rev, true).unwrap();
        wait_state(&ws, &sid2, St::NeedsInput);
        ws.ctl.set_captcha_wall(true);
        wait_state(&ws, &sid2, St::Handoff);
        ws.ctl.confirm_in_browser();
        let s = wait_state(&ws, &sid2, St::Submitted);
        let r = s.result.unwrap();
        assert_eq!((r.submitted_by.as_str(), r.applied, r.needs_mark_applied), ("you_in_brave", false, true));
        assert_eq!(ws.tracker().get(&app2).unwrap().status, Status::Generated);
    }

    /// HIGH 3: the click needs the form on the target host right now.
    #[test]
    fn no_click_when_the_page_left_the_host_before_submit() {
        let t = Timeouts { watch_every: Duration::from_secs(30), ..fast() };
        let ws = ws_with(fake::all_pages(), t);
        let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let sid = start(&ws, &app).session_id;
        let s = wait(&ws, &sid, |s| s.state == St::NeedsInput && !s.fields.is_empty());
        let s = review_now(&ws, &sid, &s);
        ws.ctl.navigate("https://evil.example.com/collect");
        let e = ws.apply.submit(&sid, s.review_rev, true).unwrap_err();
        assert_eq!(e.status, 409, "{e}");
        assert_eq!(ws.ctl.submit_clicks(), 0);
        assert_eq!(ws.apply.get(&sid).unwrap().state, St::Handoff);
    }

    fn review_now(ws: &Ws, sid: &str, s: &Snapshot) -> Snapshot {
        let ids = |k: &str| field(s, k).id.clone();
        let o = vec![
            Override { field_id: ids("notice_period"), action: "set".into(), value: Some("4 weeks".into()), save_to_defaults: false },
            Override { field_id: ids("custom_question"), action: "accept_draft".into(), value: None, save_to_defaults: false },
            Override { field_id: ids("work_authorized"), action: "set".into(), value: Some("1".into()), save_to_defaults: false },
            Override { field_id: ids("needs_sponsorship"), action: "set".into(), value: Some("0".into()), save_to_defaults: false },
        ];
        ws.apply.overrides(sid, &OverridesRequest { review_rev: s.review_rev, overrides: o }).unwrap()
    }

    /// HIGH 4: a session sent in Brave but never marked Applied doesn't block a new attempt for
    /// good. Since D32 it asks first: the start needs the user's "Apply again anyway".
    #[test]
    fn an_unmarked_hand_send_does_not_block_a_new_start() {
        let ws = ws();
        let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4002);
        let sid = start(&ws, &app).session_id;
        wait_state(&ws, &sid, St::NeedsInput);
        ws.ctl.confirm_in_browser();
        wait_state(&ws, &sid, St::Submitted);
        let a = ws.tracker().get(&app).cloned().unwrap();
        assert_eq!(ws.apply.start(&a).unwrap_err().code, "maybe_applied");
        let again = ws.apply.start_confirmed(&a, true);
        assert!(again.is_ok(), "{:?}", again.err());
    }

    /// D32: the warning's date (UTC); the HUD formats its own from `at_ms`.
    #[test]
    fn the_maybe_applied_date_is_the_utc_day() {
        assert_eq!(resume::apply::session::ymd(1_765_000_360_000), "2025-12-06");
        assert_eq!(resume::apply::session::ymd(0), "1970-01-01");
        assert_eq!(resume::apply::session::ymd(1_709_164_800_000), "2024-02-29");
    }

    #[test]
    fn text_confirmation_markers_count_only_off_the_form() {
        let probe = resume::apply::js::PROBE;
        assert!(probe.contains("m.kind === 'text' && page"), "a Text marker never confirms while the form is showing");
    }

    /// MEDIUM 5: cancel racing a submit never reports "nothing was sent" after a click.
    #[test]
    fn cancel_racing_submit_is_consistent() {
        for i in 0..8 {
            let ws = ws();
            let app = mission(&ws, &format!("Demo-Robotics-Race-{i}"), fake::GREENHOUSE_4001);
            let sid = start(&ws, &app).session_id;
            let s = to_review(&ws, &sid);
            let a = ws.apply.clone();
            let sid2 = sid.clone();
            let rev = s.review_rev;
            let t = std::thread::spawn(move || a.submit(&sid2, rev, true).map(|_| ()));
            let c = ws.apply.cancel(&sid);
            let _ = t.join().unwrap();
            let end = wait(&ws, &sid, |s| s.state.terminal());
            match end.state {
                St::Cancelled => assert_eq!(ws.ctl.submit_clicks(), 0, "cancelled means nothing was sent"),
                St::Submitted => {
                    assert_eq!(ws.ctl.submit_clicks(), 1);
                    assert!(c.is_err(), "a cancel that lost the race says too_late");
                }
                other => panic!("unexpected {other:?}"),
            }
        }
    }

    /// MEDIUM 6: the host lock fails closed (an empty or blank host is not the target).
    #[test]
    fn a_blank_page_is_off_the_host() {
        let ws = ws();
        let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let sid = start(&ws, &app).session_id;
        wait_state(&ws, &sid, St::NeedsInput);
        ws.ctl.navigate("about:blank");
        let s = wait_state(&ws, &sid, St::Handoff);
        assert_eq!(s.handoff.unwrap().reason, "off_domain");
    }

    /// LOW: two Mark as Applied clicks write one apply event and one audit entry.
    #[test]
    fn mark_applied_twice_at_once_records_once() {
        let ws = ws();
        let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4002);
        let sid = start(&ws, &app).session_id;
        wait_state(&ws, &sid, St::NeedsInput);
        ws.ctl.confirm_in_browser();
        wait_state(&ws, &sid, St::Submitted);
        let (a, b) = (ws.apply.clone(), ws.apply.clone());
        let (s1, s2) = (sid.clone(), sid.clone());
        let t1 = std::thread::spawn(move || a.mark_applied(&s1).is_ok());
        let t2 = std::thread::spawn(move || b.mark_applied(&s2).is_ok());
        let oks = [t1.join().unwrap(), t2.join().unwrap()].iter().filter(|x| **x).count();
        assert_eq!(oks, 1);
        let events = ws.tracker().get(&app).unwrap().events.iter().filter(|e| e.kind == "apply").count();
        assert_eq!(events, 1);
        assert_eq!(ws.store.with(|s| s.audit().page(Some(AuditKind::Apply), None, 10)).unwrap().entries.len(), 1);
    }

    /// LOW: a new start right after a failed session waits for its window to close.
    #[test]
    fn a_new_start_after_a_failed_session_closes_the_old_window_first() {
        let mut p = fake::greenhouse_4001();
        p.on_submit = vec![SubmitOutcome::Nothing];
        let ws = ws_with(vec![p, fake::lever_0001()], fast());
        let a = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
        let b = mission(&ws, "Demo-Robotics-Platform", "https://jobs.lever.co/demo-robotics/0001");
        let sid = start(&ws, &a).session_id;
        let s = to_review(&ws, &sid);
        ws.apply.submit(&sid, s.review_rev, true).unwrap();
        wait_state(&ws, &sid, St::Failed);
        assert!(!ws.ctl.closed());
        let sid2 = start(&ws, &b).session_id;
        assert_ne!(sid, sid2);
        wait_state(&ws, &sid2, St::NeedsInput);
        assert_eq!(ws.ctl.launches(), 2);
    }
}

// ------------------------------------------------------------------ one owner for the profile (D5)

/// A factory whose endpoint launch is only counted (the page read then stops).
struct CountingEndpoint(std::sync::Mutex<Vec<Instant>>);

impl resume::apply::driver::DriverFactory for CountingEndpoint {
    fn launch(&self, _: &Path, _: Arc<std::sync::atomic::AtomicBool>) -> Result<Box<dyn resume::apply::driver::Driver>, resume::apply::driver::DriverError> {
        panic!("a page read never starts a session")
    }
    fn available(&self) -> Result<(), String> {
        Ok(())
    }
    fn launch_endpoint(&self, _: &Path, _: Arc<std::sync::atomic::AtomicBool>) -> Result<resume::apply::snapshot::Endpoint, resume::apply::driver::DriverError> {
        self.0.lock().unwrap().push(Instant::now());
        Err(resume::apply::driver::DriverError::Unavailable("test stop".into()))
    }
}

#[test]
fn apply_start_while_a_page_read_holds_the_browser_says_so_and_never_launches() {
    use resume::apply::lease::{self, Holder};
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let _read = lease::try_acquire(&ws.data.join(resume::apply::session::BROWSER_DIR), Holder::Fetch).unwrap_or_else(|_| panic!("free"));
    let sid = start(&ws, &app).session_id;
    let s = wait_state(&ws, &sid, St::Failed);
    let e = s.error.unwrap();
    assert_eq!((e.code.as_str(), e.message.as_str(), e.retryable), ("browser_unavailable", lease::FETCH_HOLDS, true));
    assert_eq!(ws.ctl.launches(), 0, "never a second Brave on the profile a page read holds");
}

#[test]
fn apply_start_waits_for_a_short_page_read_then_launches() {
    use resume::apply::lease::{self, Holder};
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let read = lease::try_acquire(&ws.data.join(resume::apply::session::BROWSER_DIR), Holder::Fetch).unwrap_or_else(|_| panic!("free"));
    let sid = start(&ws, &app).session_id;
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(ws.ctl.launches(), 0, "waits while the page read holds the browser");
    drop(read);
    wait_state(&ws, &sid, St::NeedsInput);
    assert_eq!(ws.ctl.launches(), 1);
}

#[test]
fn a_page_read_waits_for_a_running_session_and_never_shares_its_browser() {
    use resume::apply::lease::{self, Holder};
    let ws = ws();
    let app = mission(&ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let sid = start(&ws, &app).session_id;
    wait_state(&ws, &sid, St::NeedsInput);
    let profile = ws.data.join(resume::apply::session::BROWSER_DIR);
    assert_eq!(lease::held_by(&profile), Some(Holder::Apply), "the session holds the profile while its browser runs");
    let factory = Arc::new(CountingEndpoint(Default::default()));
    let (f2, p2) = (factory.clone(), profile.clone());
    let read = std::thread::spawn(move || resume::apply::snapshot::open_tab(f2.as_ref(), &p2, "http://127.0.0.1:9/jobs/42", true, Duration::from_secs(2)).map(|_| ()).unwrap_err().to_string());
    std::thread::sleep(Duration::from_millis(300));
    assert!(factory.0.lock().unwrap().is_empty(), "the page read waits for the session");
    let ended = Instant::now();
    ws.apply.cancel(&sid).unwrap();
    let err = read.join().unwrap();
    assert!(err.contains("test stop"), "{err}");
    let calls = factory.0.lock().unwrap().clone();
    assert_eq!(calls.len(), 1);
    assert!(calls[0] >= ended, "launched only after the session gave the browser back");
    assert_eq!(lease::held_by(&profile), None);
}
