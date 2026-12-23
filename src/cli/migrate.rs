//! `resume migrate-data` and `POST /api/migrate` (desktop-core-portable D3): copy an existing data
//! folder into a new, empty one. Opt-in only: nothing calls this on its own.
//!
//! The source is never written. Its database (and WAL, when there is one) is first copied byte for
//! byte into a private staging folder; SQLite opens only that staging copy, so no lock, WAL or SHM
//! file is ever created or touched in the source. From the staging copy, `VACUUM INTO` writes the
//! target database ([`crate::store::privacy::vacuum_verified`], as backups do) and every user
//! table's row count is compared. Then the files are copied (folders 0700, files 0600), the
//! apply-browser profile only on request, `migrated-from.json` is written, and the pending schema
//! migrations run on the target. Any failure after the target was created removes it again.
//!
//! Refused: a target that is not empty (merging is not supported), a target inside the source (or
//! the other way round), a source whose data lock is held, and a source whose server answers on
//! the given ports (`127.0.0.1:7878` by default) unless `force_live`.

use crate::store::import::DB_FILE;
use crate::store::lock::LOCK_FILE;
use crate::store::perms;
use anyhow::{bail, Context, Result};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// The file written into the target.
pub const MARKER_FILE: &str = "migrated-from.json";
/// The auto-apply browser profile's folder (inside the old data folder; under cache in the new).
pub const BROWSER_DIR: &str = "apply-browser";
/// `resume serve`'s default port: a server answering there is probably the source's.
pub const DEFAULT_LIVE_PORT: u16 = 7878;
/// What the refusal for a running source says.
pub const STOP_SERVER: &str = "Stop the running server first";

/// Never copied as files: the database (copied through SQLite), the lock, the browser profile
/// (only on request), the folders copied on their own, and an earlier migration's marker.
const SKIP: &[&str] = &[DB_FILE, "resume.db-wal", "resume.db-shm", "resume.db-journal", LOCK_FILE, BROWSER_DIR, "output", "jobs", MARKER_FILE];

/// A test hook run on the target database before the counts are compared.
pub type Tamper = Arc<dyn Fn(&Path) + Send + Sync>;

#[derive(Clone)]
pub struct MigrateOpts {
    /// A checkout (with `data/`, `output/`, `jobs/`) or a data folder itself.
    pub from: PathBuf,
    /// The new data folder: missing or empty.
    pub to: PathBuf,
    /// Where the browser profile goes (`<cache>/apply-browser`); default `<to>/cache`.
    pub cache: Option<PathBuf>,
    pub dry_run: bool,
    pub with_browser_profile: bool,
    /// Skip the "a server answers" check (the data lock is still checked).
    pub force_live: bool,
    /// Loopback ports where a running source server would answer.
    pub live_ports: Vec<u16>,
    #[doc(hidden)]
    pub tamper: Option<Tamper>,
}

impl MigrateOpts {
    pub fn new(from: PathBuf, to: PathBuf) -> MigrateOpts {
        MigrateOpts { from, to, cache: None, dry_run: false, with_browser_profile: false, force_live: false, live_ports: vec![DEFAULT_LIVE_PORT], tamper: None }
    }

    fn cache_dir(&self) -> PathBuf {
        self.cache.clone().unwrap_or_else(|| self.to.join("cache"))
    }
}

/// One progress event (`step`: check, database, verify, files, browser, marker, schema, done).
#[derive(Clone, Debug, Serialize)]
pub struct Progress {
    pub step: String,
    pub message: String,
}

/// Where the source's pieces are.
#[derive(Clone, Debug, Serialize)]
pub struct SourceLayout {
    pub data: PathBuf,
    pub output: Option<PathBuf>,
    pub jobs: Option<PathBuf>,
}

