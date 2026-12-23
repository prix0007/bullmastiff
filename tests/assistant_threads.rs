//! Assistant threads in their own tables (harden-assistant H1): migration V12 moves the old
//! `assistant_threads` setting (one JSON value of 20 threads x 200 messages) into
//! `assistant_threads` and `assistant_messages`, the repository keeps the caps, and the HTTP API is
//! unchanged. FICTIONAL data only.

use resume::store::migrations::{self, MIGRATIONS};
use resume::store::Store;
use serde_json::{json, Value};

fn count(conn: &rusqlite::Connection, sql: &str) -> i64 {
    conn.query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn v12_moves_saved_threads_into_their_own_tables() {
    let v12 = MIGRATIONS.iter().position(|m| m.name == "assistant_threads").expect("a migration named assistant_threads");
    assert_eq!(MIGRATIONS[v12].version, 12, "numbered after V11");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    migrations::apply(&mut conn, &MIGRATIONS[..v12]).unwrap();
    let old = json!({
        "t-aaaa": { "title": "Add a role", "updated_ms": 2000, "messages": [
            { "role": "user", "content": "Add a role at Demo Labs", "at": 1000 },
            { "role": "assistant", "content": "Here it is.", "at": 1001, "session": "as-1", "actions": [{ "id": "a1", "status": "open" }] }
        ] },
        "t-bbbb": { "title": "Summary", "updated_ms": 1000, "messages": [
            { "role": "user", "content": "Tighten my summary", "at": 900 }
        ] },
        // Damaged entries never stop the migration: no messages array, a non-object message.
        "t-cccc": { "title": "Broken", "updated_ms": 5, "messages": "nope" },
        "t-dddd": { "title": "Odd", "updated_ms": 6, "messages": [42, { "role": "user", "content": "kept", "at": 1 }] }
    });
    conn.execute("INSERT INTO settings (key, value, updated_ms) VALUES ('assistant_threads', ?1, 0)", [old.to_string()]).unwrap();
    conn.execute("INSERT INTO settings (key, value, updated_ms) VALUES ('assistant_usage', '{\"day\":\"2026-12-08\",\"used\":3}', 0)", []).unwrap();
    drop(conn);
    let store = Store::open(&path).unwrap();
    let conn = store.conn();
    assert_eq!(count(conn, "SELECT count(*) FROM assistant_threads"), 4);
    assert_eq!(count(conn, "SELECT count(*) FROM assistant_messages WHERE thread_id = 't-aaaa'"), 2);
    assert_eq!(count(conn, "SELECT count(*) FROM assistant_messages WHERE thread_id = 't-cccc'"), 0);
    assert_eq!(count(conn, "SELECT count(*) FROM assistant_messages WHERE thread_id = 't-dddd'"), 1);
    assert_eq!(count(conn, "SELECT count(*) FROM settings WHERE key = 'assistant_threads'"), 0, "the old value is gone");
    assert_eq!(count(conn, "SELECT count(*) FROM settings WHERE key = 'assistant_usage'"), 1, "other settings stay");
    let session: String = conn.query_row("SELECT session FROM assistant_messages WHERE thread_id = 't-aaaa' AND seq = 1", [], |r| r.get(0)).unwrap();
    assert_eq!(session, "as-1");
    // Read back through the repository exactly as the API saved them.
    let t = store.assistant_threads().get("t-aaaa").unwrap().unwrap();
    assert_eq!(t.title, "Add a role");
    assert_eq!(t.updated_ms, 2000);
    assert_eq!(t.messages[0]["content"], "Add a role at Demo Labs");
    assert_eq!(t.messages[1]["actions"][0]["id"], "a1");
}

fn msg(role: &str, content: &str, session: Option<&str>) -> Value {
    let mut m = json!({ "role": role, "content": content, "at": 1 });
    if let Some(s) = session {
        m["session"] = json!(s);
    }
    m
}

#[test]
fn the_repository_keeps_20_threads_of_200_messages() {
    let store = Store::open_in_memory().unwrap();
    let t = store.assistant_threads();
    for i in 0..21u64 {
        t.append(&format!("t-{i:04}"), &format!("Thread {i}"), 1000 + i, &[msg("user", "hi", None), msg("assistant", "hello", Some("as-x"))]).unwrap();
    }
    let list = t.list().unwrap();
    assert_eq!(list.len(), 20, "the oldest thread is dropped");
    assert_eq!(list[0].id, "t-0020", "newest first");
    assert!(list.iter().all(|x| x.id != "t-0000"));
    assert_eq!(list[0].count, 2);
    // 200 messages at most: the oldest go first.
    for i in 0..105u64 {
        t.append("t-0020", "Thread 20", 5000 + i, &[msg("user", &format!("q{i}"), None), msg("assistant", &format!("a{i}"), Some(&format!("as-{i}")))]).unwrap();
    }
    let got = t.get("t-0020").unwrap().unwrap();
    assert_eq!(got.messages.len(), 200);
    assert_eq!(got.messages[199]["content"], "a104");
    assert_eq!(got.messages[0]["content"], "q5");
    assert_eq!(got.updated_ms, 5104);
    // A card change is saved into the message of its session (the latest one).
    assert!(t.set_actions("t-0020", "as-104", &json!([{ "id": "a1", "status": "applied" }])).unwrap());
    assert_eq!(t.get("t-0020").unwrap().unwrap().messages[199]["actions"][0]["status"], "applied");
    assert!(!t.set_actions("t-0020", "as-nope", &json!([])).unwrap());
    assert!(t.delete("t-0020").unwrap());
    assert!(t.get("t-0020").unwrap().is_none());
    assert!(!t.delete("t-0020").unwrap());
    assert_eq!(store.conn().query_row("SELECT count(*) FROM assistant_messages WHERE thread_id = 't-0020'", [], |r| r.get::<_, i64>(0)).unwrap(), 0, "its messages go with it");
}

#[test]
fn odd_saved_times_never_break_the_list() {
    let v12 = MIGRATIONS.iter().position(|m| m.name == "assistant_threads").unwrap();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("resume.db");
    let mut conn = rusqlite::Connection::open(&path).unwrap();
    migrations::apply(&mut conn, &MIGRATIONS[..v12]).unwrap();
    let old = json!({ "t-neg": { "title": "x", "updated_ms": -5, "messages": [] } });
    conn.execute("INSERT INTO settings (key, value, updated_ms) VALUES ('assistant_threads', ?1, 0)", [old.to_string()]).unwrap();
    drop(conn);
    let store = Store::open(&path).unwrap();
    let list = store.assistant_threads().list().unwrap();
    assert_eq!(list[0].updated_ms, 0);
}
