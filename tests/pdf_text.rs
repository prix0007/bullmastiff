//! desktop-core-portable 7.1: PDF text through one `PdfText` backend interface (D6).
//!
//! - The contract: pdftotext and Pdfium read `demo-resume.pdf` to the same keywords, in the same
//!   section order, one form feed per page.
//! - `auto` picks pdftotext where it is installed, else Pdfium when its library loads, else
//!   `Missing` with the DOCX/TXT copy (no install command).
//! - The Pdfium library lookup: the override, the app's resources, beside the binary, then fixed
//!   library folders; a library other users could replace is refused.
//! - The ATS check (`engine.rs`) and resume import (`resume_import.rs`) go through the interface.
//!
//! The Pdfium half needs the library: `scripts/fetch-pdfium.sh` (or `RESUME_PDFIUM_LIB`). Without
//! it that half is skipped with a note, unless `RESUME_REQUIRE_PDFIUM=1` (the eval gate sets it).

use resume::core::pdf_text::{self, choose, find_pdfium, Backend, Choice, Limits, PdfText, PdfTextError, PdfiumLookup};
use std::path::{Path, PathBuf};

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn demo() -> PathBuf {
    root().join("tests/fixtures/sources/demo-resume.pdf")
}

fn host_target() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "aarch64-apple-darwin",
        ("macos", _) => "x86_64-apple-darwin",
        ("linux", "aarch64") => "aarch64-unknown-linux-gnu",
        _ => "x86_64-unknown-linux-gnu",
    }
}

/// The library `scripts/fetch-pdfium.sh` installs for this machine, or `RESUME_PDFIUM_LIB`.
fn pdfium_lib() -> Option<PathBuf> {
    if let Some(p) = std::env::var_os(pdf_text::ENV_PDFIUM_LIB).filter(|v| !v.is_empty()) {
        return Some(PathBuf::from(p));
    }
    let name = if cfg!(target_os = "macos") { "libpdfium.dylib" } else { "libpdfium.so" };
    let p = root().join("desktop/binaries/pdfium").join(host_target()).join(name);
    p.is_file().then_some(p)
}

fn pdfium_backend() -> Option<Box<dyn PdfText>> {
    let Some(lib) = pdfium_lib() else {
        assert!(std::env::var("RESUME_REQUIRE_PDFIUM").as_deref() != Ok("1"), "RESUME_REQUIRE_PDFIUM=1 but no Pdfium library: run scripts/fetch-pdfium.sh");
        eprintln!("skipped the Pdfium half: no library (run scripts/fetch-pdfium.sh)");
        return None;
    };
    Some(Box::new(pdf_text::Pdfium::load_from(&lib).unwrap_or_else(|e| panic!("Pdfium at {}: {e}", lib.display()))))
}

fn pdftotext_backend() -> Box<dyn PdfText> {
    Box::new(pdf_text::Pdftotext::find(None).expect("pdftotext (poppler) is installed on the test machine"))
}

const KEYWORDS: &[&str] = &[
    "Jordan Sample",
    "jordan.sample@example.com",
    "+1 555 010 0199",
    "Data Analyst, Example Analytics",
    "Junior Analyst, Sample Retail Co",
    "weekly sales dashboard in SQL and Python",
    "Sample State University",
    "Languages: Python, SQL, R",
    "Tools: Excel, Tableau, Git",
    "Recipe Finder",
];
const SECTIONS: &[&str] = &["Summary", "Experience", "Education", "Skills", "Projects"];