/// What a migration copies (a dry run's whole answer).
#[derive(Clone, Debug, Serialize)]
pub struct Plan {
    pub source: SourceLayout,
    pub target: PathBuf,
    /// Row counts per user table (empty when the source has no database yet).
    pub tables: BTreeMap<String, u64>,
    pub database_bytes: u64,
    /// Files (and their bytes) copied besides the database: data, output and jobs.
    pub files: u64,
    pub bytes: u64,
    /// The browser profile's size, when the source has one.
    pub browser_profile_bytes: Option<u64>,
    pub with_browser_profile: bool,
    /// Symlinks and special files left out (never followed).
    pub skipped: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
pub struct Outcome {
    pub dry_run: bool,
    pub plan: Plan,
    /// The target's schema version after the pending migrations (None on a dry run).
    pub schema_version: Option<u32>,
}

/// Find the data folder in `from`: `<from>/data` for a checkout, else `from` itself when it holds
/// a database or a profile.
pub fn locate(from: &Path) -> Result<SourceLayout> {
    anyhow::ensure!(from.is_absolute(), "give the source as a full path: {}", from.display());
    let dir_or_none = |p: PathBuf| p.is_dir().then_some(p);
    let checkout = from.join("data");
    if checkout.is_dir() && (checkout.join(DB_FILE).is_file() || checkout.join("profile.toml").is_file()) {
        return Ok(SourceLayout { data: checkout, output: dir_or_none(from.join("output")), jobs: dir_or_none(from.join("jobs")) });
    }
    if from.join(DB_FILE).is_file() || from.join("profile.toml").is_file() {
        return Ok(SourceLayout { data: from.to_path_buf(), output: dir_or_none(from.join("output")), jobs: dir_or_none(from.join("jobs")) });
    }
    bail!("No Bullmastiff data in {}: expected a data/ folder, a {DB_FILE} or a profile.toml", from.display())
}

/// `a` is `b` or inside it (both made absolute and resolved as far as they exist).
fn within(a: &Path, b: &Path) -> bool {
    let norm = |p: &Path| -> PathBuf {
        // Resolve the longest existing prefix (the target may not exist yet).
        let mut tail = vec![];
        let mut cur = p.to_path_buf();
        loop {
            if let Ok(c) = cur.canonicalize() {
                let mut out = c;
                for t in tail.iter().rev() {
                    out.push(t);
                }
                return out;
            }
            match (cur.file_name().map(|n| n.to_os_string()), cur.parent().map(Path::to_path_buf)) {
                (Some(n), Some(parent)) => {
                    tail.push(n);
                    cur = parent;
                }
                _ => return p.to_path_buf(),
            }
        }
    };
    norm(a).starts_with(norm(b))
}

/// The data lock of `dir` is held by a running server. Read-only: the lock file is opened for
/// reading only and nothing is created when it is missing.
fn locked(dir: &Path) -> Result<bool> {
    let path = dir.join(LOCK_FILE);
    let file = match std::fs::File::open(&path) {
        Ok(f) => f,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    match file.try_lock_shared() {
        Ok(()) => {
            let _ = file.unlock();
            Ok(false)
        }
        Err(std::fs::TryLockError::WouldBlock) => Ok(true),
        Err(std::fs::TryLockError::Error(e)) => Err(e).with_context(|| format!("checking {}", path.display())),
    }
}

/// Something answers HTTP on `127.0.0.1:<port>` (`GET /api/health`; any status counts, since the
/// session gate answers 401).
pub fn answers(port: u16) -> bool {
    use std::io::{Read, Write};
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(300)) else { return false };
    let _ = s.set_read_timeout(Some(Duration::from_secs(2)));
    let _ = s.set_write_timeout(Some(Duration::from_secs(2)));
    if write!(s, "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").is_err() {
        return false;
    }
    let mut head = [0u8; 5];
    s.read_exact(&mut head).is_ok() && &head == b"HTTP/"
}

/// Files under `dir` (not following symlinks): (count, bytes), with skipped entries named.
fn tree_size(dir: &Path, skip_top: &[&str], skipped: &mut Vec<String>) -> Result<(u64, u64)> {
    let (mut n, mut bytes) = (0, 0);
    let mut stack = vec![(dir.to_path_buf(), true)];
    while let Some((d, top)) = stack.pop() {
        for e in std::fs::read_dir(&d).with_context(|| format!("reading {}", d.display()))? {
            let e = e?;
            let name = e.file_name();
            if top && skip_top.iter().any(|s| name == *s) {
                continue;
            }
            let meta = e.path().symlink_metadata()?;
            if meta.is_dir() {
                stack.push((e.path(), false));
            } else if meta.is_file() {
                n += 1;
                bytes += meta.len();
            } else {
                skipped.push(e.path().display().to_string());
            }
        }
    }
    Ok((n, bytes))
}

/// Copy `src` into the new folder `dst` (0700), every file 0600. Symlinks and special files are
/// skipped (never followed out of the source). `src` is only read.
fn copy_tree(src: &Path, dst: &Path, skip_top: &[&str]) -> Result<(u64, u64)> {
    let (mut n, mut bytes) = (0, 0);
    perms::create_private_dir_all(dst).with_context(|| format!("creating {}", dst.display()))?;
    let mut stack = vec![(src.to_path_buf(), dst.to_path_buf(), true)];
    while let Some((from, to, top)) = stack.pop() {
        for e in std::fs::read_dir(&from).with_context(|| format!("reading {}", from.display()))? {
            let e = e?;
            let name = e.file_name();
            if top && skip_top.iter().any(|s| name == *s) {
                continue;
            }
            let (p, q) = (e.path(), to.join(&name));
            let meta = p.symlink_metadata()?;
            if meta.is_dir() {
                perms::create_private_dir_all(&q).with_context(|| format!("creating {}", q.display()))?;
                stack.push((p, q, false));
            } else if meta.is_file() {
                bytes += copy_private(&p, &q)?;
                n += 1;
            }
        }
    }
    Ok((n, bytes))
}

/// Make an existing folder 0700 (an empty target the user made with wider modes).
fn private_dir(dir: &Path) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700)).with_context(|| format!("making {} private", dir.display()))?;
    }
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

