//! Bullmastiff for macOS (desktop-shell-macos): a Tauri v2 window over the HUD server, which runs
//! in this process on a random loopback port behind a per-launch session cookie.
//!
//! Launch: the window shows the bundled boot page (`boot/`), the server starts on Tauri's tokio
//! runtime (`resume::app::start`), and the boot page swaps itself for the one-time
//! `/__session?t=<token>` URL. Closing the window hides it to the menu bar, where the Gmail and
//! scheduler pollers keep running; Quit shuts the server down gracefully (D5).
//!
//! The pure decisions (navigation, boot answers, tray mapping, quit confirm, folders) live in
//! their own modules and are tested in `tests/shell.rs`.

pub mod autostart;
pub mod boot;
pub mod dirs;
pub mod notices;
pub mod policy;
pub mod quit;
pub mod snapshot;
pub mod tray;
pub mod wake;

use boot::BootState;
use policy::Nav;
use resume::app::{self, Fakes, Layout, RunningServer, StartOpts};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::webview::DownloadEvent;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri::menu::MenuItemKind;
use tauri_plugin_autostart::ManagerExt as _;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::watch;

/// The window's label (capabilities/boot.json grants its commands to this window only).
pub const MAIN_WINDOW: &str = "main";
/// The updater key placeholder in tauri.conf.json, until the owner generates the key pair.
pub const UPDATER_KEY_PLACEHOLDER: &str = "REPLACE_WITH_THE_TAURI_UPDATER_PUBLIC_KEY";
/// How often the inbox is polled while Gmail is connected (as `resume serve`).
const POLL_EVERY: Duration = Duration::from_secs(300);

/// The shell's state, managed by Tauri.
pub struct Shell {
    boot: watch::Sender<BootState>,
    server: tokio::sync::Mutex<Option<RunningServer>>,
    /// `http://127.0.0.1:<port>` once the server is up (read by the navigation policy).
    origin: Arc<Mutex<Option<String>>>,
    data_dir: PathBuf,
    logs_dir: PathBuf,
    quitting: AtomicBool,
    starting: AtomicBool,
    /// The tray's pause item, relabelled when the checks pause or resume.
    pause_item: Mutex<Option<MenuItem<tauri::Wry>>>,
    /// The wake-from-sleep observer (kept alive here) and its one-check-per-wake gate.
    wake: Mutex<Option<wake::Observer>>,
    wake_gate: Mutex<wake::WakeGate>,
}

/// After a wake, at most one inbox check per this long.
const WAKE_GAP: Duration = Duration::from_secs(60);

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Start (or restart after a failure) the in-process server and publish its state to the boot page.
async fn start_server(app: AppHandle) {
    let shell = app.state::<Shell>();
    if shell.starting.swap(true, Ordering::SeqCst) {
        return;
    }
    shell.boot.send_replace(BootState::Starting);
    let result = async {
        let layout = Layout::standalone(&shell.data_dir)?;
        let opts = StartOpts {
            port: 0,
            session: true,
            background: resume::scheduler::enabled_by_env(),
            poll_every: Some(POLL_EVERY),
            fakes: Fakes::from_env(),
            apply_factory: None,
        };
        app::start(layout, opts).await
    }
    .await;
    match result {
        Ok(srv) => {
            eprintln!("Bullmastiff: the HUD is online on {} (data: {})", srv.origin(), srv.data_dir().display());
            *lock(&shell.origin) = Some(srv.origin());
            let url = srv.session_url();
            *shell.server.lock().await = Some(srv);
            shell.boot.send_replace(BootState::Ready { url });
            if let Some(path) = snapshot::requested() {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    // Time for the boot page to hand over and the HUD to render.
                    tokio::time::sleep(Duration::from_secs(6)).await;
                    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
                        // WebKit pauses CSS animations while it thinks the page is hidden (an app
                        // started in the background, a covered window): show their end state.
                        let _ = w.eval(snapshot::FINISH_ANIMATIONS);
                        tokio::time::sleep(Duration::from_millis(500)).await;
                        snapshot::take(&w, path);
                    }
                });
            }
        }
        Err(e) => {
            eprintln!("Bullmastiff couldn't start: {e:#}");
            shell.boot.send_replace(BootState::Failed { reason: boot::reason(&e) });
        }
    }
    shell.starting.store(false, Ordering::SeqCst);
}

