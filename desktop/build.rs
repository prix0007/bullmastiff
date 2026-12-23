// The app's own commands get explicit permissions (allow-get-server-url, ...), so only a capability
// can grant them: capabilities/boot.json grants them to the bundled boot page and nothing else.
fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["get_server_url", "retry_start", "open_logs"])),
    )
    .expect("tauri-build failed");
}