/// One space for every run of whitespace, so line wrapping does not matter.
fn flat(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn check_contract(b: &dyn PdfText) {
    let text = b.extract(&demo(), &Limits::default()).unwrap_or_else(|e| panic!("{}: {e:?}", b.name()));
    assert_eq!(text.matches('\u{c}').count(), 1, "{}: one form feed per page: {text:?}", b.name());
    let f = flat(&text);
    for k in KEYWORDS {
        assert!(f.contains(k), "{}: missing {k:?} in {f:?}", b.name());
    }
    // Each heading on its own line, in the document's order.
    let lines: Vec<&str> = text.lines().map(str::trim).collect();
    let at: Vec<usize> = SECTIONS.iter().map(|s| lines.iter().position(|l| l == s).unwrap_or_else(|| panic!("{}: no {s:?} line in {text:?}", b.name()))).collect();
    assert!(at.windows(2).all(|w| w[0] < w[1]), "{}: section order {at:?}", b.name());
    assert!(!text.contains('\r'), "{}: unix line ends", b.name());
}

#[test]
fn both_backends_read_the_demo_resume_to_the_same_keywords_and_section_order() {
    let p = pdftotext_backend();
    assert_eq!(p.name(), "pdftotext");
    check_contract(p.as_ref());
    if let Some(b) = pdfium_backend() {
        assert_eq!(b.name(), "pdfium");
        check_contract(b.as_ref());
        // The ATS check compares words: both backends give the same set of keyword-bearing words.
        let words = |b: &dyn PdfText| flat(&b.extract(&demo(), &Limits::default()).unwrap()).split(' ').map(str::to_string).collect::<std::collections::BTreeSet<_>>();
        let (a, c) = (words(p.as_ref()), words(b.as_ref()));
        let diff: Vec<_> = a.symmetric_difference(&c).collect();
        assert!(diff.len() <= 4, "the backends' words differ: {diff:?}");
    }
}

#[test]
fn pdfium_honours_the_page_and_size_limits_and_refuses_a_non_pdf() {
    let Some(b) = pdfium_backend() else { return };
    let tiny = Limits { max_bytes: 100, ..Limits::default() };
    assert_eq!(b.extract(&demo(), &tiny), Err(PdfTextError::TooLarge));
    let not_pdf = root().join("tests/fixtures/sources/not-a-pdf.pdf");
    assert_eq!(b.extract(&not_pdf, &Limits::default()), Err(PdfTextError::Unreadable));
    // A scan has no text layer: empty text, not an error (the import says "no text").
    let scanned = b.extract(&root().join("tests/fixtures/sources/scanned.pdf"), &Limits::default()).unwrap();
    assert!(scanned.trim_matches(|c: char| c.is_whitespace()).is_empty(), "{scanned:?}");
}

#[test]
fn auto_prefers_pdftotext_then_pdfium_then_missing() {
    assert_eq!(choose(Backend::Auto, true, true), Choice::Pdftotext);
    assert_eq!(choose(Backend::Auto, true, false), Choice::Pdftotext);
    assert_eq!(choose(Backend::Auto, false, true), Choice::Pdfium);
    assert_eq!(choose(Backend::Auto, false, false), Choice::Missing);
    // An explicit choice never falls back to the other backend (the eval gate relies on it).
    assert_eq!(choose(Backend::Pdfium, true, true), Choice::Pdfium);
    assert_eq!(choose(Backend::Pdfium, true, false), Choice::Missing);
    assert_eq!(choose(Backend::Pdftotext, false, true), Choice::Missing);
    assert_eq!(choose(Backend::Pdftotext, true, false), Choice::Pdftotext);
}

#[test]
fn the_missing_copy_offers_docx_or_txt_and_no_install_command() {
    assert_eq!(pdf_text::MISSING_MESSAGE, "PDF reading isn't available. Upload a DOCX or TXT instead.");
    let import = resume::resume_import::ImportError::ExtractorMissing.message();
    assert_eq!(import, pdf_text::MISSING_MESSAGE);
    let log = resume::engine::PDFTOTEXT_MISSING;
    for m in [import, log] {
        assert!(!m.contains("brew") && !m.contains("install"), "{m}");
    }
    assert!(log.contains("The PDF was built but not checked"), "{log}");
}

#[test]
fn the_setting_parses_and_the_environment_wins() {
    for (s, b) in [("auto", Backend::Auto), ("pdfium", Backend::Pdfium), ("pdftotext", Backend::Pdftotext)] {
        assert_eq!(Backend::parse(s), Some(b));
        assert_eq!(b.as_str(), s);
        assert_eq!(serde_json::to_value(b).unwrap(), serde_json::json!(s));
    }
    assert_eq!(Backend::parse("poppler"), None);
    assert_eq!(Backend::default(), Backend::Auto);
    assert_eq!(pdf_text::SETTING_KEY, "pdf_text.backend");
    assert_eq!(pdf_text::preference_from(Some("pdfium"), Backend::Pdftotext), Backend::Pdfium);
    assert_eq!(pdf_text::preference_from(None, Backend::Pdftotext), Backend::Pdftotext);
    // A typo in the environment is ignored, not fatal.
    assert_eq!(pdf_text::preference_from(Some("nope"), Backend::Pdftotext), Backend::Pdftotext);
}

// ------------------------------------------------------------------ the Pdfium library lookup

#[cfg(unix)]
fn chmod(p: &Path, m: u32) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(p, std::fs::Permissions::from_mode(m)).unwrap();
}

