//! desktop-core-portable 2.1 (design D1): one resolver decides where data, cache, logs, output and
//! jobs live. The order is `--data-dir`, then `RESUME_DATA_DIR`, then a source checkout that
//! already has `data/`, then the OS per-user dirs under `com.bullmastiff.resume-hud`.
//!
//! The environment, the executable's path, the crate dir and the platform are injected, so nothing
//! here reads or writes the real process environment or the user's home.

use resume::dirs::{checkout_for_exe, AppDirs, DirSource, Platform, Probe, APP_ID};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

fn env_of(pairs: &[(&str, &str)]) -> impl Fn(&str) -> Option<String> {
    let m: HashMap<String, String> = pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    move |k: &str| m.get(k).cloned()
}

/// A fake source checkout: `Cargo.toml` for the `resume` package, `target/release/resume`, and
/// (when asked) an existing `data/`.
fn checkout(with_data: bool) -> (tempfile::TempDir, PathBuf, PathBuf) {
    let d = tempfile::tempdir().unwrap();
    let root = d.path().join("resume");
    std::fs::create_dir_all(root.join("target/release")).unwrap();
    std::fs::write(root.join("Cargo.toml"), "[package]\nname = \"resume\"\nversion = \"0.1.0\"\n").unwrap();
    let exe = root.join("target/release/resume");
    std::fs::write(&exe, b"").unwrap();
    if with_data {
        std::fs::create_dir_all(root.join("data")).unwrap();
    }
    (d, root, exe)
}

fn probe<'a>(env: &'a dyn Fn(&str) -> Option<String>, exe: Option<PathBuf>, manifest: Option<PathBuf>, platform: Platform) -> Probe<'a> {
    Probe { env, exe, manifest, platform }
}

#[test]
fn the_flag_beats_the_env() {
    let env = env_of(&[("RESUME_DATA_DIR", "/tmp/from-env"), ("HOME", "/Users/jordan")]);
    let (_d, _root, exe) = checkout(true);
    let dirs = AppDirs::resolve_with(Some(Path::new("/tmp/a")), &probe(&env, Some(exe), None, Platform::MacOs)).unwrap();
    assert_eq!(dirs.source, DirSource::Flag);
    assert_eq!(dirs.data, PathBuf::from("/tmp/a"));
    // Self-contained: tests stay inside the folder they were given.
    assert_eq!(dirs.cache, PathBuf::from("/tmp/a/cache"));
    assert_eq!(dirs.logs, PathBuf::from("/tmp/a/logs"));
    assert_eq!(dirs.output, PathBuf::from("/tmp/a/output"));
    assert_eq!(dirs.jobs, PathBuf::from("/tmp/a/jobs"));
}

#[test]
fn the_env_beats_a_checkout() {
    let env = env_of(&[("RESUME_DATA_DIR", "/tmp/from-env"), ("HOME", "/Users/jordan")]);
    let (_d, root, exe) = checkout(true);
    let dirs = AppDirs::resolve_with(None, &probe(&env, Some(exe), Some(root), Platform::MacOs)).unwrap();
    assert_eq!(dirs.source, DirSource::Env);
    assert_eq!(dirs.data, PathBuf::from("/tmp/from-env"));
    assert_eq!(dirs.output, PathBuf::from("/tmp/from-env/output"));
}

#[test]
fn an_empty_env_var_is_ignored() {
    let env = env_of(&[("RESUME_DATA_DIR", "  "), ("HOME", "/Users/jordan")]);
    let dirs = AppDirs::resolve_with(None, &probe(&env, None, None, Platform::MacOs)).unwrap();
    assert_eq!(dirs.source, DirSource::Os);
}

