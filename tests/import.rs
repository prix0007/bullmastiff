//! First-start import of the JSON data directory into `resume.db`: every type round-trips, the
//! counts are verified and reported, the JSON files are never touched, a second start doesn't
//! re-import, and corrupt or inconsistent sources refuse to start without leaving a database.
//!
//! Fixtures under tests/fixtures/import/ are synthetic data written by the pre-store JSON writers.
//! Every test copies them into its own temporary directory (never data/).

use resume::account_api::Account;
use resume::jobsearch::Listing;
use resume::outreach_api::MailSettings;
use resume::overrides::Overrides;
use resume::store::import::{open_data_dir, ImportReport, DB_FILE, REPORT_FILE};
use resume::store::SharedStore;
use resume::tracker::Application;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

// ------------------------------------------------------------------ helpers

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/import")
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let dst = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &dst);
        } else {
            std::fs::copy(e.path(), dst).unwrap();
        }
    }
}

/// A temporary data directory holding a copy of the fixtures.
fn data_dir() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("data");
    copy_dir(&fixtures(), &dir);
    (tmp, dir)
}

/// Every file under `dir` (relative path -> bytes).
fn snapshot(dir: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<String, Vec<u8>>) {
        for e in std::fs::read_dir(dir).unwrap() {
            let p = e.unwrap().path();
            if p.is_dir() {
                walk(root, &p, out);
            } else {
                out.insert(p.strip_prefix(root).unwrap().to_string_lossy().into_owned(), std::fs::read(&p).unwrap());
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(dir, dir, &mut out);
    out
}

fn read(dir: &Path, name: &str) -> Value {
    serde_json::from_str(&std::fs::read_to_string(dir.join(name)).unwrap()).unwrap()
}

fn val<T: Serialize>(v: &T) -> Value {
    serde_json::to_value(v).unwrap()
}

fn by_id(items: &Value) -> BTreeMap<String, Value> {
    items.as_array().unwrap().iter().map(|x| (x["id"].as_str().unwrap().to_string(), x.clone())).collect()
}

fn count(r: &ImportReport, kind: &str) -> (usize, usize, usize) {
    let t = r.types.get(kind).unwrap_or_else(|| panic!("no {kind} in the report: {:?}", r.types.keys().collect::<Vec<_>>()));
    (t.found, t.imported, t.skipped.len())
}

fn no_database(dir: &Path) {
    let left: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with(DB_FILE))
        .collect();
    assert!(left.is_empty(), "a failed import must leave no database files behind: {left:?}");
    assert!(!dir.join(REPORT_FILE).exists(), "a failed import writes no report");
}

fn err_text(r: anyhow::Result<impl Sized>) -> String {
    match r {
        Ok(_) => panic!("expected the import to be refused"),
        Err(e) => format!("{e:#}"),
    }
}

// ------------------------------------------------------------------ round trip

#[test]
fn every_type_is_imported_exactly_as_the_json_had_it() {
    let (_t, dir) = data_dir();
    let opened = open_data_dir(&dir).unwrap();
    assert!(opened.imported.is_some(), "a data dir with JSON and no database is imported");
    assert!(dir.join(DB_FILE).exists());
    let db: &SharedStore = &opened.store;

    // tracker.json: applications with their events, keyed by id (the tracker re-sorts on load).
    let src = read(&dir, "tracker.json");
    let apps: Vec<Application> = db.with(|s| s.applications().list()).unwrap();
    let got: BTreeMap<String, Value> = apps.iter().map(|a| (a.id.clone(), val(a))).collect();
    assert_eq!(got, by_id(&src["applications"]));

    // outreach.json: contacts, emails and replies keep their order; cursor and send log carried over.
    let src = read(&dir, "outreach.json");
    db.with(|s| {
        let o = s.outreach();
        assert_eq!(val(&o.contacts()?), src["contacts"]);
        assert_eq!(val(&o.emails()?), src["emails"]);
        assert_eq!(by_id(&val(&o.replies()?)), by_id(&src["replies"]));
        assert_eq!(o.inbox_cursor_ms()?, src["inbox_cursor_ms"].as_u64().unwrap());
        assert_eq!(val(&o.external_sends()?), src["external_sends"]);
        Ok(())
    })
    .unwrap();

    // lor.json: recommenders and letters.
    let src = read(&dir, "lor.json");
    db.with(|s| {
        assert_eq!(val(&s.letters().recommenders()?), src["recommenders"]);
        assert_eq!(val(&s.letters().letters()?), src["letters"]);
        Ok(())
    })
    .unwrap();

    // account.json, settings.json, mail.json, watchlist.txt, job_search.json.
    let account: Option<Account> = db.with(|s| s.account().get()).unwrap();
    // An imported account predates first-run setup, so it counts as set up (desktop-first-run D8).
    let mut want = read(&dir, "account.json");
    want["setup_done"] = json!(true);
    assert_eq!(val(&account), want);
    assert_eq!(db.with(|s| s.settings().get("chat_provider")).unwrap(), Some(json!("claude-code")));
    let mail: Option<MailSettings> = db.with(|s| s.settings().get_as("mail")).unwrap();
    assert_eq!(val(&mail), read(&dir, "mail.json"));
    assert_eq!(db.with(|s| s.watchlist().get()).unwrap(), std::fs::read_to_string(dir.join("watchlist.txt")).unwrap());
    let shortlist: Vec<Listing> = db.with(|s| s.shortlist().list()).unwrap();
    assert_eq!(val(&shortlist), read(&dir, "job_search.json")["items"], "the shortlist keeps its newest-first order");

    // chats/<app>.json and overrides/<slug>.json.
    let chat = db.with(|s| s.chats().get("nova-labs-frontend-engineer")).unwrap();
    assert_eq!(json!({ "messages": chat }), read(&dir, "chats/nova-labs-frontend-engineer.json"));
    for slug in ["nova-labs-frontend-engineer", "lumen-data-ui-developer"] {
        let o: Overrides = db.with(|s| s.overrides().get(slug)).unwrap();
        assert_eq!(val(&o), read(&dir, &format!("overrides/{slug}.json")), "{slug}");
    }
}

#[test]
fn the_report_lists_verified_counts_per_type_and_is_written_next_to_the_database() {
    let (_t, dir) = data_dir();
    let report = open_data_dir(&dir).unwrap().imported.unwrap();
    assert!(report.verified);
    for (kind, n) in [
        ("applications", 3),
        ("application_events", 6),
        ("contacts", 2),
        ("emails", 2),
        ("replies", 1),
        ("external_sends", 1),
        ("recommenders", 2),
        ("letters", 2),
        ("account", 1),
        ("settings", 1),
        ("mail_settings", 1),
        ("shortlist", 2),
        ("watchlist", 1),
        ("chat_threads", 1),
        ("chat_messages", 2),
        ("overrides", 2),
    ] {
        assert_eq!(count(&report, kind), (n, n, 0), "{kind}");
    }
    assert_eq!(report.types["applications"].source, "tracker.json");
    assert_eq!(report.types["chat_threads"].source, "chats/");
    let on_disk: ImportReport = serde_json::from_str(&std::fs::read_to_string(dir.join(REPORT_FILE)).unwrap()).unwrap();
    assert_eq!(val(&on_disk), val(&report));
}

#[test]
fn the_json_files_are_never_modified_moved_or_deleted() {
    let (_t, dir) = data_dir();
    let before = snapshot(&dir);
    let opened = open_data_dir(&dir).unwrap();
    // Writing through the store afterwards doesn't touch them either.
    opened.store.with(|s| s.applications().delete("lumen-data-ui-developer")).unwrap();
    drop(opened);
    let mut after = snapshot(&dir);
    after.retain(|k, _| !k.starts_with(DB_FILE) && k != REPORT_FILE);
    assert_eq!(after, before);
}

#[test]
fn a_second_start_uses_the_database_and_does_not_import_again() {
    let (_t, dir) = data_dir();
    let first = open_data_dir(&dir).unwrap();
    first.store.with(|s| s.applications().delete("lumen-data-ui-developer")).unwrap();
    drop(first);
    let report_before = std::fs::read(dir.join(REPORT_FILE)).unwrap();

    let second = open_data_dir(&dir).unwrap();
    assert!(second.imported.is_none(), "the database exists, so nothing is imported");
    let ids: Vec<String> = second.store.with(|s| s.applications().list()).unwrap().into_iter().map(|a| a.id).collect();
    assert_eq!(ids.len(), 2, "the deleted application stays deleted: {ids:?}");
    assert!(!ids.contains(&"lumen-data-ui-developer".to_string()));
    assert_eq!(std::fs::read(dir.join(REPORT_FILE)).unwrap(), report_before, "the report is from the first start");
}

#[test]
fn a_data_dir_without_json_gets_an_empty_database_and_no_report() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("fresh/data");
    let opened = open_data_dir(&dir).unwrap();
    assert!(opened.imported.is_none());
    assert!(dir.join(DB_FILE).exists());
    assert!(!dir.join(REPORT_FILE).exists());
    assert_eq!(opened.store.with(|s| s.applications().count()).unwrap(), 0);
}