/// Resolves when the server is up (the session URL) or failed (the reason).
async fn wait_for_server(shell: &Shell) -> Result<String, String> {
    let mut rx = shell.boot.subscribe();
    loop {
        let answer = boot::reply(&rx.borrow_and_update());
        if let Some(r) = answer {
            // A link works once, and a reloaded boot page asks again: a new one each time.
            let fresh = shell.server.lock().await.as_ref().map(RunningServer::session_url);
            return r.map(|url| fresh.unwrap_or(url));
        }
        rx.changed().await.map_err(|_| "Bullmastiff is closing.".to_string())?;
    }
}

/// The boot page asks where the HUD is.
#[tauri::command]
async fn get_server_url(shell: tauri::State<'_, Shell>) -> Result<String, String> {
    wait_for_server(&shell).await
}

/// The boot page's Retry: start again after a failure, then answer like `get_server_url`.
#[tauri::command]
async fn retry_start(app: AppHandle, shell: tauri::State<'_, Shell>) -> Result<String, String> {
    if matches!(*shell.boot.borrow(), BootState::Failed { .. }) {
        start_server(app.clone()).await;
    }
    wait_for_server(&shell).await
}

/// The boot page's Open logs: reveal the logs folder in Finder; answers with its path.
#[tauri::command]
fn open_logs(app: AppHandle, shell: tauri::State<'_, Shell>) -> Result<String, String> {
    std::fs::create_dir_all(&shell.logs_dir).map_err(|e| format!("couldn't create {}: {e}", shell.logs_dir.display()))?;
    app.opener().open_path(shell.logs_dir.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())?;
    Ok(shell.logs_dir.display().to_string())
}