/// Copy one file into a new 0600 file (never over an existing one).
fn copy_private(from: &Path, to: &Path) -> Result<u64> {
    let mut src = std::fs::File::open(from).with_context(|| format!("reading {}", from.display()))?;
    let mut o = std::fs::OpenOptions::new();
    o.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        o.mode(0o600);
    }
    let mut dst = o.open(to).with_context(|| format!("writing {}", to.display()))?;
    let n = std::io::copy(&mut src, &mut dst).with_context(|| format!("copying {}", from.display()))?;
    dst.sync_all()?;
    perms::make_private(to)?;
    Ok(n)
}

/// A private staging folder for the source database's copy (removed on drop).
struct Staging(PathBuf);

impl Staging {
    fn new() -> Result<Staging> {
        let base = std::env::temp_dir();
        for i in 0..1000u32 {
            let p = base.join(format!("bullmastiff-migrate-{}-{}-{i}", std::process::id(), crate::tracker::now_ms()));
            #[cfg(unix)]
            let made = {
                use std::os::unix::fs::DirBuilderExt;
                std::fs::DirBuilder::new().mode(0o700).create(&p)
            };
            #[cfg(not(unix))]
            let made = std::fs::create_dir(&p);
            match made {
                Ok(()) => return Ok(Staging(p)),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e).context("creating a staging folder"),
            }
        }
        bail!("could not create a staging folder in {}", base.display())
    }
}