#[test]
fn a_partial_data_dir_imports_what_is_there() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().to_path_buf();
    std::fs::copy(fixtures().join("tracker.json"), dir.join("tracker.json")).unwrap();
    let report = open_data_dir(&dir).unwrap().imported.unwrap();
    assert_eq!(count(&report, "applications"), (3, 3, 0));
    assert_eq!(count(&report, "contacts"), (0, 0, 0));
    assert_eq!(report.types["contacts"].source, "outreach.json");
}

#[test]
fn an_interrupted_import_leaves_no_database_and_is_retried() {
    let (_t, dir) = data_dir();
    // What a crash mid-import leaves: a half-written temporary database (never resume.db itself).
    std::fs::write(dir.join(format!("{DB_FILE}.importing")), b"half written").unwrap();
    std::fs::write(dir.join(format!("{DB_FILE}.importing-wal")), b"junk").unwrap();
    let report = open_data_dir(&dir).unwrap().imported.unwrap();
    assert!(report.verified);
    assert!(!dir.join(format!("{DB_FILE}.importing")).exists());
    assert!(!dir.join(format!("{DB_FILE}.importing-wal")).exists());
}

// ------------------------------------------------------------------ refusing to start

#[test]
fn a_corrupt_file_the_app_refused_to_start_with_still_refuses_and_leaves_everything_as_it_was() {
    // The pre-store app refused to start (or to build) with these broken, so the import does too.
    for name in [
        "tracker.json",
        "outreach.json",
        "lor.json",
        "account.json",
        "mail.json",
        "overrides/nova-labs-frontend-engineer.json",
    ] {
        let (_t, dir) = data_dir();
        std::fs::write(dir.join(name), "{ not json").unwrap();
        let before = snapshot(&dir);
        let msg = err_text(open_data_dir(&dir));
        assert!(msg.contains(name), "{name}: the error names the file: {msg}");
        assert!(msg.contains("nothing was imported"), "{name}: {msg}");
        no_database(&dir);
        assert_eq!(snapshot(&dir), before, "{name}: the JSON files are untouched");

        // Fixing the file and starting again imports normally.
        std::fs::copy(fixtures().join(name), dir.join(name)).unwrap();
        assert!(open_data_dir(&dir).unwrap().imported.unwrap().verified, "{name}");
    }
}