#[cfg(unix)]
fn me() -> u32 {
    use std::os::unix::fs::MetadataExt;
    let t = tempfile::tempdir().unwrap();
    std::fs::metadata(t.path()).unwrap().uid()
}

#[cfg(unix)]
struct Tree(tempfile::TempDir);

#[cfg(unix)]
impl Tree {
    fn new() -> Tree {
        let t = Tree(tempfile::tempdir().unwrap());
        for d in ["app/Contents/MacOS", "app/Contents/Resources", "known", "elsewhere"] {
            std::fs::create_dir_all(t.at(d)).unwrap();
            chmod(&t.at(d), 0o755);
        }
        t
    }
    fn at(&self, rel: &str) -> PathBuf {
        self.0.path().canonicalize().unwrap().join(rel)
    }
    fn lib(&self, dir: &str) -> PathBuf {
        let p = self.at(dir).join(pdf_text::pdfium_library_name());
        std::fs::write(&p, b"not really a library").unwrap();
        chmod(&p, 0o644);
        p
    }
    fn lookup(&self, override_path: Option<PathBuf>) -> PdfiumLookup {
        PdfiumLookup { override_path, exe_dir: Some(self.at("app/Contents/MacOS")), known: vec![self.at("known")], uid: me() }
    }
}

#[cfg(unix)]
#[test]
fn the_pdfium_library_is_found_in_the_documented_order() {
    let t = Tree::new();
    assert!(find_pdfium(&t.lookup(None)).is_err(), "nothing installed");
    let known = t.lib("known");
    assert_eq!(find_pdfium(&t.lookup(None)).unwrap(), known);
    let beside = t.lib("app/Contents/MacOS");
    assert_eq!(find_pdfium(&t.lookup(None)).unwrap(), beside);
    let resources = t.lib("app/Contents/Resources");
    assert_eq!(find_pdfium(&t.lookup(None)).unwrap(), resources, "the app's resources come first");
    let chosen = t.lib("elsewhere");
    assert_eq!(find_pdfium(&t.lookup(Some(chosen.clone()))).unwrap(), chosen, "the override wins");
}

#[cfg(unix)]
#[test]
fn a_library_other_users_could_replace_is_refused() {
    let t = Tree::new();
    let planted = t.lib("known");
    chmod(&t.at("known"), 0o777);
    assert!(find_pdfium(&t.lookup(None)).is_err(), "a world-writable folder");
    chmod(&t.at("known"), 0o755);
    chmod(&planted, 0o666);
    assert!(find_pdfium(&t.lookup(None)).is_err(), "a world-writable library");
    chmod(&planted, 0o644);
    // A bad override is refused, never skipped for another copy.
    let bad = t.lib("elsewhere");
    chmod(&bad, 0o666);
    assert!(find_pdfium(&t.lookup(Some(bad))).is_err());
    assert!(find_pdfium(&t.lookup(Some(PathBuf::from("relative/libpdfium.dylib")))).is_err());
    assert!(find_pdfium(&t.lookup(Some(t.at("elsewhere/none.dylib")))).is_err(), "a missing override is missing");
}