#[test]
fn a_checkout_with_data_beats_the_os_dirs_whatever_the_build() {
    // The owner's workflow: `./target/release/resume serve` from the checkout keeps using data/.
    // The step is found through the executable's own path, so it is the same in debug and release.
    let env = env_of(&[("HOME", "/Users/jordan")]);
    let (_d, root, exe) = checkout(true);
    let dirs = AppDirs::resolve_with(None, &probe(&env, Some(exe), None, Platform::MacOs)).unwrap();
    assert_eq!(dirs.source, DirSource::DevCheckout);
    assert_eq!(dirs.data, root.join("data"));
    assert_eq!(dirs.output, root.join("output"), "today's layout: output/ beside data/");
    assert_eq!(dirs.jobs, root.join("jobs"), "today's layout: jobs/ beside data/");
    assert_eq!(dirs.checkout_root(), Some(root.as_path()));
    assert!(dirs.cache.starts_with(root.join("target")), "cache stays in the build dir, out of data/: {}", dirs.cache.display());
}

#[test]
fn the_debug_build_dir_also_counts_as_a_checkout() {
    let (_d, root, _) = checkout(true);
    let exe = root.join("target/debug/resume");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    assert_eq!(checkout_for_exe(&exe), Some(root.clone()));
    // A cross-compiled build sits one level deeper.
    let exe = root.join("target/aarch64-apple-darwin/release/resume");
    assert_eq!(checkout_for_exe(&exe), Some(root));
}

#[test]
fn a_checkout_without_data_falls_through_to_the_os_dirs() {
    let env = env_of(&[("HOME", "/Users/jordan")]);
    let (_d, _root, exe) = checkout(false);
    let dirs = AppDirs::resolve_with(None, &probe(&env, Some(exe), None, Platform::MacOs)).unwrap();
    assert_eq!(dirs.source, DirSource::Os);
}

#[test]
fn another_projects_target_dir_is_not_a_checkout() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path().join("other");
    std::fs::create_dir_all(root.join("target/release")).unwrap();
    std::fs::create_dir_all(root.join("data")).unwrap();
    std::fs::write(root.join("Cargo.toml"), "[package]\nname = \"something-else\"\n").unwrap();
    assert_eq!(checkout_for_exe(&root.join("target/release/resume")), None);
    // An installed app is never a checkout.
    assert_eq!(checkout_for_exe(Path::new("/Applications/Bullmastiff.app/Contents/MacOS/resume")), None);
}

#[test]
fn the_crate_dir_step_is_used_even_before_data_exists() {
    // A debug build's own checkout (`cargo run` in a fresh clone creates data/ as it always did),
    // so dev runs and tests never write the OS dirs. Release builds have no such step.
    let env = env_of(&[("HOME", "/Users/jordan")]);
    let (_d, root, _) = checkout(true);
    let dirs = AppDirs::resolve_with(None, &probe(&env, None, Some(root.clone()), Platform::MacOs)).unwrap();
    assert_eq!(dirs.source, DirSource::DevCheckout);
    assert_eq!(dirs.data, root.join("data"));
    let (_d2, bare, _) = checkout(false);
    let dirs = AppDirs::resolve_with(None, &probe(&env, None, Some(bare.clone()), Platform::MacOs)).unwrap();
    assert_eq!(dirs.source, DirSource::DevCheckout);
    assert_eq!(dirs.data, bare.join("data"));
    // A crate dir that is not this project's checkout is ignored.
    let other = tempfile::tempdir().unwrap();
    let dirs = AppDirs::resolve_with(None, &probe(&env, None, Some(other.path().to_path_buf()), Platform::MacOs)).unwrap();
    assert_eq!(dirs.source, DirSource::Os);
}

/// The crate-dir step is compiled out of a release build: a shipped binary can never find the
/// builder's checkout by its compile-time path.
#[cfg(not(debug_assertions))]
#[test]
fn a_release_build_has_no_crate_dir_step() {
    assert_eq!(resume::dirs::dev_manifest_dir(), None);
}