/// Show and focus the window, with the Dock icon back.
fn show_main(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn info(app: &AppHandle, title: &str, message: &str) {
    app.dialog().message(message).title(title).kind(MessageDialogKind::Info).buttons(MessageDialogButtons::Ok).show(|_| {});
}

/// An inbox-check handle for the running server, taken under the slot's lock and returned after
/// the lock is dropped (review M1: holding it across the fetch blocked Quit, the updater restart
/// and `RunEvent::Exit`). None while the server is not up.
pub async fn inbox_check_handle(slot: &tokio::sync::Mutex<Option<RunningServer>>) -> Option<resume::app::InboxCheck> {
    slot.lock().await.as_ref().map(RunningServer::inbox_check)
}

/// The tray's actions on the real app.
struct Actions(AppHandle);

impl tray::ShellActions for Actions {
    fn open_window(&self) {
        show_main(&self.0);
    }

    fn check_inbox(&self) {
        let app = self.0.clone();
        tauri::async_runtime::spawn(async move {
            let shell = app.state::<Shell>();
            // The slot is released before the fetch, so Quit never waits on a slow IMAP check.
            let Some(check) = inbox_check_handle(&shell.server).await else {
                info(&app, "Bullmastiff is starting", "Try again in a moment.");
                return;
            };
            match check.run().await {
                Ok(true) => {}
                Ok(false) => info(&app, "Gmail isn't connected", "Connect Gmail in Settings to check your inbox."),
                Err(e) => info(&app, "Couldn't check Gmail", &format!("{e:#}")),
            }
        });
    }

    fn quit(&self) {
        request_quit(&self.0);
    }

    fn toggle_pause(&self) {
        let app = self.0.clone();
        tauri::async_runtime::spawn(async move {
            let shell = app.state::<Shell>();
            let paused = {
                let mut slot = shell.server.lock().await;
                let Some(srv) = slot.as_mut() else { return };
                if srv.background_paused() {
                    srv.resume_background();
                } else {
                    srv.pause_background();
                }
                srv.background_paused()
            };
            eprintln!("Bullmastiff: background checks {}", if paused { "paused" } else { "resumed" });
            let item = lock(&shell.pause_item).clone();
            if let Some(item) = item {
                let _ = item.set_text(tray::pause_label(paused));
            }
        });
    }

    fn open_in_browser(&self) {
        let app = self.0.clone();
        tauri::async_runtime::spawn(async move {
            let url = app.state::<Shell>().server.lock().await.as_ref().map(RunningServer::session_url);
            match url {
                Some(u) => {
                    let _ = app.opener().open_url(u, None::<&str>);
                }
                None => info(&app, "Bullmastiff is starting", "Try again in a moment."),
            }
        });
    }

    fn reveal_data(&self) {
        let dir = self.0.state::<Shell>().data_dir.clone();
        if let Err(e) = self.0.opener().open_path(dir.to_string_lossy(), None::<&str>) {
            info(&self.0, "Couldn't open the data folder", &e.to_string());
        }
    }

    fn check_updates(&self) {
        tauri::async_runtime::spawn(check_for_update(self.0.clone(), true));
    }
}

/// One inbox check after a wake: quiet (logged), skipped while the checks are paused or Gmail
/// isn't connected.
fn check_after_wake(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let shell = app.state::<Shell>();
        let check = {
            let slot = shell.server.lock().await;
            match slot.as_ref() {
                Some(srv) if !srv.background_paused() => Some(srv.inbox_check()),
                _ => None,
            }
        };
        let Some(check) = check else { return };
        match check.run().await {
            Ok(true) => eprintln!("Bullmastiff: checked Gmail after wake"),
            Ok(false) => {}
            Err(e) => eprintln!("Bullmastiff: the wake inbox check failed: {e:#}"),
        }
    });
}

/// A native notification (title and a short body, never email content).
fn notify(app: &AppHandle, title: &str, body: &str) {
    if let Err(e) = app.notification().builder().title(title).body(body).show() {
        eprintln!("Bullmastiff: couldn't show a notification: {e}");
    }
}

/// The HUD's native bridge (pickers, Open at login), answered here so the HUD page needs no IPC.
struct Bridge(AppHandle);

impl resume::api::desktop_api::DesktopBridge for Bridge {
    fn pick_folder(&self, title: Option<String>) -> resume::api::desktop_api::Pick {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let mut d = self.0.dialog().file();
        if let Some(t) = title {
            d = d.set_title(t);
        }
        d.pick_folder(move |p| {
            let _ = tx.send(p.and_then(|p| p.into_path().ok()));
        });
        Box::pin(async move { rx.await.ok().flatten() })
    }

    fn pick_file(&self, title: Option<String>, extensions: Vec<String>) -> resume::api::desktop_api::Pick {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let mut d = self.0.dialog().file();
        if let Some(t) = title {
            d = d.set_title(t);
        }
        if !extensions.is_empty() {
            let exts: Vec<&str> = extensions.iter().map(String::as_str).collect();
            d = d.add_filter("Files", &exts);
        }
        d.pick_file(move |p| {
            let _ = tx.send(p.and_then(|p| p.into_path().ok()));
        });
        Box::pin(async move { rx.await.ok().flatten() })
    }

    fn autostart(&self) -> anyhow::Result<bool> {
        self.0.autolaunch().is_enabled().map_err(|e| anyhow::anyhow!("{e}"))
    }

    fn set_autostart(&self, on: bool) -> anyhow::Result<bool> {
        let al = self.0.autolaunch();
        if on {
            al.enable().map_err(|e| anyhow::anyhow!("{e}"))?;
        } else {
            al.disable().map_err(|e| anyhow::anyhow!("{e}"))?;
        }
        eprintln!("Bullmastiff: Open at login {}", if on { "on" } else { "off" });
        al.is_enabled().map_err(|e| anyhow::anyhow!("{e}"))
    }
}

