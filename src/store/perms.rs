//! Private data files (desktop-security-hardening D2).
//!
//! On Unix the data folder, `output/`, `profile.backups/` and `backups/` are 0700 and every file
//! the app writes there is 0600. [`set_private_umask`] makes new files private for the whole
//! process (SQLite's database, WAL and SHM files, the engine's children); [`harden_permissions`]
//! tightens an older install in place on start. Nothing is ever deleted, and symlinks are never
//! followed out of the data folder. On Windows these are no-ops: `%LOCALAPPDATA%` ACLs apply.

use std::io;
use std::path::Path;

/// Folders inside the data folder whose files are tightened too (depth 2).
const PRIVATE_SUBDIRS: &[&str] = &["profile.backups", "backups", "output", "sources"];

/// `create_dir_all`, with every folder it creates made 0700.
pub fn create_private_dir_all(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)
    }
    #[cfg(not(unix))]
    {
        std::fs::create_dir_all(dir)
    }
}

/// Make one file the app wrote 0600 (owner read/write only).
pub fn make_private(file: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o600))
    }
    #[cfg(not(unix))]
    {
        let _ = file;
        Ok(())
    }
}

/// Set the process umask to 077, so every file and folder created from here on (by this process
/// and the programs it starts) is private. Process-wide on purpose: a umask set "around" a write
/// would race with other threads. Returns the previous mask.
pub fn set_private_umask() -> u32 {
    #[cfg(unix)]
    {
        // SAFETY: umask only swaps the process's file-creation mask; it cannot fail.
        (unsafe { libc::umask(0o077) }) as u32
    }
    #[cfg(not(unix))]
    {
        0
    }
}

/// Tighten an existing install: the data folder and `output` (0700), the files directly in the
/// data folder, the files in `profile.backups/`, `backups/`, `output/` and `sources/` (group and
/// other bits removed), and the PDFs in an `output` folder outside the data folder. Returns how
/// many entries changed. Symlinks are skipped.
pub fn harden_permissions(data: &Path, output: &Path) -> io::Result<usize> {
    let mut n = 0;
    #[cfg(unix)]
    {
        if !data.is_dir() {
            return Ok(0);
        }
        n += tighten(data)?;
        for e in std::fs::read_dir(data)? {
            let e = e?;
            let meta = e.path().symlink_metadata()?;
            let name = e.file_name();
            if meta.is_file() {
                n += tighten(&e.path())?;
            } else if meta.is_dir() && PRIVATE_SUBDIRS.iter().any(|d| name == *d) {
                n += tighten(&e.path())?;
                n += tighten_files_in(&e.path(), |_| true)?;
            }
        }
        if output.is_dir() && !output.starts_with(data) {
            n += tighten(output)?;
            n += tighten_files_in(output, |p| p.extension().is_some_and(|x| x == "pdf"))?;
        }
    }
    #[cfg(not(unix))]
    {
        let _ = (data, output);
    }
    Ok(n)
}

/// [`harden_permissions`] for a command's start (`serve`, `mcp`, `import`): the count-only line on
/// stderr when something changed, and never a reason to stop.
pub fn harden_and_report(data: &Path, output: &Path) {
    match harden_permissions(data, output) {
        Ok(0) => {}
        Ok(n) => eprintln!("{}", hardened_message(n)),
        // The count-only line keeps paths out of the log.
        Err(e) => eprintln!("Could not tighten the data folder's permissions: {}", e.kind()),
    }
}

/// The one start-up log line: a count, never a path.
pub fn hardened_message(n: usize) -> String {
    format!("Made {n} item{} in the data folder private to you (owner-only permissions).", if n == 1 { "" } else { "s" })
}

#[cfg(unix)]
fn tighten_files_in(dir: &Path, keep: impl Fn(&Path) -> bool) -> io::Result<usize> {
    let mut n = 0;
    for e in std::fs::read_dir(dir)? {
        let p = e?.path();
        if p.symlink_metadata()?.is_file() && keep(&p) {
            n += tighten(&p)?;
        }
    }
    Ok(n)
}

/// Drop the group and other bits of one entry (a folder also keeps owner rwx). 1 if it changed.
#[cfg(unix)]
fn tighten(p: &Path) -> io::Result<usize> {
    use std::os::unix::fs::PermissionsExt;
    let meta = std::fs::metadata(p)?;
    let mode = meta.permissions().mode() & 0o7777;
    let want = if meta.is_dir() { 0o700 } else { mode & 0o700 };
    if mode == want {
        return Ok(0);
    }
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(want))?;
    Ok(1)
}
