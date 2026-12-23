//! Where the desktop app keeps its data and logs.
//!
//! The data folder is the OS app-data dir (`~/Library/Application Support/<bundle id>` on
//! macOS), never a source checkout's `data/`. `BULLMASTIFF_DATA_DIR` (absolute) overrides it, for
//! tests and for trying the app on a throwaway folder; logs then go to `<override>/logs`.
// TODO(desktop-core-portable): replace with the shared AppDirs (flag > env > OS dirs).

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// The override variable.
pub const DATA_DIR_ENV: &str = "BULLMASTIFF_DATA_DIR";

fn absolute(o: Option<OsString>) -> Option<PathBuf> {
    o.map(PathBuf::from).filter(|p| !p.as_os_str().is_empty() && p.is_absolute())
}

/// The data folder: an absolute override, else the app-data dir.
pub fn data_dir(override_: Option<OsString>, app_data: &Path) -> PathBuf {
    absolute(override_).unwrap_or_else(|| app_data.to_path_buf())
}

/// The logs folder: `<override>/logs` with an override, else the OS logs dir
/// (`~/Library/Logs/<bundle id>`).
pub fn logs_dir(override_: Option<OsString>, _app_data: &Path, os_logs: &Path) -> PathBuf {
    absolute(override_).map(|p| p.join("logs")).unwrap_or_else(|| os_logs.to_path_buf())
}
