//! add-auto-apply A7 (design D22): Delete everything cancels a running auto-apply session and
//! closes its Brave before anything is deleted, then removes `<data dir>/apply-browser/` and
//! `<data dir>/apply/` (never backed up), warning when a folder can't be removed. Export carries
//! the attempts. Temp data dirs and the fictional profile only.

#[path = "apply_api.rs"]
#[allow(dead_code)]
mod apply_api;

use apply_api::http::{call, hws, req, sign_in};
use apply_api::{mission, start, wait_state};
use axum::http::{Method, StatusCode};
use resume::apply::fake;
use resume::apply::state::St;
use resume::store::privacy::DELETE_PHRASE;
use serde_json::json;

#[tokio::test(flavor = "multi_thread")]
async fn delete_all_cancels_the_session_and_removes_both_folders() {
    let h = hws();
    sign_in(&h).await;
    let app = mission(&h.ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4001);
    let ws = &h.ws;
    let sid = start(ws, &app).session_id;
    wait_state(ws, &sid, St::NeedsInput);
    // The dedicated profile and a confirmation screenshot exist on disk.
    std::fs::create_dir_all(ws.data.join("apply-browser/Default")).unwrap();
    std::fs::write(ws.data.join("apply-browser/Default/Cookies"), b"demo").unwrap();
    std::fs::create_dir_all(ws.data.join("apply/ap-1765100000000-000001")).unwrap();
    std::fs::write(ws.data.join("apply/ap-1765100000000-000001/confirmation.png"), b"\x89PNG").unwrap();
    let (s, v) = call(&h.app, req(Method::POST, "/api/delete-all", Some(json!({"confirm": DELETE_PHRASE})), false)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(v.get("warning").is_none(), "{v}");
    assert!(ws.ctl.closed(), "Brave was closed");
    assert_eq!(ws.ctl.submit_clicks(), 0, "nothing was sent");
    assert!(!ws.data.join("apply-browser").exists());
    assert!(!ws.data.join("apply").exists());
    // Neither folder went into the backup.
    let backup = std::path::PathBuf::from(v["backup"].as_str().unwrap());
    let names: Vec<String> = std::fs::read_dir(&backup).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    assert!(!names.iter().any(|n| n.contains("apply")), "{names:?}");
    // The attempts went with the store; the backup's export has them.
    let export: serde_json::Value = serde_json::from_slice(&std::fs::read(backup.join("export.json")).unwrap()).unwrap();
    assert_eq!(export["tables"]["apply_attempts"].as_array().unwrap().len(), 1);
    assert!(ws.store.with(|s| s.apply_attempts().get(&sid)).unwrap().is_none());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_folder_that_cannot_be_removed_is_a_warning() {
    use std::os::unix::fs::PermissionsExt;
    let h = hws();
    sign_in(&h).await;
    let locked = h.ws.data.join("apply-browser/Default");
    std::fs::create_dir_all(&locked).unwrap();
    std::fs::write(locked.join("Cookies"), b"demo").unwrap();
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o500)).unwrap();
    let (s, v) = call(&h.app, req(Method::POST, "/api/delete-all", Some(json!({"confirm": DELETE_PHRASE})), false)).await;
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(s, StatusCode::OK, "{v}");
    let w = v["warning"].as_str().unwrap();
    assert!(w.contains("apply-browser/"), "{w}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_export_carries_attempts_without_values_or_screenshots() {
    let h = hws();
    sign_in(&h).await;
    let app = mission(&h.ws, "Demo-Robotics-Frontend", fake::GREENHOUSE_4002);
    let sid = start(&h.ws, &app).session_id;
    wait_state(&h.ws, &sid, St::NeedsInput);
    h.ws.ctl.confirm_in_browser();
    wait_state(&h.ws, &sid, St::Submitted);
    let res = tower::ServiceExt::oneshot(h.app.clone(), req(Method::POST, "/api/export?format=json", Some(json!({})), false)).await.unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = http_body_util::BodyExt::collect(res.into_body()).await.unwrap().to_bytes();
    let text = String::from_utf8(bytes.to_vec()).unwrap();
    let v: serde_json::Value = serde_json::from_str(&text).unwrap();
    let rows = v["tables"]["apply_attempts"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["submitted_by"], "you_in_brave");
    assert!(!text.contains("iVBORw0KGgo"), "no PNG data in the export");
    assert!(!rows[0].to_string().contains("+1 555"), "no values");
}