#[test]
fn a_broken_file_the_app_read_as_empty_is_skipped_and_reported_not_fatal() {
    // The pre-store app read these as empty (no conversation, no settings, no shortlist, no
    // watchlist) and kept running; the import does the same and says so in the report.
    for (name, content, kind) in [
        ("chats/nova-labs-frontend-engineer.json", b"{ not json".to_vec(), "chat_threads"),
        ("chats/nova-labs-frontend-engineer.json", b"{}".to_vec(), "chat_threads"),
        ("settings.json", b"{ not json".to_vec(), "settings"),
        ("settings.json", b"[1, 2]".to_vec(), "settings"),
        ("job_search.json", b"{ not json".to_vec(), "shortlist"),
        ("watchlist.txt", vec![0xff, 0xfe, b'x'], "watchlist"),
    ] {
        let (_t, dir) = data_dir();
        std::fs::write(dir.join(name), &content).unwrap();
        let before = snapshot(&dir);
        let opened = open_data_dir(&dir).unwrap_or_else(|e| panic!("{name}: {e:#}"));
        let report = opened.imported.unwrap();
        assert!(report.verified, "{name}");
        let file = name.rsplit('/').next().unwrap();
        let t = &report.types[kind];
        assert_eq!(t.imported, 0, "{name}: nothing is imported from it");
        assert!(
            t.skipped.iter().any(|s| s.item == file && s.reason.contains("not valid")),
            "{name}: skipped with a reason: {:?}",
            t.skipped
        );
        let mut after = snapshot(&dir);
        after.retain(|k, _| !k.starts_with(DB_FILE) && k != REPORT_FILE && !k.starts_with('.'));
        assert_eq!(after, before, "{name}: the file is left as it was");
    }
}