/// Restart the server onto a staged pre-update backup (Settings → Restore): stop it, start it
/// again (the open applies the restore), and load the new session in the window.
async fn restart_server(app: AppHandle) {
    let shell = app.state::<Shell>();
    let old = shell.server.lock().await.take();
    if let Some(srv) = old {
        let r = srv.shutdown().await;
        eprintln!("Bullmastiff: stopped for a restore in {:.1}s", r.elapsed.as_secs_f32());
    }
    *lock(&shell.origin) = None;
    start_server(app.clone()).await;
    let url = match &*shell.boot.borrow() {
        BootState::Ready { url } => Some(url.clone()),
        _ => None,
    };
    if let (Some(w), Some(url)) = (app.get_webview_window(MAIN_WINDOW), url.and_then(|u| url::Url::parse(&u).ok())) {
        let _ = w.navigate(url);
    } else if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        // The start failed: the boot page shows the reason with Retry and Open logs.
        if let Ok(boot) = url::Url::parse("tauri://localhost/index.html") {
            let _ = w.navigate(boot);
        }
    }
}

/// Quit, asking first while an application is being filled (D5 step 1).
fn request_quit(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let shell = app.state::<Shell>();
        let active = shell.server.lock().await.as_ref().is_some_and(RunningServer::apply_active);
        if !quit::needs_confirm(active) {
            graceful_exit(app.clone()).await;
            return;
        }
        show_main(&app);
        let then = app.clone();
        app.dialog()
            .message(quit::CONFIRM_MESSAGE)
            .title(quit::CONFIRM_TITLE)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(quit::CONFIRM_OK.into(), quit::CONFIRM_CANCEL.into()))
            .show(move |ok| {
                if ok {
                    tauri::async_runtime::spawn(graceful_exit(then));
                }
            });
    });
}

/// D5 steps 2-7: stop the server, its pollers and the auto-apply browser, checkpoint the WAL,
/// then exit. The server enforces the 5 s limit.
async fn graceful_exit(app: AppHandle) {
    shutdown_server(&app).await;
    app.exit(0);
}

async fn shutdown_server(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if shell.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let srv = shell.server.lock().await.take();
    if let Some(srv) = srv {
        let r = srv.shutdown().await;
        eprintln!(
            "Bullmastiff: stopped in {:.1}s (pollers {}, browser closed {}, WAL truncated {}{})",
            r.elapsed.as_secs_f32(),
            r.pollers_stopped,
            r.apply_closed,
            r.wal_truncated,
            if r.timed_out { ", timed out" } else { "" }
        );
    }
}

/// Check for an update on launch, when the build has a real updater key (D9).
async fn check_for_update(app: AppHandle, manual: bool) {
    use tauri_plugin_updater::UpdaterExt;
    let key = app.config().plugins.0.get("updater").and_then(|u| u.get("pubkey")).and_then(|k| k.as_str()).unwrap_or("");
    if key.is_empty() || key == UPDATER_KEY_PLACEHOLDER {
        eprintln!("Bullmastiff: updates are not set up in this build (no updater key)");
        if manual {
            info(&app, "Updates aren't set up", "This build can't check for updates.");
        }
        return;
    }
    let update = match app.updater().map_err(anyhow::Error::from) {
        Ok(u) => u.check().await.map_err(anyhow::Error::from),
        Err(e) => Err(e),
    };
    let update = match update {
        Ok(Some(u)) => u,
        Ok(None) => {
            if manual {
                info(&app, "You're up to date", &format!("Bullmastiff {} is the newest version.", app.package_info().version));
            }
            return;
        }
        Err(e) => {
            eprintln!("Bullmastiff: the update check failed: {e:#}");
            if manual {
                info(&app, "Couldn't check for updates", &format!("{e:#}"));
            }
            return;
        }
    };
    let version = update.version.clone();
    let then = app.clone();
    app.dialog()
        .message(format!("Bullmastiff {version} is ready. Restart to update; a backup of your data is made first."))
        .title("Update ready")
        .buttons(MessageDialogButtons::OkCancelCustom("Restart now".into(), "Later".into()))
        .show(move |ok| {
            if !ok {
                return;
            }
            tauri::async_runtime::spawn(async move {
                let busy = then.state::<Shell>().server.lock().await.as_ref().is_some_and(RunningServer::apply_active);
                if busy {
                    info(&then, "Update waits", "An application is being filled. Restart after it is sent or cancelled.");
                    return;
                }
                if let Err(e) = update.download_and_install(|_, _| {}, || {}).await {
                    info(&then, "Couldn't update", &format!("{e:#}"));
                    return;
                }
                shutdown_server(&then).await;
                then.restart();
            });
        });
}

