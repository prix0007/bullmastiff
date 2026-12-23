//! `BULLMASTIFF_SNAPSHOT=/abs/file.png`: write a PNG of the window's web view a few seconds after the
//! HUD is up (QA screenshots for the UX review, desktop-shell-macos 9.2). It uses WebKit's own
//! snapshot, so it needs no Screen Recording permission and works while the window is covered.
//! Off unless the variable names an absolute `.png` path.

use std::path::PathBuf;

/// Run before a snapshot: jump every running CSS animation to its end. WebKit pauses animations
/// while the page is hidden (`document.visibilityState`), which leaves fade-ins at opacity 0.
pub const FINISH_ANIMATIONS: &str = "document.getAnimations().forEach((a) => { try { a.finish(); } catch (_) {} });";

/// The snapshot target, when asked for.
pub fn requested() -> Option<PathBuf> {
    std::env::var_os("BULLMASTIFF_SNAPSHOT").map(PathBuf::from).filter(|p| p.is_absolute() && p.extension().is_some_and(|e| e == "png"))
}

/// Snapshot the window's web view into `path` (asynchronously, on the main thread).
#[cfg(target_os = "macos")]
pub fn take<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>, path: PathBuf) {
    let res = window.with_webview(move |wv| {
        use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSImage};
        use objc2_foundation::{NSDictionary, NSError};
        use objc2_web_kit::WKWebView;
        // SAFETY: on macOS, `inner()` is the window's WKWebView, alive for this call.
        let Some(view) = (unsafe { (wv.inner() as *const WKWebView).as_ref() }) else { return };
        let block = block2::RcBlock::new(move |img: *mut NSImage, _err: *mut NSError| {
            // SAFETY: WebKit passes a valid NSImage or null.
            let Some(img) = (unsafe { img.as_ref() }) else {
                eprintln!("Bullmastiff: the snapshot failed");
                return;
            };
            let png = img.TIFFRepresentation().and_then(|tiff| NSBitmapImageRep::imageRepWithData(&tiff)).and_then(|rep| {
                // SAFETY: an empty properties dictionary is valid for PNG.
                unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }
            });
            match png.map(|d| std::fs::write(&path, d.to_vec())) {
                Some(Ok(())) => eprintln!("Bullmastiff: snapshot saved to {}", path.display()),
                _ => eprintln!("Bullmastiff: couldn't save the snapshot to {}", path.display()),
            }
        });
        // SAFETY: a nil configuration snapshots the visible area; the block outlives the call.
        unsafe { view.takeSnapshotWithConfiguration_completionHandler(None, &block) };
    });
    if let Err(e) = res {
        eprintln!("Bullmastiff: couldn't reach the web view for a snapshot: {e}");
    }
}

#[cfg(not(target_os = "macos"))]
pub fn take<R: tauri::Runtime>(_window: &tauri::WebviewWindow<R>, _path: PathBuf) {
    eprintln!("Bullmastiff: snapshots are macOS-only for now");
}