#[test]
fn events_beyond_the_trackers_history_limit_are_dropped_and_reported() {
    // Trackers written before the event cap could hold more than MAX_EVENTS events; the app kept
    // loading them and trims to the first event plus the latest ones on the next change.
    let (_t, dir) = data_dir();
    let mut t = read(&dir, "tracker.json");
    let app = &mut t["applications"][0];
    let id = app["id"].as_str().unwrap().to_string();
    let first = app["events"][0].clone();
    let mut events = vec![first.clone()];
    for i in 0..129u64 {
        events.push(json!({"at_ms": 1_700_000_000_000u64 + i, "kind": "download", "detail": format!("#{i}")}));
    }
    app["events"] = json!(events);
    std::fs::write(dir.join("tracker.json"), serde_json::to_vec_pretty(&t).unwrap()).unwrap();

    let opened = open_data_dir(&dir).unwrap();
    let report = opened.imported.unwrap();
    let other_events = 6 - read(&fixtures(), "tracker.json")["applications"][0]["events"].as_array().unwrap().len();
    assert_eq!(count(&report, "application_events"), (130 + other_events, 100 + other_events, 30));
    let stored = opened.store.with(|s| s.applications().get(&id)).unwrap().unwrap();
    assert_eq!(stored.events.len(), resume::tracker::MAX_EVENTS);
    assert_eq!(val(&stored.events[0]), first, "the first event is kept");
    assert_eq!(stored.events.last().unwrap().detail, "#128", "the latest are kept");
}

#[test]
fn applications_with_no_events_or_an_empty_list_import_cleanly() {
    // `events` is `#[serde(default)]`: the app always loaded applications without any events,
    // so the import must too, and must not panic on them.
    let (_t, dir) = data_dir();
    let mut t = read(&dir, "tracker.json");
    let apps = t["applications"].as_array_mut().unwrap();
    assert!(apps.len() >= 2, "the fixture needs two applications");
    apps[0]["events"] = json!([]);
    apps[1].as_object_mut().unwrap().remove("events");
    let ids: Vec<String> = apps.iter().map(|a| a["id"].as_str().unwrap().to_string()).collect();
    let expected_events: usize = apps.iter().map(|a| a["events"].as_array().map_or(0, |e| e.len())).sum();
    std::fs::write(dir.join("tracker.json"), serde_json::to_vec_pretty(&t).unwrap()).unwrap();

    let opened = open_data_dir(&dir).expect("an application without events is valid tracker data");
    let report = opened.imported.unwrap();
    assert_eq!(count(&report, "applications"), (ids.len(), ids.len(), 0));
    assert_eq!(count(&report, "application_events"), (expected_events, expected_events, 0));
    for id in &ids[..2] {
        let stored = opened.store.with(|s| s.applications().get(id)).unwrap().unwrap();
        assert!(stored.events.is_empty(), "{id}: no events in, no events out");
    }
    let leftovers: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.contains("importing"))
        .collect();
    assert!(leftovers.is_empty(), "no temporary database is left behind: {leftovers:?}");
}

