//! Where data, cache, logs, output and jobs live (desktop-core-portable D1).
//!
//! One resolver, in this order:
//! 1. `--data-dir <p>` (and `--workspace <p>`, its test and dev alias);
//! 2. `RESUME_DATA_DIR`;
//! 3. a source checkout: today's layout (`data/`, `output/`, `jobs/` beside each other).
//!    - Any build (debug or release) whose executable sits in `<checkout>/target/` uses that
//!      checkout when its `data/` already exists, so `./target/release/resume serve` run from the
//!      checkout keeps the owner's data. A release binary copied or installed elsewhere is never
//!      inside a checkout's `target/`.
//!    - A debug build also uses its compile-time crate dir, even before `data/` exists (a fresh
//!      clone's `cargo run` creates it, as it always did, and dev runs and tests never write the
//!      OS dirs). This check is compiled out of release builds, so a shipped binary can never find
//!      the builder's checkout by its compile-time path;
//! 4. the OS per-user dirs under [`APP_ID`].
//!
//! The environment, the executable's path and the platform are injected ([`Probe`]), so the
//! order is unit-tested without touching the process environment.

use anyhow::{bail, Result};
use std::path::{Path, PathBuf};

/// The app identifier for the OS dirs (macOS bundle id style).
pub const APP_ID: &str = "com.bullmastiff.resume-hud";
/// The folder name on Linux and Windows, where dirs are not reverse-DNS.
const APP_NAME: &str = "resume-hud";
/// The env var that picks the data folder (step 2).
pub const DATA_DIR_ENV: &str = "RESUME_DATA_DIR";
/// The auto-apply browser profile's folder name.
const APPLY_BROWSER: &str = "apply-browser";

/// Which step chose the dirs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DirSource {
    /// `--data-dir` or `--workspace`.
    Flag,
    /// `RESUME_DATA_DIR`.
    Env,
    /// A source checkout's existing `data/` (any build profile; see the module docs).
    DevCheckout,
    /// The OS per-user dirs.
    Os,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Platform {
    MacOs,
    Windows,
    Linux,
}

impl Platform {
    pub fn current() -> Platform {
        if cfg!(target_os = "macos") {
            Platform::MacOs
        } else if cfg!(windows) {
            Platform::Windows
        } else {
            Platform::Linux
        }
    }
}

/// What the resolver may look at.
pub struct Probe<'a> {
    /// The environment (`std::env::var` in a real run).
    pub env: &'a dyn Fn(&str) -> Option<String>,
    /// The running executable.
    pub exe: Option<PathBuf>,
    /// The compile-time crate dir: [`dev_manifest_dir`] (None in a release build).
    pub manifest: Option<PathBuf>,
    pub platform: Platform,
}

/// The resolved folders. Nothing is created here: callers create what they write.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppDirs {
    pub data: PathBuf,
    pub cache: PathBuf,
    pub logs: PathBuf,
    pub output: PathBuf,
    pub jobs: PathBuf,
    pub source: DirSource,
    /// The checkout's root, for [`DirSource::DevCheckout`].
    root: Option<PathBuf>,
}

/// The compile-time crate dir in a debug build; None in a release build.
pub fn dev_manifest_dir() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    {
        Some(PathBuf::from(env!("CARGO_MANIFEST_DIR")))
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}

/// Is `dir` the root of this project's source checkout (its `Cargo.toml` names the `resume`
/// package)?
fn is_checkout(dir: &Path) -> bool {
    std::fs::read_to_string(dir.join("Cargo.toml")).is_ok_and(|t| {
        let mut in_package = false;
        t.lines().map(str::trim).any(|l| {
            if l.starts_with('[') {
                in_package = l == "[package]";
                return false;
            }
            in_package && l.replace(' ', "") == "name=\"resume\""
        })
    })
}

/// The checkout an executable was built in: `<root>/target/[<triple>/]<profile>/<exe>`, when
/// `<root>` is this project's checkout and already has `data/`. A symlink is followed when its own path is not in a checkout: on
/// macOS `current_exe()` returns the link a binary was started through (`~/bin/resume`).
pub fn checkout_for_exe(exe: &Path) -> Option<PathBuf> {
    // The path as given first, so a plain run reports the checkout as it was spelled.
    checkout_beside(exe).or_else(|| checkout_beside(&exe.canonicalize().ok()?))
}

fn checkout_beside(exe: &Path) -> Option<PathBuf> {
    // The build dir is at most two levels above the executable's folder.
    let target = exe.ancestors().skip(2).take(2).find(|a| a.file_name().is_some_and(|n| n == "target"))?;
    let root = target.parent()?;
    (root.join("data").is_dir() && is_checkout(root)).then(|| root.to_path_buf())
}