/// A file name not yet taken in `dir` ("report.pdf", "report (1).pdf", ...).
pub fn unique_in(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("download");
    let ext = p.extension().and_then(|s| s.to_str()).map(|e| format!(".{e}")).unwrap_or_default();
    (1..10_000).map(|i| dir.join(format!("{stem} ({i}){ext}"))).find(|c| !c.exists()).unwrap_or(candidate)
}

/// An app opened from Finder gets a bare PATH; add the usual install folders so the user's
/// `claude`, Homebrew's `pdftotext` and the like are found (the bundled tectonic comes first anyway).
fn extend_path() {
    let mut paths: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    for d in resume::core::tools::well_known_dirs() {
        if !paths.contains(&d) {
            paths.push(d);
        }
    }
    if let Ok(joined) = std::env::join_paths(paths) {
        std::env::set_var("PATH", joined);
    }
}

/// The app.
pub fn run() {
    resume::core::release::mark_shipped();
    extend_path();
    let app = tauri::Builder::default()
        // First: a second launch focuses this one and exits.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_main(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // Open at login (off by default): a LaunchAgent that starts the app hidden in the menu bar.
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec![autostart::HIDDEN_ARG])))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![get_server_url, retry_start, open_logs])
        .setup(|app| {
            let app_data = app.path().app_data_dir()?;
            let os_logs = app.path().app_log_dir()?;
            let override_ = std::env::var_os(dirs::DATA_DIR_ENV);
            let data_dir = dirs::data_dir(override_.clone(), &app_data);
            let logs_dir = dirs::logs_dir(override_, &app_data, &os_logs);
            // D11: daily logs (7 kept) and a redacted crash file on a panic, in the logs folder.
            resume::core::crash::redirect_stderr(&logs_dir);
            resume::core::crash::set_logs_dir(Some(logs_dir.clone()));
            resume::core::crash::install_panic_hook(&logs_dir);
            let hidden = autostart::launched_hidden(std::env::args());
            eprintln!("Bullmastiff {} starting (data: {})", app.package_info().version, data_dir.display());
            let (boot_tx, _) = watch::channel(BootState::Starting);
            let origin: Arc<Mutex<Option<String>>> = Arc::default();
            app.manage(Shell {
                boot: boot_tx,
                server: tokio::sync::Mutex::new(None),
                origin: origin.clone(),
                data_dir,
                logs_dir,
                quitting: AtomicBool::new(false),
                starting: AtomicBool::new(false),
                pause_item: Mutex::new(None),
                wake: Mutex::new(None),
                wake_gate: Mutex::new(wake::WakeGate::new(WAKE_GAP)),
            });
            // The HUD's native bridge, the restart after a restore, and reply notifications.
            resume::api::desktop_api::set_bridge(Some(Arc::new(Bridge(app.handle().clone()))));
            let restart_app = app.handle().clone();
            resume::api::desktop_api::set_restart_hook(Some(Arc::new(move || {
                tauri::async_runtime::spawn(restart_server(restart_app.clone()));
            })));
            let notify_app = app.handle().clone();
            resume::scheduler::notify::set_native_sink(Some(Arc::new(move |n: resume::scheduler::notify::Native| notify(&notify_app, &n.title, &n.body))));

            // The window: the boot page first; the navigation policy keeps it on our origin.
            let builder = WebviewWindowBuilder::new(app.handle(), MAIN_WINDOW, WebviewUrl::App("index.html".into()))
                .title("Bullmastiff")
                .inner_size(1280.0, 860.0)
                .min_inner_size(900.0, 600.0)
                // A login launch stays in the menu bar.
                .visible(!hidden);
            let window = guard_webview(builder, app.handle(), &origin).build()?;

            // Closing hides to the menu bar; the pollers keep running (D4).
            #[cfg(target_os = "macos")]
            if hidden {
                let _ = app.handle().set_activation_policy(tauri::ActivationPolicy::Accessory);
            }
            let w = window.clone();
            window.on_window_event(move |e| {
                if let WindowEvent::CloseRequested { api, .. } = e {
                    api.prevent_close();
                    let _ = w.hide();
                    #[cfg(target_os = "macos")]
                    let _ = w.app_handle().set_activation_policy(tauri::ActivationPolicy::Accessory);
                    // Once per data folder: say the app is still running.
                    let app = w.app_handle();
                    if notices::take_first_hide(&app.state::<Shell>().data_dir) {
                        notify(app, notices::FIRST_HIDE_TITLE, notices::FIRST_HIDE_BODY);
                    }
                }
            });

            // The menu-bar icon.
            let items = tray::ITEMS.iter().map(|(id, label)| MenuItem::with_id(app, *id, *label, true, None::<&str>)).collect::<tauri::Result<Vec<_>>>()?;
            let sep = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let entries: Vec<MenuItemKind<tauri::Wry>> = vec![
                MenuItemKind::MenuItem(items[0].clone()),
                MenuItemKind::MenuItem(items[1].clone()),
                MenuItemKind::MenuItem(items[2].clone()),
                MenuItemKind::Predefined(sep),
                MenuItemKind::MenuItem(items[3].clone()),
                MenuItemKind::MenuItem(items[4].clone()),
                MenuItemKind::MenuItem(items[5].clone()),
                MenuItemKind::Predefined(sep2),
                MenuItemKind::MenuItem(items[6].clone()),
            ];
            let refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> = entries.iter().map(|e| e as &dyn tauri::menu::IsMenuItem<tauri::Wry>).collect();
            let menu = Menu::with_items(app, &refs)?;
            *lock(&app.state::<Shell>().pause_item) = Some(items[2].clone());
            let mut tray_icon = TrayIconBuilder::with_id("main").tooltip(tray::TOOLTIP).menu(&menu).show_menu_on_left_click(true).on_menu_event(|app, ev| {
                tray::dispatch(ev.id().as_ref(), &Actions(app.clone()));
            });
            if let Some(icon) = app.default_window_icon() {
                tray_icon = tray_icon.icon(icon.clone());
            }
            tray_icon.build(app)?;

            // BULLMASTIFF_ON_TOP=1 keeps the window above others (screenshots and demos): macOS
            // stops painting a web view whose window is covered.
            if std::env::var("BULLMASTIFF_ON_TOP").is_ok_and(|v| v == "1") {
                let _ = window.set_always_on_top(true);
            }
            quit_on_signals(app.handle().clone());
            // 6.3: one quiet inbox check after the Mac wakes from sleep.
            let wake_app = app.handle().clone();
            let observer = wake::observe(move || {
                let due = lock(&wake_app.state::<Shell>().wake_gate).on_wake(std::time::Instant::now());
                if due {
                    check_after_wake(&wake_app);
                }
            });
            *lock(&app.state::<Shell>().wake) = Some(observer);
            tauri::async_runtime::spawn(start_server(app.handle().clone()));
            tauri::async_runtime::spawn(check_for_update(app.handle().clone(), false));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building the Bullmastiff app");

    app.run(|app, event| match event {
        // An exit request we can still cancel: the graceful quit (with its confirm), unless it ran.
        RunEvent::ExitRequested { api, .. } => {
            if !app.state::<Shell>().quitting.load(Ordering::SeqCst) {
                api.prevent_exit();
                request_quit(app);
            }
        }
        // Cmd-Q, the Dock's Quit, an AppleEvent quit or logout end the loop without asking first:
        // still stop the server cleanly (the 5 s limit applies) before the process goes.
        RunEvent::Exit => {
            if !app.state::<Shell>().quitting.load(Ordering::SeqCst) {
                tauri::async_runtime::block_on(shutdown_server(app));
            }
        }
        #[cfg(target_os = "macos")]
        RunEvent::Reopen { .. } => show_main(app),
        _ => {}
    });
}

/// SIGTERM (`kill`, launchd at logout) and SIGINT run the graceful quit instead of dying mid-write.
fn quit_on_signals(app: AppHandle) {
    #[cfg(unix)]
    tauri::async_runtime::spawn(async move {
        use tokio::signal::unix::{signal, SignalKind};
        let (Ok(mut term), Ok(mut int)) = (signal(SignalKind::terminate()), signal(SignalKind::interrupt())) else { return };
        tokio::select! {
            _ = term.recv() => {}
            _ = int.recv() => {}
        }
        eprintln!("Bullmastiff: quit signal received");
        graceful_exit(app).await;
    });
}

type Origin = Arc<Mutex<Option<String>>>;

/// The navigation, new-window and download rules every app window gets (D2).
fn guard_webview<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    app: &AppHandle,
    origin: &Origin,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    let (nav_app, nav_origin) = (app.clone(), origin.clone());
    let (win_app, win_origin) = (app.clone(), origin.clone());
    builder
        .on_navigation(move |url| match policy::navigation(url, lock(&nav_origin).as_deref()) {
            Nav::Allow => true,
            Nav::OpenExternally => {
                let _ = nav_app.opener().open_url(url.as_str(), None::<&str>);
                false
            }
            Nav::Block => false,
        })
        .on_new_window(move |url, _features| {
            match policy::new_window(&url, lock(&win_origin).as_deref()) {
                policy::NewWindow::Viewer => open_viewer(&win_app, &win_origin, url),
                policy::NewWindow::OpenExternally => {
                    let _ = win_app.opener().open_url(url.as_str(), None::<&str>);
                }
                policy::NewWindow::Block => {}
            }
            tauri::webview::NewWindowResponse::Deny
        })
        .on_download(|webview, event| {
            match event {
                DownloadEvent::Requested { destination, .. } => {
                    // Into ~/Downloads under a name that doesn't overwrite anything.
                    if let (Some(dl), Some(name)) = (downloads_dir(), destination.file_name().and_then(|n| n.to_str()).map(str::to_string)) {
                        *destination = unique_in(&dl, &name);
                    }
                }
                DownloadEvent::Finished { path: Some(p), success: true, .. } => {
                    eprintln!("Bullmastiff: saved {}", p.display());
                    notify(webview.app_handle(), "Download finished", &notices::saved_body(&p));
                }
                _ => {}
            }
            true
        })
}

/// One of our pages "in a new tab" (a PDF, a screenshot): its own window on the same origin, which
/// shares the session cookie and the same rules.
fn open_viewer(app: &AppHandle, origin: &Origin, url: url::Url) {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let label = format!("viewer-{}", NEXT.fetch_add(1, Ordering::SeqCst));
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url)).title("Bullmastiff").inner_size(960.0, 900.0);
    if let Err(e) = guard_webview(builder, app, origin).build() {
        eprintln!("Bullmastiff: couldn't open a viewer window: {e}");
    }
}

/// `~/Downloads`.
fn downloads_dir() -> Option<PathBuf> {
    std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Downloads")).filter(|d| d.is_dir())
}