#[test]
fn only_files_named_exactly_after_a_resume_or_job_are_imported() {
    let (_t, dir) = data_dir();
    // Stray copies: the app only ever read "<id>.json".
    let msgs = json!({ "messages": [{ "role": "user", "content": "stray" }] });
    std::fs::write(dir.join("chats/orbit-systems-platform-engineer.json.json"), msgs.to_string()).unwrap();
    std::fs::write(dir.join("overrides/orbit-systems-platform-engineer.json.json"), json!({ "hide": ["exp/0/b/0"] }).to_string()).unwrap();
    let opened = open_data_dir(&dir).unwrap();
    let report = opened.imported.unwrap();
    assert_eq!(count(&report, "chat_threads"), (2, 1, 1));
    assert_eq!(count(&report, "overrides"), (3, 2, 1));
    assert!(opened.store.with(|s| s.chats().get("orbit-systems-platform-engineer")).unwrap().is_empty());
    assert!(opened.store.with(|s| s.overrides().get("orbit-systems-platform-engineer")).unwrap().is_empty());
}

#[test]
fn a_lost_database_is_not_silently_rebuilt_from_old_json() {
    let (_t, dir) = data_dir();
    let first = open_data_dir(&dir).unwrap();
    first.store.with(|s| s.applications().delete("lumen-data-ui-developer")).unwrap();
    drop(first);
    for e in std::fs::read_dir(&dir).unwrap() {
        let p = e.unwrap().path();
        if p.file_name().unwrap().to_string_lossy().starts_with(DB_FILE) {
            std::fs::remove_file(p).unwrap();
        }
    }
    let before = snapshot(&dir);
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains(REPORT_FILE) && msg.contains(DB_FILE), "the error says what happened and how to proceed: {msg}");
    assert!(msg.contains("-wal") && msg.contains("-journal"), "every file that would block a re-import is named: {msg}");
    assert!(!dir.join(DB_FILE).exists());
    assert_eq!(snapshot(&dir), before);

    // Removing the report is the deliberate way to import the JSON files again.
    std::fs::remove_file(dir.join(REPORT_FILE)).unwrap();
    let again = open_data_dir(&dir).unwrap();
    assert!(again.imported.is_some());
    assert_eq!(again.store.with(|s| s.applications().count()).unwrap(), 3);
}

#[test]
fn two_starts_at_once_import_once() {
    let (_t, dir) = data_dir();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(4));
    let handles: Vec<_> = (0..4)
        .map(|_| {
            let (dir, barrier) = (dir.clone(), barrier.clone());
            std::thread::spawn(move || {
                barrier.wait();
                open_data_dir(&dir).map(|d| (d.imported.is_some(), d.store.with(|s| s.applications().count()).unwrap()))
            })
        })
        .collect();
    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    let ok: Vec<(bool, usize)> = results.iter().map(|r| *r.as_ref().unwrap_or_else(|e| panic!("{e:#}"))).collect();
    assert_eq!(ok.iter().filter(|(imported, _)| *imported).count(), 1, "exactly one start imports: {ok:?}");
    assert!(ok.iter().all(|(_, n)| *n == 3), "{ok:?}");
}

#[test]
fn a_count_mismatch_refuses_to_start_and_names_the_type() {
    // Two applications with the same id collapse into one row: 3 in the file, 2 in the database.
    let (_t, dir) = data_dir();
    let mut t = read(&dir, "tracker.json");
    let first = t["applications"][0].clone();
    t["applications"].as_array_mut().unwrap()[1]["id"] = first["id"].clone();
    std::fs::write(dir.join("tracker.json"), serde_json::to_vec_pretty(&t).unwrap()).unwrap();
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains("applications"), "{msg}");
    assert!(msg.contains("tracker.json has 3") && msg.contains("database has 2"), "{msg}");
    assert!(msg.contains("nothing was imported"), "{msg}");
    no_database(&dir);

    // A shortlisted listing twice.
    let (_t, dir) = data_dir();
    let mut j = read(&dir, "job_search.json");
    let item = j["items"][0].clone();
    j["items"].as_array_mut().unwrap().push(item);
    std::fs::write(dir.join("job_search.json"), serde_json::to_vec(&j).unwrap()).unwrap();
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains("shortlist") && msg.contains("job_search.json has 3"), "{msg}");
    no_database(&dir);

    // The same reply recorded twice.
    let (_t, dir) = data_dir();
    let mut o = read(&dir, "outreach.json");
    let mut dup = o["replies"][0].clone();
    dup["id"] = json!("r-duplicate");
    o["replies"].as_array_mut().unwrap().push(dup);
    std::fs::write(dir.join("outreach.json"), serde_json::to_vec(&o).unwrap()).unwrap();
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains("replies"), "{msg}");
    no_database(&dir);
}