/// The import through Pdfium reads the same lines as pdftotext: the D19 text (here, not in
/// tests/resume_import.rs, so that binary never loads Pdfium and its "nothing installed" cases hold).
#[test]
fn the_import_through_pdfium_reads_as_the_d19_text() {
    use resume::resume_import::{extract, ExtractOpts, Kind};
    if pdfium_backend().is_none() {
        return;
    }
    let opts = ExtractOpts { backend: Some(Backend::Pdfium), ..Default::default() };
    let got = extract(Kind::Pdf, &demo(), &opts).unwrap();
    assert_eq!(got.pages, Some(1));
    assert!(!got.text.contains('\u{c}'));
    let lines = |s: &str| s.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect::<Vec<_>>();
    let d19 = std::fs::read_to_string(root().join("tests/fixtures/sources/demo-resume.txt")).unwrap();
    assert_eq!(lines(&got.text), lines(&d19));
}

// ------------------------------------------------------------------ the call sites

#[test]
fn the_ats_check_and_the_import_go_through_the_backend_interface() {
    let engine = std::fs::read_to_string(root().join("src/core/engine.rs")).unwrap();
    let import = std::fs::read_to_string(root().join("src/core/resume_import.rs")).unwrap();
    for (name, src) in [("engine.rs", &engine), ("resume_import.rs", &import)] {
        assert!(src.contains("pdf_text::"), "{name} reads PDF text through pdf_text");
        assert!(!src.contains("Tool::Pdftotext"), "{name} runs pdftotext itself");
        assert!(!src.contains("pdftotext(&"), "{name} has its own pdftotext helper");
    }
    // The engine still runs the LaTeX engine; the import runs nothing of its own.
    assert!(!import.contains("Command::new("), "resume_import.rs spawns a program itself");
}

/// A hung Pdfium call holds pdfium-render's global lock, so the worker that runs it must not be
/// stacked: while one is still running, the next read fails fast without starting another thread.
#[test]
fn a_hung_pdfium_worker_is_not_stacked_and_later_reads_fail_fast() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};
    static WORKER: pdf_text::OneWorker = pdf_text::OneWorker::new();
    let started = Arc::new(AtomicUsize::new(0));

    // A worker that hangs past the time limit.
    let s = started.clone();
    let slow = WORKER.run(Duration::from_millis(50), move || {
        s.fetch_add(1, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(600));
        Ok("late".to_string())
    });
    assert_eq!(slow, Err(PdfTextError::Timeout));
    assert!(WORKER.busy(), "the hung worker is still running");

    // The next read does not start another worker and does not wait out the limit.
    let s = started.clone();
    let t = Instant::now();
    let next = WORKER.run(Duration::from_secs(5), move || {
        s.fetch_add(1, Ordering::SeqCst);
        Ok("never".to_string())
    });
    assert_eq!(next, Err(PdfTextError::Timeout));
    assert!(t.elapsed() < Duration::from_millis(100), "failed fast, took {:?}", t.elapsed());
    assert_eq!(started.load(Ordering::SeqCst), 1, "no second worker while the first one runs");

    // Once the hung worker ends, reads work again, overlapping ones included.
    let until = Instant::now() + Duration::from_secs(3);
    while WORKER.busy() {
        assert!(Instant::now() < until, "the worker never finished");
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(WORKER.run(Duration::from_secs(1), || Ok("ok".to_string())), Ok("ok".to_string()));
    let both: Vec<_> = (0..2)
        .map(|_| std::thread::spawn(|| WORKER.run(Duration::from_secs(2), || { std::thread::sleep(Duration::from_millis(100)); Ok(1) })))
        .collect();
    for h in both {
        assert_eq!(h.join().unwrap(), Ok(1), "reads within their limit are not refused");
    }
    assert!(!WORKER.busy());
    // A worker that panics frees the slot too.
    let panicked: Result<String, _> = WORKER.run(Duration::from_secs(1), || panic!("pdfium crashed"));
    assert_eq!(panicked, Err(PdfTextError::Unreadable));
    assert!(!WORKER.busy());
}
