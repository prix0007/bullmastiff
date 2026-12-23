//! The backup file: one zip with everything the user would miss, made by Settings → Export my data
//! and read back by Import (and by the first-run Restore). Also made, complete, before an import
//! replaces the data, so an import can be taken back by importing that file.
//!
//! In the zip: `resume.db`, `profile.toml`, `lexicon.txt`, `sources/`, `output/` (resumes and
//! letters), `jobs/` (saved job descriptions) and `manifest.json`. An export leaves out found
//! listings, which the app downloads again and which are most of the database; listings the user
//! gave feedback on stay. Secrets are in the keychain, never here.
//!
//! The database names files by absolute path, so [`localize`] points a staged copy at the folders
//! it is about to be restored into.

use super::import::DB_FILE;
use super::privacy::{looks_secret, vacuum_verified};
use super::{perms, Store};
use anyhow::{Context, Result};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

pub const FORMAT: &str = "bullmastiff-backup/1";
pub const MANIFEST: &str = "manifest.json";
pub const LEXICON: &str = "lexicon.txt";
const LETTERS: &str = "letters";
/// Built files worth keeping: PDFs, their source, and the ATS report.
const OUTPUT_EXTS: &[&str] = &["pdf", "tex", "txt"];

/// Where the pieces are on this computer.
#[derive(Clone, Debug)]
pub struct Folders {
    pub data: PathBuf,
    pub profile: PathBuf,
    pub out: PathBuf,
    pub jobs: PathBuf,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Manifest {
    pub format: String,
    pub made_ms: u64,
    pub app_version: String,
    /// Found listings are included.
    pub listings: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Contents {
    /// What the user takes away: no found listings, only the files the data names.
    Export,
    /// Everything an import is about to replace.
    Everything,
}

/// Write the backup to `dst`. `work` is a private folder for the database copy, which is removed
/// again. Returns the rows per table in the file.
pub fn write(store: &Store, at: &Folders, work: &Path, dst: &Path, contents: Contents) -> Result<BTreeMap<String, u64>> {
    let db = work.join(DB_FILE);
    vacuum_verified(store.conn(), &db, &|_| {})?;
    perms::make_private(&db)?;
    let conn = Connection::open(&db)?;
    if contents == Contents::Export {
        trim(&conn).context("leaving out the found listings")?;
    }
    let counts = super::privacy::counts(&conn)?;
    let named = files(&conn, at, contents)?;
    conn.close().map_err(|(_, e)| e)?;

    let made = (|| -> Result<()> {
        let out = std::fs::OpenOptions::new().write(true).create_new(true).open(dst).with_context(|| format!("writing {}", dst.display()))?;
        perms::make_private(dst)?;
        let mut z = zip::ZipWriter::new(std::io::BufWriter::new(out));
        let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).large_file(true);
        let manifest = Manifest {
            format: FORMAT.into(),
            made_ms: crate::tracker::now_ms(),
            app_version: env!("CARGO_PKG_VERSION").into(),
            listings: contents == Contents::Everything,
        };
        z.start_file(MANIFEST, opts)?;
        z.write_all(&serde_json::to_vec_pretty(&manifest)?)?;
        z.start_file(DB_FILE, opts)?;
        std::io::copy(&mut std::fs::File::open(&db)?, &mut z)?;
        for (name, path) in named {
            z.start_file(name, opts)?;
            let mut f = std::fs::File::open(&path).with_context(|| format!("reading {}", path.display()))?;
            std::io::copy(&mut f, &mut z).with_context(|| format!("reading {}", path.display()))?;
        }
        let out = z.finish()?.into_inner().map_err(|e| e.into_error())?;
        out.sync_all()?;
        Ok(())
    })();
    let _ = std::fs::remove_file(&db);
    if let Err(e) = made {
        let _ = std::fs::remove_file(dst);
        return Err(e);
    }
    Ok(counts)
}

/// Drop what the app fetches again, and any setting that looks like a secret (none should be here).
fn trim(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         BEGIN;
         INSERT INTO jobs_fts (jobs_fts) VALUES ('delete-all');
         DELETE FROM jobs_fts_map;
         DELETE FROM jobs WHERE id NOT IN (
             SELECT job_id FROM feedback_events WHERE job_id IS NOT NULL
             UNION SELECT top_job_id FROM notifications WHERE top_job_id IS NOT NULL);
         INSERT OR REPLACE INTO jobs_fts_map (job_id, dirty) SELECT id, 1 FROM jobs;",
    )?;
    // Their ETags would answer "nothing new" for listings this copy no longer has.
    conn.execute_batch("DELETE FROM index_sources; DELETE FROM index_runs;")?;
    let keys: Vec<String> = conn.prepare("SELECT key FROM settings")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
    for k in keys.iter().filter(|k| looks_secret(k)) {
        conn.execute("DELETE FROM settings WHERE key = ?1", [k])?;
    }
    conn.execute_batch("COMMIT; VACUUM")?;
    Ok(())
}