#[test]
fn a_record_the_database_rejects_refuses_to_start() {
    // A letter whose recommender is missing breaks a foreign key.
    let (_t, dir) = data_dir();
    let mut l = read(&dir, "lor.json");
    l["letters"][0]["recommender_id"] = json!("rec-gone");
    std::fs::write(dir.join("lor.json"), serde_json::to_vec(&l).unwrap()).unwrap();
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains("lor.json"), "{msg}");
    no_database(&dir);

    // Two contacts with one address on one application.
    let (_t, dir) = data_dir();
    let mut o = read(&dir, "outreach.json");
    let mut dup = o["contacts"][0].clone();
    dup["id"] = json!("c-duplicate");
    dup["email"] = json!(dup["email"].as_str().unwrap().to_uppercase());
    o["contacts"].as_array_mut().unwrap().push(dup);
    std::fs::write(dir.join("outreach.json"), serde_json::to_vec(&o).unwrap()).unwrap();
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains("outreach.json"), "{msg}");
    no_database(&dir);
}

#[test]
fn settings_that_would_overwrite_another_type_are_refused() {
    let (_t, dir) = data_dir();
    std::fs::write(dir.join("settings.json"), r#"{"chat_provider": "claude-code", "watchlist": "x"}"#).unwrap();
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains("settings.json") && msg.contains("watchlist"), "{msg}");
    no_database(&dir);
}

// ------------------------------------------------------------------ skipped, with a reason

#[test]
fn files_the_app_could_never_read_are_skipped_and_reported_not_imported() {
    let (_t, dir) = data_dir();
    // A conversation for a resume that was deleted, an empty one, and one under a name the app never used.
    let msgs = json!({ "messages": [{ "role": "user", "content": "hello" }] });
    std::fs::write(dir.join("chats/deleted-role.json"), msgs.to_string()).unwrap();
    std::fs::write(dir.join("chats/orbit-systems-platform-engineer.json"), json!({ "messages": [] }).to_string()).unwrap();
    std::fs::write(dir.join("chats/Not_An_Id.json"), msgs.to_string()).unwrap();
    // Overrides under a name no job maps to, and empty overrides.
    std::fs::write(dir.join("overrides/Not A Key.json"), json!({ "replace": { "summary/0": "x" } }).to_string()).unwrap();
    std::fs::write(dir.join("overrides/orbit-systems-platform-engineer.json"), json!({ "replace": {}, "hide": [] }).to_string()).unwrap();
    // Leftover temporary files are not data.
    std::fs::write(dir.join("chats/.x.json.tmp"), "partial").unwrap();
    std::fs::write(dir.join("overrides/notes.txt"), "not json").unwrap();

    let report = open_data_dir(&dir).unwrap().imported.unwrap();
    assert!(report.verified);
    assert_eq!(count(&report, "chat_threads"), (4, 1, 3));
    assert_eq!(count(&report, "overrides"), (4, 2, 2));
    let reasons: Vec<(String, String)> = report.types["chat_threads"]
        .skipped
        .iter()
        .chain(&report.types["overrides"].skipped)
        .map(|s| (s.item.clone(), s.reason.clone()))
        .collect();
    for item in ["deleted-role.json", "orbit-systems-platform-engineer.json", "Not_An_Id.json", "Not A Key.json"] {
        assert!(reasons.iter().any(|(i, r)| i == item && !r.is_empty()), "{item} is reported with a reason: {reasons:?}");
    }
    let on_disk: Value = read(&dir, REPORT_FILE);
    assert_eq!(on_disk["types"]["chat_threads"]["skipped"].as_array().unwrap().len(), 3);
}

#[test]
fn the_report_summarises_what_was_imported_in_one_line() {
    let (_t, dir) = data_dir();
    std::fs::write(dir.join("chats/deleted-role.json"), json!({ "messages": [{ "role": "user", "content": "hi" }] }).to_string()).unwrap();
    let report = open_data_dir(&dir).unwrap().imported.unwrap();
    let line = report.summary();
    assert!(!line.contains('\n'), "{line}");
    for part in ["3 applications", "2 contacts", "2 letters", "1 chat_threads", "2 overrides", "1 skipped"] {
        assert!(line.contains(part), "{part:?} in {line:?}");
    }
    assert!(!line.contains("application_events"), "per-record detail stays in the report file: {line}");
}