impl Drop for Staging {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Byte copies of the source database and its WAL in `staging`, opened there. None when the
/// source has no database.
fn stage_db(data: &Path, staging: &Staging) -> Result<Option<(rusqlite::Connection, u64)>> {
    let db = data.join(DB_FILE);
    if !db.is_file() {
        return Ok(None);
    }
    let staged = staging.0.join(DB_FILE);
    let size = copy_private(&db, &staged)?;
    let wal = data.join(format!("{DB_FILE}-wal"));
    if wal.is_file() {
        copy_private(&wal, &staging.0.join(format!("{DB_FILE}-wal")))?;
    }
    let conn = rusqlite::Connection::open(&staged).with_context(|| format!("opening the copy of {}", db.display()))?;
    Ok(Some((conn, size)))
}

fn refuse_live(src: &SourceLayout, opts: &MigrateOpts) -> Result<()> {
    if locked(&src.data)? {
        bail!("{STOP_SERVER}: Bullmastiff is running on {}. Quit it, then try again.", src.data.display());
    }
    if !opts.force_live {
        if let Some(p) = opts.live_ports.iter().copied().find(|&p| answers(p)) {
            bail!("{STOP_SERVER}: a Bullmastiff server answers on port {p}. Stop it (Ctrl+C), then try again.");
        }
    }
    Ok(())
}

fn refuse_target(src: &SourceLayout, opts: &MigrateOpts) -> Result<()> {
    anyhow::ensure!(opts.to.is_absolute(), "give the target as a full path: {}", opts.to.display());
    let roots = [Some(src.data.clone()), Some(opts.from.clone()), src.output.clone(), src.jobs.clone()];
    for r in roots.iter().flatten() {
        if within(&opts.to, r) || within(r, &opts.to) {
            bail!("The target {} is inside the source {} (or the other way round). Choose a separate folder.", opts.to.display(), r.display());
        }
    }
    if opts.to.exists() {
        anyhow::ensure!(opts.to.is_dir(), "The target {} is not a folder.", opts.to.display());
        if std::fs::read_dir(&opts.to)?.next().is_some() {
            bail!("The target folder isn't empty: {}. Choose an empty folder (merging is not supported yet).", opts.to.display());
        }
    }
    if opts.with_browser_profile {
        let cache = opts.cache_dir();
        anyhow::ensure!(cache.is_absolute(), "give the cache folder as a full path: {}", cache.display());
        for r in roots.iter().flatten() {
            if within(&cache, r) || within(r, &cache) {
                bail!("The cache folder {} is inside the source {} (or the other way round). Choose a separate folder.", cache.display(), r.display());
            }
        }
        let b = cache.join(BROWSER_DIR);
        if b.exists() && std::fs::read_dir(&b)?.next().is_some() {
            bail!("The browser profile folder isn't empty: {}.", b.display());
        }
    }
    Ok(())
}

/// Run a migration (or, with `dry_run`, only plan it). `progress` gets one event per step.
pub fn run(opts: &MigrateOpts, progress: &mut dyn FnMut(&Progress)) -> Result<Outcome> {
    let mut say = |step: &str, message: String| progress(&Progress { step: step.into(), message });
    let src = locate(&opts.from)?;
    refuse_target(&src, opts)?;
    refuse_live(&src, opts)?;
    say("check", format!("Source {} is not in use; target {} is free.", src.data.display(), opts.to.display()));

    let staging = Staging::new()?;
    let staged = stage_db(&src.data, &staging)?;
    let tables = match &staged {
        Some((conn, _)) => crate::store::privacy::counts(conn)?,
        None => BTreeMap::new(),
    };
    let mut skipped = vec![];
    let (mut files, mut bytes) = tree_size(&src.data, SKIP, &mut skipped)?;
    for d in [&src.output, &src.jobs].into_iter().flatten() {
        let (n, b) = tree_size(d, &[], &mut skipped)?;
        files += n;
        bytes += b;
    }
    let browser = src.data.join(BROWSER_DIR);
    let browser_profile_bytes = if browser.is_dir() { Some(tree_size(&browser, &[], &mut vec![])?.1) } else { None };
    let plan = Plan {
        source: src.clone(),
        target: opts.to.clone(),
        tables,
        database_bytes: staged.as_ref().map_or(0, |(_, n)| *n),
        files,
        bytes,
        browser_profile_bytes,
        with_browser_profile: opts.with_browser_profile,
        skipped,
    };
    if opts.dry_run {
        say("done", "Dry run: nothing was written.".into());
        return Ok(Outcome { dry_run: true, plan, schema_version: None });
    }

    // From here on, a failure removes what was created.
    let to_existed = opts.to.exists();
    let cache = opts.cache_dir();
    let browser_dst = cache.join(BROWSER_DIR);
    let cache_existed = cache.exists();
    let made = (|| -> Result<Option<u32>> {
        perms::create_private_dir_all(&opts.to).with_context(|| format!("creating {}", opts.to.display()))?;
        private_dir(&opts.to)?;
        if let Some((conn, _)) = &staged {
            say("database", format!("Copying the database ({} tables)…", plan.tables.len()));
            let target_db = opts.to.join(DB_FILE);
            let no_tamper = |_: &Path| {};
            let tamper: &dyn Fn(&Path) = match &opts.tamper {
                Some(t) => t.as_ref(),
                None => &no_tamper,
            };
            let counted = crate::store::privacy::vacuum_verified(conn, &target_db, tamper)?;
            perms::make_private(&target_db)?;
            say("verify", format!("Row counts match in all {} tables.", counted.len()));
        }
        say("files", format!("Copying {} files…", plan.files));
        copy_tree(&src.data, &opts.to, SKIP)?;
        if let Some(o) = &src.output {
            copy_tree(o, &opts.to.join("output"), &[])?;
        }
        if let Some(j) = &src.jobs {
            copy_tree(j, &opts.to.join("jobs"), &[])?;
        }
        if opts.with_browser_profile && browser.is_dir() {
            say("browser", format!("Copying the browser profile ({} bytes)…", plan.browser_profile_bytes.unwrap_or(0)));
            perms::create_private_dir_all(&cache)?;
            copy_tree(&browser, &browser_dst, &[])?;
        }
        let marker = serde_json::json!({
            "from": opts.from,
            "at": crate::tracker::now_ms(),
            "counts": plan.tables,
            "app_version": env!("CARGO_PKG_VERSION"),
        });
        let marker_path = opts.to.join(MARKER_FILE);
        std::fs::write(&marker_path, serde_json::to_vec_pretty(&marker)?).with_context(|| format!("writing {}", marker_path.display()))?;
        perms::make_private(&marker_path)?;
        say("marker", format!("Wrote {MARKER_FILE}."));
        let opened = crate::store::import::open_data_dir(&opts.to).context("upgrading the copied database")?;
        let version = opened.store.with(|s| s.schema_version())?;
        drop(opened);
        say("schema", format!("Database schema is at version {version}."));
        Ok(Some(version))
    })();
    match made {
        Ok(schema_version) => {
            say("done", format!("Copied into {}. The source was not changed.", opts.to.display()));
            Ok(Outcome { dry_run: false, plan, schema_version })
        }
        Err(e) => {
            remove_partial(&opts.to, to_existed);
            if opts.with_browser_profile {
                remove_partial(&browser_dst, false);
                if !cache_existed {
                    let _ = std::fs::remove_dir(&cache);
                }
            }
            Err(e.context(format!("migrating {} failed; the partial copy was removed and the source was not changed", src.data.display())))
        }
    }
}

/// Remove a partial target: the whole folder when the migration created it, else its contents.
fn remove_partial(dir: &Path, existed: bool) {
    if !existed {
        let _ = std::fs::remove_dir_all(dir);
        return;
    }
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            let _ = if p.symlink_metadata().is_ok_and(|m| m.is_dir()) { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
        }
    }
}