/// The regular files directly in `dir` (never a symlink), with one of `exts` unless that is empty.
fn plain_files(dir: &Path, exts: &[&str]) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut v: Vec<PathBuf> = rd
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .map(|e| e.path())
        .filter(|p| exts.is_empty() || p.extension().and_then(|x| x.to_str()).is_some_and(|x| exts.iter().any(|e| x.eq_ignore_ascii_case(e))))
        .collect();
    v.sort();
    v
}

/// The last part of a stored path, whichever system wrote it.
fn base(p: &str) -> Option<&str> {
    p.rsplit(['/', '\\']).next().filter(|n| !n.is_empty() && *n != "." && *n != "..")
}

fn tree(dir: &Path, prefix: &str, out: &mut Vec<(String, PathBuf)>) {
    for p in plain_files(dir, &[]) {
        if let Some(n) = p.file_name().and_then(|n| n.to_str()) {
            out.push((format!("{prefix}/{n}"), p.clone()));
        }
    }
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())) {
        if let Some(n) = e.file_name().to_str() {
            tree(&e.path(), &format!("{prefix}/{n}"), out);
        }
    }
}

/// The files that go in, as (name in the zip, path).
fn files(conn: &Connection, at: &Folders, contents: Contents) -> Result<Vec<(String, PathBuf)>> {
    let mut v = vec![];
    if at.profile.exists() {
        v.push(("profile.toml".to_string(), at.profile.clone()));
    }
    let lexicon = at.data.join(LEXICON);
    if lexicon.is_file() {
        v.push((LEXICON.to_string(), lexicon));
    }
    tree(&at.data.join("sources"), "sources", &mut v);

    let mut wanted: BTreeSet<String> = BTreeSet::new();
    let mut st = conn.prepare("SELECT jd_file, pdf, tex FROM applications")?;
    let mut rows = st.query([])?;
    while let Some(r) = rows.next()? {
        let (jd, pdf, tex): (String, String, String) = (r.get(0)?, r.get(1)?, r.get(2)?);
        wanted.extend(base(&jd).map(|n| format!("jobs/{n}")));
        wanted.extend(base(&pdf).map(|n| format!("output/{n}")));
        wanted.extend(base(&tex).map(|n| format!("output/{n}")));
        wanted.extend(base(&pdf).and_then(|n| n.strip_suffix(".pdf")).map(|n| format!("output/{n}.ats.txt")));
    }
    let mut st = conn.prepare("SELECT pdf FROM letters WHERE pdf IS NOT NULL")?;
    for p in st.query_map([], |r| r.get::<_, String>(0))? {
        wanted.extend(base(&p?).map(|n| format!("output/{LETTERS}/{n}")));
    }
    for (dir, prefix) in [(at.out.clone(), "output".to_string()), (at.out.join(LETTERS), format!("output/{LETTERS}")), (at.jobs.clone(), "jobs".to_string())] {
        for p in plain_files(&dir, OUTPUT_EXTS) {
            let Some(n) = p.file_name().and_then(|n| n.to_str()) else { continue };
            let name = format!("{prefix}/{n}");
            if contents == Contents::Everything || wanted.contains(&name) {
                v.push((name, p));
            }
        }
    }
    Ok(v)
}

/// The staged backup's manifest (None: an older backup folder without one).
pub fn manifest(data: &Path) -> Option<Manifest> {
    let mut text = String::new();
    std::fs::File::open(data.join(MANIFEST)).ok()?.take(64 * 1024).read_to_string(&mut text).ok()?;
    serde_json::from_str(&text).ok()
}

/// Point the staged database's file paths at `out` and `jobs`, and forget the other folder's
/// profile undo history (its files are not in a backup).
pub fn localize(staged_db: &Path, out: &Path, jobs: &Path) -> Result<()> {
    let mut conn = Connection::open(staged_db)?;
    conn.execute_batch("PRAGMA trusted_schema = OFF")?;
    let tx = conn.transaction()?;
    // The file is untrusted: a trigger in it could put its own paths back. Only its rows are used.
    let code: Vec<(String, String)> = tx
        .prepare("SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'view')")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (kind, name) in code {
        tx.execute_batch(&format!("DROP {kind} \"{}\"", name.replace('"', "\"\"")))?;
    }
    let moved = |dir: &Path, old: &str| base(old).map_or_else(|| old.to_string(), |n| dir.join(n).to_string_lossy().into_owned());
    let apps: Vec<(String, [String; 3])> = tx
        .prepare("SELECT id, jd_file, pdf, tex FROM applications")?
        .query_map([], |r| Ok((r.get(0)?, [r.get(1)?, r.get(2)?, r.get(3)?])))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, [jd, pdf, tex]) in apps {
        tx.execute("UPDATE applications SET jd_file = ?2, pdf = ?3, tex = ?4 WHERE id = ?1", params![id, moved(jobs, &jd), moved(out, &pdf), moved(out, &tex)])?;
    }
    let letters: Vec<(String, String)> = tx
        .prepare("SELECT id, pdf FROM letters WHERE pdf IS NOT NULL")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<_>>()?;
    for (id, pdf) in letters {
        tx.execute("UPDATE letters SET pdf = ?2 WHERE id = ?1", params![id, moved(&out.join(LETTERS), &pdf)])?;
    }
    tx.execute("DELETE FROM profile_backups", [])?;
    tx.commit()?;
    Ok(())
}