#[test]
fn full_precision_floats_survive_the_import_exactly() {
    // Reports hold f64s written in their shortest form (up to 17 digits); every one must read
    // back from the database as the same number, or verification would refuse real data.
    let (_t, dir) = data_dir();
    let mut t = read(&dir, "tracker.json");
    let mut x: u64 = 0x9E37_79B9_7F4A_7C15;
    let mut floats = vec![39.430133835633676_f64];
    for _ in 0..400 {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        floats.push((x >> 11) as f64 / (1u64 << 53) as f64 * 100.0);
    }
    let app = &mut t["applications"][0]["report"];
    app["match_pct"] = json!(floats[0]);
    app["confidence_score"] = json!(floats[1]);
    app["rounds"] = json!(floats[2..]
        .iter()
        .enumerate()
        .map(|(i, f)| json!({"round": i, "label": "r", "match_pct": f, "verified_pct": f, "confidence": f, "pages": 1, "score": f, "best": false}))
        .collect::<Vec<_>>());
    std::fs::write(dir.join("tracker.json"), serde_json::to_vec_pretty(&t).unwrap()).unwrap();
    let opened = open_data_dir(&dir).unwrap_or_else(|e| panic!("{e:#}"));
    assert!(opened.imported.unwrap().verified);
    let id = t["applications"][0]["id"].as_str().unwrap();
    let a = opened.store.with(|s| s.applications().get(id)).unwrap().unwrap();
    assert_eq!(a.report.match_pct.to_bits(), 39.430133835633676_f64.to_bits());
}

#[test]
fn stray_database_side_files_are_never_paired_with_an_imported_database() {
    // A -wal left behind by a lost resume.db would be replayed onto the new database.
    let (_t, dir) = data_dir();
    std::fs::write(dir.join(format!("{DB_FILE}-wal")), b"old frames").unwrap();
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains(&format!("{DB_FILE}-wal exists")), "{msg}");
    assert!(!dir.join(DB_FILE).exists());
    assert_eq!(std::fs::read(dir.join(format!("{DB_FILE}-wal"))).unwrap(), b"old frames", "not deleted for the user");

    // After an import, a lost database's -wal holds its latest changes: say to restore, never to delete it.
    let (_t2, dir2) = data_dir();
    drop(open_data_dir(&dir2).unwrap());
    std::fs::remove_file(dir2.join(DB_FILE)).unwrap();
    std::fs::write(dir2.join(format!("{DB_FILE}-wal")), b"latest frames").unwrap();
    let msg = err_text(open_data_dir(&dir2));
    assert!(msg.contains(REPORT_FILE) && msg.contains("restore"), "{msg}");
    assert!(!msg.contains("remove it"), "{msg}");

    // Without any JSON the same file must not be paired with a new, empty database either.
    let tmp = tempfile::tempdir().unwrap();
    std::fs::write(tmp.path().join(format!("{DB_FILE}-wal")), b"old frames").unwrap();
    let msg = err_text(open_data_dir(tmp.path()));
    assert!(msg.contains(&format!("{DB_FILE}-wal")), "{msg}");
    assert!(!tmp.path().join(DB_FILE).exists());
}

#[test]
fn a_leftover_shared_memory_file_alone_does_not_block_the_import() {
    // -shm holds no committed data (SQLite rebuilds it), unlike -wal and -journal.
    let (_t, dir) = data_dir();
    std::fs::write(dir.join(format!("{DB_FILE}-shm")), b"stale index").unwrap();
    assert!(open_data_dir(&dir).unwrap().imported.unwrap().verified);
}