impl AppDirs {
    /// Resolve for this process: the real env, executable, crate dir (debug only) and platform.
    pub fn resolve(flag: Option<&Path>, env: &dyn Fn(&str) -> Option<String>) -> Result<AppDirs> {
        let probe = Probe { env, exe: std::env::current_exe().ok(), manifest: dev_manifest_dir(), platform: Platform::current() };
        AppDirs::resolve_with(flag, &probe)
    }

    /// Resolve with everything injected (the unit tests).
    pub fn resolve_with(flag: Option<&Path>, probe: &Probe) -> Result<AppDirs> {
        if let Some(p) = flag {
            return Ok(AppDirs::in_dir(&absolute(p), DirSource::Flag));
        }
        if let Some(p) = (probe.env)(DATA_DIR_ENV).filter(|v| !v.trim().is_empty()) {
            return Ok(AppDirs::in_dir(&absolute(Path::new(p.trim())), DirSource::Env));
        }
        let from_exe = probe.exe.as_deref().and_then(checkout_for_exe);
        let from_manifest = || probe.manifest.as_deref().filter(|m| is_checkout(m)).map(Path::to_path_buf);
        if let Some(root) = from_exe.or_else(from_manifest) {
            return Ok(AppDirs::checkout(&root));
        }
        AppDirs::os(probe)
    }

    /// Everything inside one folder (`--data-dir`, `RESUME_DATA_DIR`, `--workspace`).
    pub fn in_dir(p: &Path, source: DirSource) -> AppDirs {
        AppDirs {
            data: p.to_path_buf(),
            cache: p.join("cache"),
            logs: p.join("logs"),
            output: p.join("output"),
            jobs: p.join("jobs"),
            source,
            root: None,
        }
    }

    /// Today's checkout layout. Cache and logs go in the build dir, so `data/` gets nothing new.
    fn checkout(root: &Path) -> AppDirs {
        let app = root.join("target").join("app");
        AppDirs {
            data: root.join("data"),
            cache: app.join("cache"),
            logs: app.join("logs"),
            output: root.join("output"),
            jobs: root.join("jobs"),
            source: DirSource::DevCheckout,
            root: Some(root.to_path_buf()),
        }
    }

    fn os(probe: &Probe) -> Result<AppDirs> {
        let var = |k: &str| (probe.env)(k).filter(|v| !v.trim().is_empty()).map(PathBuf::from);
        let home_var = if probe.platform == Platform::Windows { "USERPROFILE" } else { "HOME" };
        let Some(home) = var(home_var) else {
            bail!("could not find your home folder ({home_var} is not set). Choose a data folder with --data-dir or {DATA_DIR_ENV}.");
        };
        let documents = home.join("Documents").join("Bullmastiff");
        let (data, cache, logs) = match probe.platform {
            Platform::MacOs => {
                let lib = home.join("Library");
                (lib.join("Application Support").join(APP_ID), lib.join("Caches").join(APP_ID), lib.join("Logs").join(APP_ID))
            }
            Platform::Linux => (
                var("XDG_DATA_HOME").unwrap_or_else(|| home.join(".local/share")).join(APP_NAME),
                var("XDG_CACHE_HOME").unwrap_or_else(|| home.join(".cache")).join(APP_NAME),
                var("XDG_STATE_HOME").unwrap_or_else(|| home.join(".local/state")).join(APP_NAME).join("logs"),
            ),
            Platform::Windows => {
                let roaming = var("APPDATA").unwrap_or_else(|| home.join("AppData").join("Roaming"));
                let local = var("LOCALAPPDATA").unwrap_or_else(|| home.join("AppData").join("Local"));
                let base = |b: PathBuf| b.join("Bullmastiff").join(APP_NAME);
                (base(roaming).join("data"), base(local.clone()).join("cache"), base(local).join("logs"))
            }
        };
        Ok(AppDirs { jobs: data.join("jobs"), data, cache, logs, output: documents, source: DirSource::Os, root: None })
    }

    /// The source checkout these dirs came from ([`DirSource::DevCheckout`]).
    pub fn checkout_root(&self) -> Option<&Path> {
        self.root.as_deref()
    }

    /// Where relative command-line paths resolve: the checkout's root, else the working directory.
    pub fn base(&self) -> PathBuf {
        self.root.clone().unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| self.data.clone()))
    }

    /// The auto-apply browser profile: under cache, which backups and sync leave out. A folder that
    /// already has the old `<data>/apply-browser` keeps it, so its sign-ins are not lost.
    pub fn apply_browser(&self) -> PathBuf {
        let legacy = self.data.join(APPLY_BROWSER);
        if legacy.is_dir() {
            legacy
        } else {
            self.cache.join(APPLY_BROWSER)
        }
    }
}

fn absolute(p: &Path) -> PathBuf {
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        std::env::current_dir().map(|c| c.join(p)).unwrap_or_else(|_| p.to_path_buf())
    }
}