/// The staged resumes, letters and job descriptions, as (from, to).
pub fn built_files(data: &Path, out: &Path, jobs: &Path) -> Vec<(PathBuf, PathBuf)> {
    let from = data.join("output");
    [(from.clone(), out.to_path_buf()), (from.join(LETTERS), out.join(LETTERS)), (data.join("jobs"), jobs.to_path_buf())]
        .into_iter()
        .flat_map(|(from, to)| plain_files(&from, OUTPUT_EXTS).into_iter().filter_map(move |p| Some((p.clone(), to.join(p.file_name()?)))))
        .collect()
}

/// The staged uploaded resumes, as (from, to).
pub fn source_files(data: &Path, live_data: &Path) -> Vec<(PathBuf, PathBuf)> {
    let mut v = vec![];
    tree(&data.join("sources"), "sources", &mut v);
    v.into_iter().map(|(name, p)| (p, live_data.join(name))).collect()
}

/// Files being replaced: everything is put back when this is dropped before [`FileSwap::keep`].
pub struct FileSwap {
    /// Holds the replaced files meanwhile.
    old: PathBuf,
    done: Vec<(PathBuf, Option<PathBuf>)>,
    /// Folders this created, emptied again on the way back.
    dirs: Vec<PathBuf>,
}

impl FileSwap {
    pub fn new(old: PathBuf) -> Result<FileSwap> {
        perms::create_private_dir_all(&old)?;
        Ok(FileSwap { old, done: vec![], dirs: vec![] })
    }

    fn slot(&self) -> PathBuf {
        self.old.join(self.done.len().to_string())
    }

    /// Move `dst` (a file or a folder, on the same disk) out of the way.
    pub fn take(&mut self, dst: &Path) -> Result<()> {
        let saved = self.slot();
        self.take_to(dst, saved)
    }

    /// [`take`](Self::take), keeping it at `saved` afterwards.
    pub fn take_to(&mut self, dst: &Path, saved: PathBuf) -> Result<()> {
        if !dst.exists() {
            return Ok(());
        }
        std::fs::rename(dst, &saved).with_context(|| format!("moving {}", dst.display()))?;
        self.done.push((dst.to_path_buf(), Some(saved)));
        Ok(())
    }

    /// Replace `dst` with a copy of `src` (0600), or create it.
    pub fn put(&mut self, src: &Path, dst: &Path) -> Result<()> {
        if let Some(parent) = dst.parent().filter(|p| !p.is_dir()) {
            let mut missing: Vec<PathBuf> = parent.ancestors().take_while(|p| !p.exists()).map(Path::to_path_buf).collect();
            missing.reverse();
            perms::create_private_dir_all(parent).with_context(|| format!("creating {}", parent.display()))?;
            self.dirs.extend(missing);
        }
        let saved = if dst.exists() {
            // A copy, not a rename: the output folder may be on another disk.
            let saved = self.slot();
            std::fs::copy(dst, &saved).with_context(|| format!("reading {}", dst.display()))?;
            Some(saved)
        } else {
            None
        };
        let bytes = std::fs::read(src).with_context(|| format!("reading {}", src.display()))?;
        super::restore::write_private(dst, &bytes)?;
        self.done.push((dst.to_path_buf(), saved));
        Ok(())
    }

    pub fn keep(mut self) {
        self.done.clear();
        self.dirs.clear();
    }
}

impl Drop for FileSwap {
    fn drop(&mut self) {
        let mut done = std::mem::take(&mut self.done);
        // New files go, then the folders made for them; replaced ones are overwritten, never
        // deleted first, so a full disk can't lose them.
        for (dst, _) in done.iter().filter(|(_, saved)| saved.is_none()) {
            let _ = std::fs::remove_file(dst);
        }
        for d in self.dirs.drain(..).rev() {
            let _ = std::fs::remove_dir(d);
        }
        while let Some((dst, saved)) = done.pop() {
            let Some(s) = saved else { continue };
            // Another disk: copy beside it, then rename.
            let back = std::fs::rename(&s, &dst).map_err(anyhow::Error::from).or_else(|_| super::restore::write_private(&dst, &std::fs::read(&s)?));
            if let Err(e) = back {
                eprintln!("warning: {} could not be put back ({e:#}); it is in the backup made before the import", dst.display());
            }
        }
    }
}