#[test]
fn a_report_lost_right_after_the_import_is_written_again_from_the_database() {
    // A crash between moving the database into place and writing the report leaves a database
    // without its report; the next start restores it, so the lost-database guard holds.
    let (_t, dir) = data_dir();
    let report = open_data_dir(&dir).unwrap().imported.unwrap();
    std::fs::remove_file(dir.join(REPORT_FILE)).unwrap();
    let again = open_data_dir(&dir).unwrap();
    assert!(again.imported.is_none());
    let on_disk: ImportReport = serde_json::from_str(&std::fs::read_to_string(dir.join(REPORT_FILE)).unwrap()).unwrap();
    assert_eq!(val(&on_disk), val(&report));
    drop(again);

    // Several starts at once all write it back without tripping over each other.
    std::fs::remove_file(dir.join(REPORT_FILE)).unwrap();
    let handles: Vec<_> = (0..8).map(|_| {
        let dir = dir.clone();
        std::thread::spawn(move || open_data_dir(&dir).map(drop))
    }).collect();
    for h in handles {
        h.join().unwrap().unwrap_or_else(|e| panic!("{e:#}"));
    }
    assert!(dir.join(REPORT_FILE).exists());

    // A data dir that moved gets a report naming where it is now.
    let moved = dir.parent().unwrap().join("moved");
    std::fs::rename(&dir, &moved).unwrap();
    std::fs::remove_file(moved.join(REPORT_FILE)).unwrap();
    // Reached through a roundabout path: the report names the real location.
    drop(open_data_dir(&moved.join("..").join("moved")).unwrap());
    let on_disk: ImportReport = serde_json::from_str(&std::fs::read_to_string(moved.join(REPORT_FILE)).unwrap()).unwrap();
    let real = moved.canonicalize().unwrap();
    assert_eq!(on_disk.data_dir, real.display().to_string());
    assert_eq!(on_disk.database, real.join(DB_FILE).display().to_string());
}

#[test]
fn an_unreadable_stored_report_does_not_stop_the_start() {
    let (_t, dir) = data_dir();
    let opened = open_data_dir(&dir).unwrap();
    opened.store.with(|s| s.settings().set("import_report", &json!({"not": "a report"}))).unwrap();
    drop(opened);
    std::fs::remove_file(dir.join(REPORT_FILE)).unwrap();
    assert!(open_data_dir(&dir).is_ok());
    // The guard still holds: the stored copy is written back as it is.
    assert!(dir.join(REPORT_FILE).exists());
    std::fs::remove_file(dir.join(DB_FILE)).unwrap();
    let _ = std::fs::remove_file(dir.join(format!("{DB_FILE}-wal")));
    assert!(err_text(open_data_dir(&dir)).contains(REPORT_FILE));
}

#[test]
fn a_leftover_temporary_database_does_not_bypass_the_lost_database_guard() {
    let (_t, dir) = data_dir();
    drop(open_data_dir(&dir).unwrap());
    std::fs::remove_file(dir.join(DB_FILE)).unwrap();
    let _ = std::fs::remove_file(dir.join(format!("{DB_FILE}-wal")));
    let _ = std::fs::remove_file(dir.join(format!("{DB_FILE}-shm")));
    std::fs::write(dir.join(format!("{DB_FILE}.importing")), b"stale").unwrap();
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains(REPORT_FILE), "{msg}");
    assert!(dir.join(REPORT_FILE).exists(), "the guard is kept");
    assert!(!dir.join(DB_FILE).exists());
}

#[test]
fn a_lost_database_is_an_error_even_when_the_json_is_gone_too() {
    let (_t, dir) = data_dir();
    drop(open_data_dir(&dir).unwrap());
    for e in std::fs::read_dir(&dir).unwrap() {
        let p = e.unwrap().path();
        let name = p.file_name().unwrap().to_string_lossy().into_owned();
        if name != REPORT_FILE {
            if p.is_dir() { std::fs::remove_dir_all(p).unwrap() } else { std::fs::remove_file(p).unwrap() }
        }
    }
    let msg = err_text(open_data_dir(&dir));
    assert!(msg.contains(REPORT_FILE), "{msg}");
    assert!(msg.contains("restore"), "{msg}");
    assert!(msg.contains("-journal"), "{msg}");
    assert!(!msg.contains("import the JSON files again"), "there is no JSON left to import: {msg}");
    assert!(!dir.join(DB_FILE).exists(), "no empty database is created in its place");
}