/// The plan as the CLI prints it.
pub fn plan_text(o: &Outcome) -> String {
    let p = &o.plan;
    let mut s = String::new();
    s.push_str(&format!("{} {} -> {}\n", if o.dry_run { "Dry run of a migration:" } else { "Migrated:" }, p.source.data.display(), p.target.display()));
    if p.tables.is_empty() {
        s.push_str("  No database in the source (the JSON files are imported on first start).\n");
    } else {
        s.push_str(&format!("  Database: {} bytes, {} tables\n", p.database_bytes, p.tables.len()));
        for (t, n) in &p.tables {
            s.push_str(&format!("    {t:<32} {n:>8}\n"));
        }
    }
    s.push_str(&format!("  Files: {} ({} bytes)", p.files, p.bytes));
    let extra: Vec<String> = [p.source.output.as_ref().map(|_| "output/"), p.source.jobs.as_ref().map(|_| "jobs/")].into_iter().flatten().map(String::from).collect();
    if !extra.is_empty() {
        s.push_str(&format!(", including {}", extra.join(" and ")));
    }
    s.push('\n');
    match (p.browser_profile_bytes, p.with_browser_profile) {
        (Some(b), true) => s.push_str(&format!("  Browser profile: {b} bytes, copied to the cache folder\n")),
        (Some(b), false) => s.push_str(&format!("  Browser profile: {b} bytes, not copied (add --with-browser-profile)\n")),
        (None, _) => {}
    }
    for k in &p.skipped {
        s.push_str(&format!("  Skipped (a link or special file): {k}\n"));
    }
    if let Some(v) = o.schema_version {
        s.push_str(&format!("  Schema version: {v}\n"));
    }
    if o.dry_run {
        s.push_str("Dry run: nothing was written.\n");
    } else {
        s.push_str("The source was not changed.\n");
    }
    s
}