#[cfg(debug_assertions)]
#[test]
fn a_debug_build_knows_its_crate_dir() {
    assert_eq!(resume::dirs::dev_manifest_dir(), Some(PathBuf::from(env!("CARGO_MANIFEST_DIR"))));
}

#[test]
fn the_os_dirs_on_macos_use_the_app_id() {
    assert_eq!(APP_ID, "com.bullmastiff.resume-hud");
    let env = env_of(&[("HOME", "/Users/jordan")]);
    let dirs = AppDirs::resolve_with(None, &probe(&env, None, None, Platform::MacOs)).unwrap();
    assert_eq!(dirs.source, DirSource::Os);
    assert_eq!(dirs.data, PathBuf::from("/Users/jordan/Library/Application Support/com.bullmastiff.resume-hud"));
    assert_eq!(dirs.cache, PathBuf::from("/Users/jordan/Library/Caches/com.bullmastiff.resume-hud"));
    assert_eq!(dirs.logs, PathBuf::from("/Users/jordan/Library/Logs/com.bullmastiff.resume-hud"));
    assert_eq!(dirs.output, PathBuf::from("/Users/jordan/Documents/Bullmastiff"));
    assert_eq!(dirs.jobs, dirs.data.join("jobs"), "jobs/ moves under data");
    assert_eq!(dirs.checkout_root(), None);
}

#[test]
fn the_os_dirs_on_linux_follow_xdg() {
    let env = env_of(&[("HOME", "/home/jordan"), ("XDG_DATA_HOME", "/home/jordan/.xdg-data")]);
    let dirs = AppDirs::resolve_with(None, &probe(&env, None, None, Platform::Linux)).unwrap();
    assert_eq!(dirs.data, PathBuf::from("/home/jordan/.xdg-data/resume-hud"));
    assert_eq!(dirs.cache, PathBuf::from("/home/jordan/.cache/resume-hud"));
    assert_eq!(dirs.logs, PathBuf::from("/home/jordan/.local/state/resume-hud/logs"));
}

#[test]
fn no_home_is_an_error_not_a_guess() {
    let env = env_of(&[]);
    let err = AppDirs::resolve_with(None, &probe(&env, None, None, Platform::MacOs)).unwrap_err();
    assert!(format!("{err:#}").contains("--data-dir"), "the error says how to choose a folder: {err:#}");
}

#[test]
fn the_apply_browser_profile_lives_under_cache() {
    let d = tempfile::tempdir().unwrap();
    let env = env_of(&[]);
    let dirs = AppDirs::resolve_with(Some(d.path()), &probe(&env, None, None, Platform::MacOs)).unwrap();
    assert_eq!(dirs.apply_browser(), d.path().join("cache/apply-browser"));
    // A folder that already has the old profile keeps it (its sign-ins live there).
    std::fs::create_dir_all(d.path().join("apply-browser")).unwrap();
    assert_eq!(dirs.apply_browser(), d.path().join("apply-browser"));
}

#[test]
fn a_relative_flag_is_made_absolute() {
    let env = env_of(&[]);
    let dirs = AppDirs::resolve_with(Some(Path::new("some/ws")), &probe(&env, None, None, Platform::MacOs)).unwrap();
    assert!(dirs.data.is_absolute(), "{}", dirs.data.display());
    assert!(dirs.data.ends_with("some/ws"));
}

/// Review fix: `current_exe()` on macOS returns the symlink a binary was started through. A link
/// outside the checkout (`~/bin/resume`, an MCP registration) still finds the checkout it points at.
#[cfg(unix)]
#[test]
fn a_symlink_to_a_checkout_binary_finds_that_checkout() {
    let (_d, root, exe) = checkout(true);
    let away = tempfile::tempdir().unwrap();
    let link = away.path().join("resume");
    std::os::unix::fs::symlink(&exe, &link).unwrap();
    let found = checkout_for_exe(&link).expect("the checkout behind the link");
    assert_eq!(found.canonicalize().unwrap(), root.canonicalize().unwrap());
}
