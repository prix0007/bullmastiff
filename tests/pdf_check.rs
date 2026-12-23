//! Every built resume is read back (needs tectonic and pdftotext). Fictional data only.

use resume::core::pdf_check::Status;
use resume::engine::{tailor, tailor_best, Paths, TailorOpts};
use std::path::{Path, PathBuf};

const JD: &str = "We need SQL, Python, dbt, React and TypeScript for dashboards and data modeling.";

fn fixture(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").join(name)
}

fn opts() -> TailorOpts {
    TailorOpts { job: "Check Co".into(), headline: None, max_pages: None, engine: Default::default(), build: Default::default(), key: None, role: None, summary_text: None }
}

/// The fixture profile with `from` replaced by `to`, building into `dir`.
fn paths(dir: &Path, edits: &[(&str, &str)]) -> Paths {
    let mut text = std::fs::read_to_string(fixture("profile.toml")).unwrap();
    for (from, to) in edits {
        assert!(text.contains(from), "{from}");
        text = text.replace(from, to);
    }
    let profile = dir.join("profile.toml");
    std::fs::write(&profile, text).unwrap();
    let mut p = Paths::new(&profile, &fixture("lexicon.txt"));
    p.out = dir.join("out");
    p
}

#[test]
fn a_whole_resume_reads_back_from_its_pdf() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = vec![];
    let out = tailor_best(&paths(dir.path(), &[]), JD, &opts(), &mut |l| log.push(l)).unwrap();
    let check = out.report.pdf_check.unwrap();
    assert_eq!(check.status, Status::Passed, "{check:?}");
    assert!(log.iter().any(|l| l.starts_with("PDF check: everything")), "{log:?}");
    assert!(std::fs::read_to_string(&out.report_txt).unwrap().contains("PDF check: everything"));
}

#[test]
fn special_characters_and_typography_are_not_false_alarms() {
    let dir = tempfile::tempdir().unwrap();
    let summary = r#"text = "Zoë's work: R&D at 100%, $5 & #1 in C#/C++ {braces} [lists] a_b ~10 x^2 <tag> | \\path -- \"efficient\" office workflow --- 'quoted' ﬁne ½ … end-to-end cost/benefit résumé naïve, across well-known state-of-the-art long-running customer-facing read-write systems.""#;
    let text = std::fs::read_to_string(fixture("profile.toml")).unwrap();
    let mut edited: Vec<String> = text.lines().map(String::from).collect();
    let mut after_summary = false;
    for l in &mut edited {
        if after_summary && l.starts_with("text = ") {
            *l = summary.to_string();
        }
        after_summary = l == "[[summaries]]";
    }
    let p = paths(dir.path(), &[]);
    std::fs::write(&p.profile, edited.join("\n")).unwrap();
    let check = tailor(&p, JD, &opts(), &mut |_| {}).unwrap().report.pdf_check.unwrap();
    assert_eq!(check.status, Status::Passed, "{check:?}");
}

#[test]
fn text_the_font_cannot_print_is_listed_and_the_resume_is_still_saved() {
    let dir = tempfile::tempdir().unwrap();
    let out = tailor(&paths(dir.path(), &[("company = \"Northwind Analytics\"", "company = \"Northwind 分析\"")]), JD, &opts(), &mut |_| {}).unwrap();
    let check = out.report.pdf_check.clone().unwrap();
    assert_eq!(check.status, Status::Problems);
    assert!(!check.missing.is_empty() && check.missing.iter().all(|m| m.starts_with("company of ")), "{check:?}");
    assert!(out.pdf.exists());
    assert!(out.report.to_text().contains("WARNING: missing or garbled in the PDF: company of "));
}

#[test]
fn a_resume_without_readable_contact_details_is_refused_and_the_last_one_kept() {
    let dir = tempfile::tempdir().unwrap();
    let good = tailor_best(&paths(dir.path(), &[]), JD, &opts(), &mut |_| {}).unwrap();
    let before = std::fs::read(&good.pdf).unwrap();
    let broken = paths(dir.path(), &[("+1 555 0100", "+१ ५५५ ०१००")]);
    for r in [tailor(&broken, JD, &opts(), &mut |_| {}), tailor_best(&broken, JD, &opts(), &mut |_| {})] {
        let Err(e) = r else { panic!("the build was not refused") };
        let e = e.to_string();
        assert!(e.contains("your phone number") && !e.contains("your email") && !e.contains("५५५"), "{e}");
    }
    assert_eq!(std::fs::read(&good.pdf).unwrap(), before);
}

#[test]
fn an_unread_pdf_is_reported_as_not_verified() {
    let dir = tempfile::tempdir().unwrap();
    let p = paths(dir.path(), &[]);
    let jd = dir.path().join("jd.txt");
    std::fs::write(&jd, JD).unwrap();
    let data = dir.path().join("data");
    std::fs::create_dir(&data).unwrap();
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_resume"))
        .env("RESUME_PDF_BACKEND", "pdfium")
        .env("RESUME_PDFIUM_LIB", dir.path().join("none.dylib"))
        .args(["--data-dir".as_ref(), data.as_os_str(), "--profile".as_ref(), p.profile.as_os_str(), "--lexicon".as_ref(), p.lexicon.as_os_str()])
        .args(["tailor", "--job", "Check Co", "--jd"])
        .arg(&jd)
        .output()
        .unwrap();
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
    assert!(out.status.success(), "{text}");
    assert!(text.contains("NOT VERIFIED: the PDF was not read back (this computer has no PDF reader the app can use)."), "{text}");
}

/// A link in an imported profile must not run TeX: `^^7d` is `}` to TeX.
#[test]
fn a_crafted_link_cannot_print_a_local_file() {
    let dir = tempfile::tempdir().unwrap();
    let secret = dir.path().join("secret.txt");
    std::fs::write(&secret, "CANARYTEXT").unwrap();
    let link = format!("**dbt Fundamentals** [cert](https://a.example/^^7d^^5cinput^^7b{}^^7d^^7b)", secret.display());
    let p = paths(dir.path(), &[("**dbt Fundamentals**", &link)]);
    let out = tailor(&p, JD, &opts(), &mut |_| {}).unwrap();
    let text = std::process::Command::new("pdftotext").arg(&out.pdf).arg("-").output().unwrap();
    let text = String::from_utf8_lossy(&text.stdout);
    assert!(text.contains("dbt Fundamentals") && !text.contains("CANARYTEXT"), "{text}");
}
