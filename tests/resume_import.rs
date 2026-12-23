//! Resume import (add-onboarding-sources D10, D11, D13, D19): the fictional fixtures, local
//! extraction per format, the verbatim-only proposer and its fact-guard filter.

use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn sources() -> PathBuf {
    fixtures().join("sources")
}

/// Every file under `dir`, recursively.
fn files_under(dir: &Path) -> Vec<PathBuf> {
    let mut out = vec![];
    for e in std::fs::read_dir(dir).unwrap() {
        let p = e.unwrap().path();
        if p.is_dir() {
            out.extend(files_under(&p));
        } else {
            out.push(p);
        }
    }
    out.sort();
    out
}

const FIXTURES: &[&str] = &[
    "demo-resume.tex",
    "demo-resume.txt",
    "demo-resume.md",
    "demo-resume.pdf",
    "demo-resume.docx",
    "demo-resume.expected.json",
    "blank-profile.toml",
    "scanned.pdf",
    "not-a-pdf.pdf",
    "broken.docx",
    "tracked-changes.docx",
    "latin1.txt",
    "docx/word/document.xml",
];

// ------------------------------------------------------------------ 1.1 fixtures

#[test]
fn every_source_fixture_exists() {
    for f in FIXTURES {
        assert!(sources().join(f).is_file(), "missing tests/fixtures/sources/{f}");
    }
    assert!(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("scripts/make-source-fixtures.sh").is_file());
}

/// The fixtures are fictional (D19): no name, email, phone or employer of the real fixture profile
/// appears in any of them, in their raw bytes or in what extraction makes of them.
#[test]
fn source_fixtures_hold_no_real_profile_value() {
    let p = resume::profile::Profile::load(&fixtures().join("profile.toml")).unwrap();
    // The fixture profile and the source fixtures share one FICTIONAL persona (Jordan Sample,
    // jordan.sample@example.com), so only its phone, employers and links must stay out of them.
    // Real personal data is kept out of every tracked file by scripts/check-personal-data.py.
    let mut needles = vec![p.basics.phone.clone()];
    needles.extend(p.experience.iter().map(|r| r.company.clone()));
    needles.extend(p.basics.links.iter().map(|l| l.label.clone()));
    needles.retain(|n| n.len() >= 3);
    needles.sort();
    needles.dedup();
    let files = files_under(&sources());
    assert!(files.len() >= FIXTURES.len(), "{files:?}");
    for f in files {
        let bytes = std::fs::read(&f).unwrap();
        let raw = String::from_utf8_lossy(&bytes).to_lowercase();
        for n in &needles {
            assert!(!raw.contains(&n.to_lowercase()), "{} contains a real profile value", f.display());
        }
    }
}

#[test]
fn the_pdf_fixture_reads_as_the_d19_text() {
    let out = std::process::Command::new("pdftotext").arg(sources().join("demo-resume.pdf")).arg("-").output().expect("pdftotext");
    let pdf = String::from_utf8(out.stdout).unwrap();
    let txt = std::fs::read_to_string(sources().join("demo-resume.txt")).unwrap();
    let lines = |s: &str| s.lines().map(str::trim).filter(|l| !l.is_empty() && *l != "\u{c}").map(String::from).collect::<Vec<_>>();
    assert_eq!(lines(&pdf.replace('\u{c}', "\n")), lines(&txt));
}

// ------------------------------------------------------------------ 1.4 extraction

use resume::resume_import::{extract, is_verbatim, sniff, ws_norm, ExtractOpts, Extracted, ImportError, Kind};
use std::time::Duration;

fn d19_text() -> String {
    std::fs::read_to_string(sources().join("demo-resume.txt")).unwrap()
}

fn read(kind: Kind, path: &Path) -> Result<Extracted, ImportError> {
    sniff(kind, path)?;
    extract(kind, path, &ExtractOpts::default())
}

fn nonempty_lines(s: &str) -> Vec<String> {
    s.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect()
}

/// A temp file with `bytes`, named `name`.
fn temp_file(dir: &tempfile::TempDir, name: &str, bytes: &[u8]) -> PathBuf {
    let p = dir.path().join(name);
    std::fs::write(&p, bytes).unwrap();
    p
}

/// A DOCX whose word/document.xml is `xml` (plus `extra` empty entries).
fn docx_with(dir: &tempfile::TempDir, name: &str, xml: &str, extra: usize) -> PathBuf {
    use std::io::Write;
    let p = dir.path().join(name);
    let mut z = zip::ZipWriter::new(std::fs::File::create(&p).unwrap());
    let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    z.start_file("[Content_Types].xml", o).unwrap();
    z.write_all(b"<Types/>").unwrap();
    for i in 0..extra {
        z.start_file(format!("pad/{i}.xml"), o).unwrap();
    }
    z.start_file("word/document.xml", o).unwrap();
    z.write_all(xml.as_bytes()).unwrap();
    z.finish().unwrap();
    p
}

/// A directory holding an executable `pdftotext` shell script with `body`.
fn fake_pdftotext(dir: &tempfile::TempDir, body: &str) -> std::ffi::OsString {
    use std::os::unix::fs::PermissionsExt;
    let bin = dir.path().join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let p = bin.join("pdftotext");
    std::fs::write(&p, format!("#!/bin/sh\n{body}\n")).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::ffi::OsString::from(format!("{}:/bin:/usr/bin", bin.display()))
}

#[test]
fn kinds_come_from_the_extension() {
    assert_eq!(Kind::from_name("Resume.PDF"), Some(Kind::Pdf));
    assert_eq!(Kind::from_name("a.b.docx"), Some(Kind::Docx));
    assert_eq!(Kind::from_name("notes.TXT"), Some(Kind::Txt));
    assert_eq!(Kind::from_name("cv.md"), Some(Kind::Md));
    for bad in ["notes.rtf", "cv.doc", "cv", "pdf", "cv.pdf.exe"] {
        assert_eq!(Kind::from_name(bad), None, "{bad}");
    }
}

#[test]
fn txt_and_md_are_the_file_itself() {
    assert_eq!(read(Kind::Txt, &sources().join("demo-resume.txt")).unwrap(), Extracted { text: d19_text(), pages: None });
    let md = read(Kind::Md, &sources().join("demo-resume.md")).unwrap();
    assert_eq!(md.text, std::fs::read_to_string(sources().join("demo-resume.md")).unwrap());
    // A lone CR (old Mac line endings) is a line end too.
    let dir0 = tempfile::tempdir().unwrap();
    let cr = d19_text().replace('\n', "\r");
    assert_eq!(read(Kind::Txt, &temp_file(&dir0, "cr.txt", cr.as_bytes())).unwrap().text, d19_text());
    // A BOM is removed and CRLF becomes LF.
    let dir = tempfile::tempdir().unwrap();
    let crlf = format!("\u{feff}{}", d19_text().replace('\n', "\r\n"));
    assert_eq!(read(Kind::Txt, &temp_file(&dir, "crlf.txt", crlf.as_bytes())).unwrap().text, d19_text());
}

#[test]
fn pdf_goes_through_pdftotext() {
    let got = read(Kind::Pdf, &sources().join("demo-resume.pdf")).unwrap();
    assert_eq!(got.pages, Some(1));
    assert!(!got.text.contains('\u{c}'));
    assert_eq!(nonempty_lines(&got.text), nonempty_lines(&d19_text()));
}

#[test]
fn docx_is_the_text_of_document_xml() {
    let got = read(Kind::Docx, &sources().join("demo-resume.docx")).unwrap();
    assert_eq!(got.pages, None);
    assert_eq!(got.text, d19_text());
}

#[test]
fn docx_tracked_deletions_and_field_codes_are_never_read() {
    let got = read(Kind::Docx, &sources().join("tracked-changes.docx")).unwrap();
    assert!(!got.text.contains("Invented"), "{}", got.text);
    assert!(got.text.contains("Data Analyst, Example Analytics | Jan 2021 – Present\n"), "{}", got.text);
}

#[test]
fn docx_tabs_breaks_and_entities() {
    let dir = tempfile::tempdir().unwrap();
    let xml = r#"<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>R&amp;D at Example &lt;Labs&gt;</w:t><w:tab/><w:t>2020</w:t><w:br/><w:t>Second line of the same paragraph, long enough</w:t></w:r></w:p><w:p><w:r><w:t>Third</w:t></w:r></w:p></w:body></w:document>"#;
    let got = read(Kind::Docx, &docx_with(&dir, "e.docx", xml, 0)).unwrap();
    assert_eq!(got.text, "R&D at Example <Labs>\t2020\nSecond line of the same paragraph, long enough\nThird\n");
}

#[test]
fn content_must_match_the_name() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(sniff(Kind::Pdf, &sources().join("not-a-pdf.pdf")), Err(ImportError::UnsupportedType));
    assert_eq!(sniff(Kind::Docx, &sources().join("broken.docx")), Err(ImportError::UnsupportedType));
    assert_eq!(sniff(Kind::Docx, &sources().join("demo-resume.pdf")), Err(ImportError::UnsupportedType));
    assert_eq!(sniff(Kind::Txt, &sources().join("latin1.txt")), Err(ImportError::UnsupportedType));
    assert_eq!(sniff(Kind::Md, &temp_file(&dir, "nul.md", b"Jordan Sample\0 has a NUL byte in this text file")), Err(ImportError::UnsupportedType));
    // %PDF- may come after a little junk, within the first 1,024 bytes.
    let mut late = vec![b' '; 1000];
    late.extend_from_slice(b"%PDF-1.4");
    assert_eq!(sniff(Kind::Pdf, &temp_file(&dir, "late.pdf", &late)), Ok(()));
    let mut too_late = vec![b' '; 1020];
    too_late.extend_from_slice(b"%PDF-1.4");
    assert_eq!(sniff(Kind::Pdf, &temp_file(&dir, "too-late.pdf", &too_late)), Err(ImportError::UnsupportedType));
    for (k, f) in [(Kind::Pdf, "demo-resume.pdf"), (Kind::Docx, "demo-resume.docx"), (Kind::Txt, "demo-resume.txt"), (Kind::Md, "demo-resume.md")] {
        assert_eq!(sniff(k, &sources().join(f)), Ok(()), "{f}");
    }
}

#[test]
fn a_scan_has_no_text_and_a_huge_file_too_much() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(read(Kind::Pdf, &sources().join("scanned.pdf")), Err(ImportError::NoText));
    assert_eq!(read(Kind::Txt, &temp_file(&dir, "short.txt", "Jordan Sample   \n\n  tiny  ".as_bytes())), Err(ImportError::NoText));
    let huge = "word ".repeat(40_001);
    assert_eq!(read(Kind::Txt, &temp_file(&dir, "huge.txt", huge.as_bytes())), Err(ImportError::TooMuchText));
}

#[test]
fn a_docx_with_too_many_entries_is_unreadable() {
    let dir = tempfile::tempdir().unwrap();
    let xml = "<w:document><w:body><w:p><w:r><w:t>Jordan Sample, a resume with enough text to read in it</w:t></w:r></w:p></w:body></w:document>";
    let p = docx_with(&dir, "many.docx", xml, 2_001);
    assert_eq!(sniff(Kind::Docx, &p).and_then(|()| extract(Kind::Docx, &p, &ExtractOpts::default())), Err(ImportError::Unreadable));
}

#[test]
fn pdftotext_missing_failing_or_slow() {
    let dir = tempfile::tempdir().unwrap();
    let pdf = sources().join("demo-resume.pdf");
    let empty = dir.path().join("empty-bin");
    std::fs::create_dir_all(&empty).unwrap();
    let missing = ExtractOpts { search_path: Some(empty.into_os_string()), ..Default::default() };
    assert_eq!(extract(Kind::Pdf, &pdf, &missing), Err(ImportError::ExtractorMissing));
    assert_eq!(ImportError::ExtractorMissing.status(), 503);
    assert_eq!(ImportError::ExtractorMissing.message(), "PDF reading isn't available. Upload a DOCX or TXT instead.");

    let failing = ExtractOpts { search_path: Some(fake_pdftotext(&dir, "exit 3")), ..Default::default() };
    assert_eq!(extract(Kind::Pdf, &pdf, &failing), Err(ImportError::Unreadable));

    let slow_dir = tempfile::tempdir().unwrap();
    let slow = ExtractOpts { search_path: Some(fake_pdftotext(&slow_dir, "sleep 30")), timeout: Duration::from_millis(500), ..Default::default() };
    let t = std::time::Instant::now();
    assert_eq!(extract(Kind::Pdf, &pdf, &slow), Err(ImportError::ExtractTimeout));
    assert!(t.elapsed() < Duration::from_secs(10), "{:?}", t.elapsed());
}

#[test]
fn the_extractor_gets_only_path_and_the_documented_flags() {
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("seen.txt");
    let script = format!("env > '{o}.env'\necho \"$@\" > '{o}'\nprintf 'Jordan Sample has a resume with plenty of readable text in it.\\f'", o = out.display());
    let opts = ExtractOpts { search_path: Some(fake_pdftotext(&dir, &script)), ..Default::default() };
    let got = extract(Kind::Pdf, &sources().join("demo-resume.pdf"), &opts).unwrap();
    assert_eq!(got.pages, Some(1));
    let args = std::fs::read_to_string(&out).unwrap();
    assert!(args.starts_with("-enc UTF-8 -eol unix -q -l 10 ") && args.trim_end().ends_with(" -"), "{args}");
    assert!(!args.contains("-layout"));
    let env = std::fs::read_to_string(format!("{}.env", out.display())).unwrap();
    let names: Vec<&str> = env.lines().filter_map(|l| l.split_once('=').map(|(k, _)| k)).filter(|k| !matches!(*k, "PWD" | "SHLVL" | "_" | "OLDPWD")).collect();
    assert_eq!(names, vec!["PATH"], "{env}");
}

/// verify-main: a LaTeX-made PDF comes out of pdftotext with ligature characters ("traﬀic",
/// "eﬃcient", "workﬂow"). They are read as their letters, so imported bullets and skills match
/// "traffic", "efficient" and "workflow" (keyword matching, ATS) instead of keeping U+FB00..FB06.
#[test]
fn pdf_ligatures_are_read_as_their_letters() {
    let dir = tempfile::tempdir().unwrap();
    let script = "printf 'Riley Fernsby serving steady tra\\357\\254\\200ic, e\\357\\254\\203cient work\\357\\254\\202ow, \\357\\254\\201rst, ba\\357\\254\\204e, \\357\\254\\205ory and \\357\\254\\206ack.\\f'";
    let opts = ExtractOpts { search_path: Some(fake_pdftotext(&dir, script)), ..Default::default() };
    let got = extract(Kind::Pdf, &sources().join("demo-resume.pdf"), &opts).unwrap();
    assert!(got.text.contains("steady traffic, efficient workflow, first, baffle, story and stack."), "{:?}", got.text);
    assert!(!got.text.chars().any(|c| ('\u{fb00}'..='\u{fb06}').contains(&c)), "{:?}", got.text);
}

#[test]
fn whitespace_normalisation_and_the_verbatim_rule() {
    assert_eq!(ws_norm("  Data\u{a0}Analyst,\n\t Example\u{200b} Analytics  "), "Data Analyst, Example Analytics");
    let text = "Junior Analyst, Sample\nRetail Co | Jun 2018 – Dec 2020";
    assert!(is_verbatim("Sample Retail Co", text));
    assert!(is_verbatim(" Junior   Analyst ", text));
    assert!(!is_verbatim("sample retail co", text), "case-sensitive");
    assert!(!is_verbatim("Senior Analyst", text));
    assert!(!is_verbatim(" \n ", text));
}

// ------------------------------------------------------------------ 1.5 the proposer

use resume::keywords::Lexicon;
use resume::profile::Profile;
use resume::resume_import::{normalise_text, passes_filter, propose, with_status, Candidate, Fields, Proposal, Section};
use serde_json::{json, Value};

fn lexicon() -> Lexicon {
    Lexicon::load(&fixtures().join("lexicon.txt"), &[]).unwrap()
}

fn blank() -> Profile {
    Profile::load(&sources().join("blank-profile.toml")).unwrap()
}

/// The golden projection: {id, section, field, value, fields, parent, default_checked}.
fn golden_view(ps: &[Proposal]) -> Value {
    Value::Array(
        ps.iter()
            .map(|p| {
                let c = &p.candidate;
                json!({"id": c.id, "section": c.section, "field": c.field, "value": c.value, "fields": c.fields, "parent": c.parent, "default_checked": p.default_checked})
            })
            .collect(),
    )
}

fn golden() -> Value {
    serde_json::from_str(&std::fs::read_to_string(sources().join("demo-resume.expected.json")).unwrap()).unwrap()
}

fn proposals_of(file: &str, kind: Kind) -> (String, Vec<Proposal>, usize, Vec<String>) {
    let text = read(kind, &sources().join(file)).unwrap().text;
    let c = propose(&text, &lexicon());
    let ps = with_status(&c.proposals, &blank());
    (text, ps, c.dropped, c.notes)
}

#[test]
fn txt_md_and_docx_give_exactly_the_golden_proposals() {
    for (file, kind) in [("demo-resume.txt", Kind::Txt), ("demo-resume.md", Kind::Md), ("demo-resume.docx", Kind::Docx)] {
        let (_, ps, dropped, notes) = proposals_of(file, kind);
        assert_eq!(golden_view(&ps), golden(), "{file}");
        assert_eq!((dropped, notes), (0, vec![]), "{file}");
    }
}

#[test]
fn the_pdf_holds_every_golden_proposal() {
    let (text, ps, _, _) = proposals_of("demo-resume.pdf", Kind::Pdf);
    for g in golden().as_array().unwrap() {
        assert!(
            ps.iter().any(|p| json!(p.candidate.section) == g["section"] && p.candidate.field == g["field"] && p.candidate.value == g["value"]),
            "missing {g}"
        );
    }
    for p in &ps {
        assert!(passes_filter(&p.candidate, &text, &lexicon()), "{p:?}");
    }
}

#[test]
fn statuses_excerpts_and_matches_follow_the_contract() {
    let contract: Value = serde_json::from_str(&std::fs::read_to_string(root().join("tests/fixtures/sources/contract/import-doc.json")).unwrap()).unwrap();
    let (_, ps, _, _) = proposals_of("demo-resume.txt", Kind::Txt);
    let got = serde_json::to_value(&ps).unwrap();
    assert_eq!(got, contract["proposals"]);
}

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

/// Every proposal of every fixture is verbatim: `value` and the non-derived `fields` strings.
#[test]
fn every_value_of_every_fixture_is_verbatim() {
    let files = [
        ("demo-resume.txt", Kind::Txt),
        ("demo-resume.md", Kind::Md),
        ("demo-resume.docx", Kind::Docx),
        ("demo-resume.pdf", Kind::Pdf),
        ("tracked-changes.docx", Kind::Docx),
    ];
    let lex = lexicon();
    let mut seen = 0;
    for (file, kind) in files {
        let text = read(kind, &sources().join(file)).unwrap().text;
        seen += assert_all_verbatim(file, &text, &lex);
    }
    seen += assert_all_verbatim("messy", &messy(), &lex);
    assert!(seen >= 17 * 5, "{seen}");
}

fn assert_all_verbatim(name: &str, text: &str, lex: &Lexicon) -> usize {
    let c = propose(text, lex);
    for p in &c.proposals {
        assert!(is_verbatim(&p.value, text), "{name}: {p:?}");
        for s in non_derived(p) {
            assert!(is_verbatim(&s, text), "{name}: {s:?} of {p:?}");
        }
    }
    c.proposals.len()
}

/// Strings in `fields` that are not D13 derivations (link URLs and labels are).
fn non_derived(c: &Candidate) -> Vec<String> {
    match &c.fields {
        None | Some(Fields::Link { .. }) => vec![],
        Some(Fields::Role { title, company, dates, location }) => [title, company, dates, location].into_iter().filter(|s| !s.is_empty()).cloned().collect(),
        Some(Fields::Entry { school, degree, dates, location }) => [school, degree, dates, location].into_iter().filter(|s| !s.is_empty()).cloned().collect(),
        Some(Fields::Group { category, items }) => std::iter::once(category).chain(items).cloned().collect(),
        Some(Fields::Project { name, stack, dates, link }) => [name, stack, dates, link].into_iter().filter(|s| !s.is_empty()).cloned().collect(),
    }
}

/// A second fictional resume that exercises the other rules.
fn messy() -> String {
    "\
Casey Example
Riverton, Oregon, Westland   casey@example.org   555-010-0123
See http://old.example.org and https://www.linkedin.com/in/casey-example/, plus https://casey.example.net.
Also https://talks.example.net and github.com/casey-example/notes.

## Work History:
Example Labs
Research Assistant | 2019 - 2020
- Ran the weekly lab inventory and kept the
  sample log up to date for the whole team
- Wrote setup notes
Analyst at Sample Bank — 03/2020 to Present
Reviewed daily loan reports for the risk team every morning
Prepared short summaries for the monthly review

Education
Westland Polytechnic
Diploma in Data Studies, 2016
Riverton College | Certificate in Writing | 2015 – 2016 | Riverton, Oregon

Technical Skills
Spreadsheets • Statistics
Report writing

Certifications
Something we never propose
"
    .to_string()
}

#[test]
fn the_other_rules_on_a_messier_resume() {
    let c = propose(&messy(), &lexicon());
    let by = |section: Section, field: &str| c.proposals.iter().filter(|p| p.section == section && p.field == field).cloned().collect::<Vec<_>>();
    assert_eq!(by(Section::Basics, "name")[0].value, "Casey Example");
    assert_eq!(by(Section::Basics, "email")[0].value, "casey@example.org");
    assert_eq!(by(Section::Basics, "phone")[0].value, "555-010-0123");
    assert_eq!(by(Section::Basics, "location")[0].value, "Riverton, Oregon, Westland");
    let links: Vec<(String, String)> = c.proposals.iter().filter(|p| p.section == Section::Links).map(|p| (p.field.clone(), p.value.clone())).collect();
    assert_eq!(
        links,
        vec![
            ("linkedin".to_string(), "https://www.linkedin.com/in/casey-example/".to_string()),
            ("portfolio".to_string(), "https://casey.example.net".to_string()),
            ("other".to_string(), "https://talks.example.net".to_string()),
            ("github".to_string(), "github.com/casey-example/notes".to_string()),
        ]
    );
    assert_eq!(c.dropped, 1, "the http:// link");
    assert!(c.notes.contains(&"1 link starts with http:// and was not proposed; add it with https:// yourself.".to_string()), "{:?}", c.notes);
    let roles = by(Section::Roles, "role");
    assert_eq!(roles.len(), 2, "{roles:?}");
    assert_eq!(roles[0].fields, Some(Fields::Role { title: "Research Assistant".into(), company: "Example Labs".into(), dates: "2019 - 2020".into(), location: String::new() }));
    assert_eq!(roles[0].value, "Example Labs Research Assistant | 2019 - 2020");
    assert_eq!(roles[1].fields, Some(Fields::Role { title: "Analyst".into(), company: "Sample Bank".into(), dates: "03/2020 to Present".into(), location: String::new() }));
    let bullets = by(Section::Roles, "bullet");
    let texts: Vec<(&str, &str)> = bullets.iter().map(|b| (b.parent.as_deref().unwrap(), b.value.as_str())).collect();
    assert_eq!(
        texts,
        vec![
            (roles[0].id.as_str(), "Ran the weekly lab inventory and kept the sample log up to date for the whole team"),
            (roles[0].id.as_str(), "Wrote setup notes"),
            (roles[1].id.as_str(), "Reviewed daily loan reports for the risk team every morning"),
            (roles[1].id.as_str(), "Prepared short summaries for the monthly review"),
        ]
    );
    let edu = by(Section::Education, "entry");
    assert_eq!(
        edu.iter().map(|e| e.fields.clone().unwrap()).collect::<Vec<_>>(),
        vec![
            Fields::Entry { school: "Westland Polytechnic".into(), degree: "Diploma in Data Studies, 2016".into(), dates: "2016".into(), location: String::new() },
            Fields::Entry { school: "Riverton College".into(), degree: "Certificate in Writing".into(), dates: "2015 – 2016".into(), location: "Riverton, Oregon".into() },
        ]
    );
    let skills = by(Section::Skills, "group");
    assert_eq!(skills.len(), 1);
    assert_eq!(skills[0].fields, Some(Fields::Group { category: "Technical Skills".into(), items: vec!["Spreadsheets".into(), "Statistics".into(), "Report writing".into()] }));
    // A Certifications section is read too (left-1 part 2): each line is one certification.
    let certs = by(Section::Certifications, "certification");
    assert_eq!(certs.iter().map(|c| c.value.as_str()).collect::<Vec<_>>(), vec!["Something we never propose"]);
    // Ids run p1.. in order: basics, links, roles with their bullets, education, skills.
    let ids: Vec<&str> = c.proposals.iter().map(|p| p.id.as_str()).collect();
    let want: Vec<String> = (1..=c.proposals.len()).map(|i| format!("p{i}")).collect();
    assert_eq!(ids, want);
}

#[test]
fn no_experience_section_is_noted() {
    let c = propose("Jordan Sample\njordan.sample@example.com\n\nSkills\nLanguages: Python, SQL, R\n", &lexicon());
    assert!(c.notes.contains(&"No Experience section was found.".to_string()), "{:?}", c.notes);
    assert!(!c.proposals.iter().any(|p| p.section == Section::Roles));
}

// The four D13 derivations, each by name (the first name is in tests/sources_api.rs, where it is applied).

#[test]
fn d13_a_bare_link_gets_https_in_front() {
    let c = propose(&d19_text(), &lexicon());
    let li = c.proposals.iter().find(|p| p.field == "linkedin").unwrap();
    assert_eq!(li.value, "linkedin.com/in/demo-jordan-sample");
    assert!(matches!(&li.fields, Some(Fields::Link { url, .. }) if url == "https://linkedin.com/in/demo-jordan-sample"));
    let full = c.proposals.iter().find(|p| p.field == "portfolio").unwrap();
    assert!(matches!(&full.fields, Some(Fields::Link { url, .. }) if url == &full.value));
}

#[test]
fn d13_a_link_label_comes_from_its_url() {
    let c = propose(&messy(), &lexicon());
    let li = c.proposals.iter().find(|p| p.field == "linkedin").unwrap();
    assert!(matches!(&li.fields, Some(Fields::Link { label, .. }) if label == "linkedin.com/in/casey-example"));
}

#[test]
fn d13_a_skills_category_without_a_prefix_is_the_heading() {
    let c = propose(&messy(), &lexicon());
    let g = c.proposals.iter().find(|p| p.section == Section::Skills).unwrap();
    assert!(matches!(&g.fields, Some(Fields::Group { category, .. }) if category == "Technical Skills"));
    assert!(is_verbatim("Technical Skills", &messy()));
}

#[test]
fn http_links_are_never_proposed() {
    let c = propose("Jordan Sample\nhttp://blog.example.com | http://jordan.example.com\n\nSkills\nLanguages: Python, SQL, R\n", &lexicon());
    assert!(!c.proposals.iter().any(|p| p.section == Section::Links), "{:?}", c.proposals);
    assert_eq!(c.dropped, 2);
    assert!(c.notes.contains(&"2 links start with http:// and were not proposed; add them with https:// yourself.".to_string()), "{:?}", c.notes);
}

#[test]
fn the_filter_refuses_anything_not_in_the_text() {
    let text = d19_text();
    let c = propose(&text, &lexicon());
    let mut role = c.proposals.iter().find(|p| p.field == "role").unwrap().clone();
    assert!(passes_filter(&role, &text, &lexicon()));
    role.fields = Some(Fields::Role { title: "Chief Data Officer".into(), company: "Example Analytics".into(), dates: "Jan 2021 – Present".into(), location: String::new() });
    assert!(!passes_filter(&role, &text, &lexicon()));
    let mut bullet = c.proposals.iter().find(|p| p.field == "bullet").unwrap().clone();
    bullet.value = "Built a weekly sales dashboard in SQL, Python and Kubernetes".into();
    assert!(!passes_filter(&bullet, &text, &lexicon()));
    bullet.value = "Built a weekly\u{7}sales".into();
    assert!(!passes_filter(&bullet, &text, &lexicon()));
}

#[test]
fn statuses_against_an_existing_profile() {
    let raw = std::fs::read_to_string(sources().join("blank-profile.toml"))
        .unwrap()
        .replace("experience = []\nskills = []\n", "")
        .replace("name = \"Your Name\"", "name = \"Jordan Sample\"")
        .replace("links = []", "links = [{ label = \"github.com/someone-else\", url = \"https://github.com/someone-else\" }, { label = \"Site\", url = \"https://jordan.example.com/\" }]")
        + "\n[[experience]]\ntitle = \"Junior Analyst\"\ncompany = \"Sample Retail Co\"\nlocation = \"\"\ndates = \"Jun 2018 – Dec 2020\"\n[[experience.bullets]]\ntext = \"Prepared monthly inventory reports in Excel\"\n\n[[skills]]\ncategory = \"Languages\"\nitems = [\"Python\", \"SQL\"]\n\n[[skills]]\ncategory = \"Tools\"\nitems = [\"Excel\", \"Tableau\", \"Git\"]\n\n[[education]]\nschool = \"Sample State University\"\nlocation = \"\"\ndegree = \"B.S. in Statistics\"\ndates = \"2014 – 2018\"\n";
    let profile = Profile::parse(&raw).unwrap();
    let c = propose(&d19_text(), &lexicon());
    let ps = with_status(&c.proposals, &profile);
    let st = |id: &str| {
        let p = ps.iter().find(|p| p.candidate.id == id).unwrap();
        (serde_json::to_value(p.status).unwrap().as_str().unwrap().to_string(), p.current.clone(), p.default_checked)
    };
    assert_eq!(st("p1"), ("same".into(), None, false), "name");
    assert_eq!(st("p6"), ("replaces".into(), Some("https://github.com/someone-else".into()), false), "github");
    assert_eq!(st("p7"), ("same".into(), None, false), "portfolio");
    assert_eq!(st("p5"), ("new".into(), None, true), "linkedin");
    assert_eq!(st("p12"), ("same".into(), None, false), "existing role");
    assert_eq!(st("p13"), ("same".into(), None, false), "existing bullet of a same role");
    assert_eq!(st("p14"), ("new".into(), None, true), "a new bullet of a same role starts ticked");
    assert_eq!(st("p9"), ("new".into(), None, true), "new roles start ticked (a user decision, 2026-12-09)");
    assert_eq!(st("p15"), ("same".into(), None, false), "education");
    assert_eq!(st("p16"), ("merges".into(), None, true), "Languages misses R");
    assert_eq!(st("p17"), ("same".into(), None, false), "Tools has every item");
}

// ------------------------------------------------------------------ a real PDF's layout (fix-b)
//
// pdftotext of a two-column-free, two-page resume: a headline under the name, a wrapped Summary,
// skills whose lines wrap, and roles laid out as Title / blank / Dates / blank / Company /
// Location with wrapped bullets. The fixture is fictional; the layout is the one a user's real
// resume came out in, which imported only basics, links and broken skills groups.

fn layout_text() -> String {
    std::fs::read_to_string(sources().join("pdf-layout-resume.txt")).unwrap()
}

/// The proposals as JSON (section, field, value, fields, parent, check), so these tests read the
/// wire shape the review UI gets.
fn wire(text: &str) -> (Vec<Value>, usize, Vec<String>) {
    let c = propose(text, &lexicon());
    (c.proposals.iter().map(|p| serde_json::to_value(p).unwrap()).collect(), c.dropped, c.notes)
}

fn of<'a>(ps: &'a [Value], section: &str) -> Vec<&'a Value> {
    ps.iter().filter(|p| p["section"] == section && p["field"] != "bullet").collect()
}

fn bullets_of<'a>(ps: &'a [Value], role: &Value) -> Vec<&'a str> {
    ps.iter().filter(|p| p["field"] == "bullet" && p["parent"] == role["id"]).map(|p| p["value"].as_str().unwrap()).collect()
}

#[test]
fn layout_summary_is_one_paragraph_of_its_wrapped_lines() {
    let (ps, _, _) = wire(&layout_text());
    let s = of(&ps, "summary");
    assert_eq!(s.len(), 1, "{ps:#?}");
    assert_eq!(s[0]["field"], "summary");
    assert_eq!(
        s[0]["value"],
        "Frontend Engineer with 6 years of experience building fast, accessible web apps for data-heavy products. Owns Lumen, a sample analytics dashboard, with deep expertise in server-side rendering (SSR), design systems, and accessibility. Uses AI-assisted tools daily and has shipped an LLM-powered feature end to end."
    );
}

#[test]
fn layout_the_line_under_the_name_is_the_headline() {
    let (ps, _, _) = wire(&layout_text());
    let h = of(&ps, "headline");
    assert_eq!(h.len(), 1, "{ps:#?}");
    assert_eq!((h[0]["field"].as_str(), h[0]["value"].as_str()), (Some("headline"), Some("Frontend Engineer (React, TypeScript)")));
    // A contact line under the name is never a headline.
    let (ps, _, _) = wire(&d19_text());
    assert!(of(&ps, "headline").is_empty(), "{ps:#?}");
}

#[test]
fn layout_four_roles_with_title_company_location_dates_and_joined_bullets() {
    let (ps, dropped, notes) = wire(&layout_text());
    let roles = of(&ps, "roles");
    let f: Vec<(&str, &str, &str, &str)> = roles
        .iter()
        .map(|r| {
            let f = &r["fields"];
            (f["title"].as_str().unwrap(), f["company"].as_str().unwrap(), f["dates"].as_str().unwrap(), f["location"].as_str().unwrap())
        })
        .collect();
    assert_eq!(
        f,
        vec![
            ("Frontend Engineer", "Northwind Labs", "March 2024 – Present", "Lisbon, Portugal"),
            ("Software Engineer", "Contoso Systems", "June 2021 – February 2024", "Porto, Portugal"),
            ("Junior Developer", "Fabrikam Software", "January 2020 – May 2021", "Braga, Portugal"),
            ("Open Source Program", "Kestrel Commons", "August 2019 – December 2019", "Remote"),
        ]
    );
    assert_eq!(
        bullets_of(&ps, roles[0]),
        vec![
            "Lead frontend development of Lumen, a sample analytics dashboard serving steady traffic; also delivered as a white-label build for two partner teams",
            "Reduced JavaScript bundle size from 1.2 MB to 850 KB (29% reduction) via code splitting, virtualization, and query caching, improving page load time and Core Web Vitals",
            "Built an accessible design system of 40 components used across 3 products",
        ]
    );
    // A bullet cut by a page break (a blank line, then a lower-case line) is joined too.
    assert_eq!(
        bullets_of(&ps, roles[1]),
        vec!["Shipped a server-side rendered marketing site with Next.js that cut time to first byte by 40% across the main landing pages", "Wrote end-to-end tests in Playwright for the checkout flow"]
    );
    assert_eq!(bullets_of(&ps, roles[2]).len(), 2);
    assert_eq!(bullets_of(&ps, roles[2])[1], "Fixed accessibility issues found in a WCAG audit across 12 pages, raising the audit score from 61 to 94");
    assert_eq!(bullets_of(&ps, roles[3]), vec!["Maintained the docs site and triaged 120 issues for a sample open source library"]);
    // Neither "Open Source Program" nor "Kestrel Commons" reads as a title or a company: the
    // role is proposed with the section's order (title first) as the guess, and flagged.
    assert_eq!(roles[3]["check"], "title_or_company");
    for r in &roles[..3] {
        assert!(r.get("check").is_none_or(Value::is_null), "{r}");
    }
    assert_eq!(dropped, 0);
    assert!(!notes.iter().any(|n| n.contains("Couldn't tell")), "{notes:?}");
    assert!(notes.iter().any(|n| n == "Check the title and company of 1 role: we weren't sure which is which."), "{notes:?}");
}

#[test]
fn layout_wrapped_skill_lines_join_their_group() {
    let (ps, _, _) = wire(&layout_text());
    let groups: Vec<(String, Vec<String>)> = of(&ps, "skills")
        .iter()
        .map(|g| (g["fields"]["category"].as_str().unwrap().to_string(), g["fields"]["items"].as_array().unwrap().iter().map(|i| i.as_str().unwrap().to_string()).collect()))
        .collect();
    let cats: Vec<&str> = groups.iter().map(|g| g.0.as_str()).collect();
    assert_eq!(cats, vec!["Languages", "Frontend", "Testing", "AI & LLMs", "Tools & Platforms"]);
    assert_eq!(groups[0].1, vec!["TypeScript", "JavaScript (ES6+)", "HTML5", "CSS3", "Go", "SQL"]);
    assert_eq!(groups[1].1, vec!["React", "Next.js", "Vite", "Webpack", "accessibility (a11y, WCAG)", "server-side rendering (SSR)", "code splitting"]);
    assert_eq!(groups[3].1, vec!["Claude Code", "prompt engineering", "AI-assisted development", "prompt caching", "LLM cost optimization"]);
    assert_eq!(groups[4].1, vec!["Git", "GitHub Actions (CI/CD)", "Docker"]);
}

#[test]
fn layout_education_in_the_same_layout() {
    let (ps, _, _) = wire(&layout_text());
    let e = of(&ps, "education");
    assert_eq!(e.len(), 1, "{ps:#?}");
    assert_eq!(e[0]["fields"], json!({"school": "Westbrook University", "degree": "B.Sc. in Computer Science", "dates": "2015 – 2019", "location": "Lisbon, Portugal"}));
}

#[test]
fn layout_every_value_is_verbatim_and_passes_the_filter() {
    let text = layout_text();
    let c = propose(&text, &lexicon());
    assert!(assert_all_verbatim("pdf-layout", &text, &lexicon()) >= 25);
    for p in &c.proposals {
        assert!(passes_filter(p, &text, &lexicon()), "{p:?}");
    }
}

#[test]
fn layout_headline_and_summary_replace_the_blank_profiles_stand_ins() {
    let c = propose(&layout_text(), &lexicon());
    let ps = with_status(&c.proposals, &blank());
    let get = |section: &str| ps.iter().find(|p| json!(p.candidate.section) == section).unwrap();
    for (section, stand_in) in [("headline", "Your headline"), ("summary", "A short summary about you.")] {
        let p = get(section);
        assert_eq!((json!(p.status), p.current.as_deref(), p.default_checked), (json!("replaces"), Some(stand_in), true), "{section}");
    }
}

/// One role in each of the other common layouts.
fn one_role(experience: &str) -> (Vec<Value>, usize, Vec<String>) {
    wire(&format!("Riley Fernsby\nriley.fernsby@example.com\n\nExperience\n{experience}\n"))
}

#[test]
fn layout_variants_title_company_order_and_dates_on_the_same_line() {
    let variants = [
        ("company first, then title", "Northwind Labs\n\nFrontend Engineer\n\nMarch 2024 – Present\n• Built the sample dashboard in React"),
        ("company | location, then title | dates", "Northwind Labs | Lisbon, Portugal\nFrontend Engineer | March 2024 – Present\n• Built the sample dashboard in React"),
        ("Title, Company over the dates", "Frontend Engineer, Northwind Labs\nMarch 2024 – Present\n• Built the sample dashboard in React"),
        ("Title at Company | dates", "Frontend Engineer at Northwind Labs | March 2024 – Present\n• Built the sample dashboard in React"),
        ("dates on the title's line", "Frontend Engineer          March 2024 – Present\nNorthwind Labs          Lisbon, Portugal\n• Built the sample dashboard in React"),
        ("Company, Title | dates", "Northwind Labs, Frontend Engineer | March 2024 – Present\n• Built the sample dashboard in React"),
    ];
    for (name, exp) in variants {
        let (ps, dropped, _) = one_role(exp);
        let roles = of(&ps, "roles");
        assert_eq!(roles.len(), 1, "{name}: {ps:#?}");
        assert_eq!((roles[0]["fields"]["title"].as_str(), roles[0]["fields"]["company"].as_str()), (Some("Frontend Engineer"), Some("Northwind Labs")), "{name}");
        assert_eq!(roles[0]["fields"]["dates"], "March 2024 – Present", "{name}");
        assert!(roles[0].get("check").is_none_or(Value::is_null), "{name}: {}", roles[0]);
        assert_eq!(bullets_of(&ps, roles[0]), vec!["Built the sample dashboard in React"], "{name}");
        assert_eq!(dropped, 0, "{name}");
    }
}

#[test]
fn a_role_whose_title_and_company_cannot_be_told_apart_is_proposed_and_flagged() {
    let (ps, dropped, notes) = one_role("Kestrel Commons, Open Source Program | 2019 – 2020\n• Triaged issues for a sample library");
    let roles = of(&ps, "roles");
    assert_eq!(roles.len(), 1, "never dropped: {ps:#?}");
    assert_eq!((roles[0]["fields"]["title"].as_str(), roles[0]["fields"]["company"].as_str()), (Some("Kestrel Commons"), Some("Open Source Program")), "the written order is the guess");
    assert_eq!(roles[0]["check"], "title_or_company");
    assert_eq!(bullets_of(&ps, roles[0]), vec!["Triaged issues for a sample library"]);
    assert_eq!(dropped, 0);
    assert!(notes.iter().any(|n| n.starts_with("Check the title and company of 1 role")), "{notes:?}");
    // One name only: proposed as the title, flagged, company left empty.
    let (ps, dropped, _) = one_role("Kestrel Commons\n2019 – 2020\n• Triaged issues for a sample library");
    let roles = of(&ps, "roles");
    assert_eq!(roles.len(), 1, "{ps:#?}");
    assert_eq!((roles[0]["fields"]["title"].as_str(), roles[0]["fields"]["company"].as_str(), roles[0]["check"].as_str()), (Some("Kestrel Commons"), Some(""), Some("title_or_company")));
    assert_eq!(dropped, 0);
}

#[test]
fn a_role_with_no_name_at_all_is_counted_as_dropped_and_noted() {
    let (ps, dropped, notes) = one_role("2019 - 2020\n• Did a thing that took a while to do");
    assert!(of(&ps, "roles").is_empty());
    assert_eq!(dropped, 2, "the role and its bullet");
    assert!(notes.contains(&"1 role had no title or company, so it and its bullets were left out.".to_string()), "{notes:?}");
}

#[test]
fn review_round_layouts_dates_with_wide_spaces_inc_with_a_full_stop_sentences_and_title_words() {
    // Dates spread over 3+ spaces stay dates, not names.
    let (ps, _, _) = one_role("Senior Engineer   Jan 2020   –   Present\nNorthwind Labs\n• Built the sample dashboard in React");
    let r = of(&ps, "roles");
    assert_eq!((r[0]["fields"]["title"].as_str(), r[0]["fields"]["company"].as_str(), r[0]["fields"]["dates"].as_str()), (Some("Senior Engineer"), Some("Northwind Labs"), Some("Jan 2020 – Present")), "{ps:#?}");
    // "Acme Inc." is a heading line, not a sentence.
    let (ps, _, _) = one_role("Software Engineer\nNorthwind Inc.\nJan 2020 – Present\n• Built the sample dashboard in React");
    let r = of(&ps, "roles");
    assert_eq!((r[0]["fields"]["title"].as_str(), r[0]["fields"]["company"].as_str()), (Some("Software Engineer"), Some("Northwind Inc.")), "{ps:#?}");
    assert!(r[0].get("check").is_none_or(Value::is_null));
    // A sentence with a date range in an unsigned layout is not a role.
    let (ps, _, _) = one_role("Data Analyst, Northwind Labs | 2018 – 2022\nLed the migration of the sample reports 2019 - 2021 across all of the regional teams.\nWrote the weekly summaries for the sales team");
    assert_eq!(of(&ps, "roles").len(), 1, "{ps:#?}");
    // A title word wins over a company word in the same part.
    let (ps, _, _) = one_role("Systems Analyst, Kestrel Commons | 2018 – 2022\n• Ran the sample reports");
    let r = of(&ps, "roles");
    assert_eq!(r[0]["fields"]["title"], "Systems Analyst");
    assert!(r[0].get("check").is_none_or(Value::is_null), "{}", r[0]);
}

// ------------------------------------------------------------------ left-1 part 2: import edge cases
//
// A fictional resume with soft hyphens and words hyphenated across lines, headings the proposer
// does not know, "Title, Company, City, ST" on one line, "Acme, Inc.", unusual bullet marks, a
// Projects section (with a link and dates) and a Certifications section.

fn edge_text() -> String {
    std::fs::read_to_string(sources().join("edge-cases-resume.txt")).unwrap()
}

#[test]
fn edge_soft_hyphens_are_removed_and_a_hyphenated_line_break_is_joined() {
    assert_eq!(normalise_text("pipe\u{ad}line and pipe\u{ad}\nline"), "pipeline and pipeline");
    assert_eq!(normalise_text("with AI-\nassisted tools"), "with AI-assisted tools");
    // Only before a lower-case line, and only after a letter or digit.
    assert_eq!(normalise_text("Platform-\nEngineering"), "Platform-\nEngineering");
    assert_eq!(normalise_text("Lead teams -\nmentoring"), "Lead teams -\nmentoring");
    let text = edge_text();
    assert!(text.contains('\u{ad}'), "the fixture holds soft hyphens");
    let (ps, _, _) = wire(&text);
    assert_eq!(of(&ps, "summary")[0]["value"], "Platform engineer who builds reliable internal tools with AI-assisted workflows, clear docs and a cached build pipeline.");
    let roles = of(&ps, "roles");
    assert_eq!(bullets_of(&ps, roles[0])[0], "Cut deploy time from 40 to 12 minutes with a cached build pipeline shared by every service");
    assert!(bullets_of(&ps, roles[1]).contains(&"Added AI-assisted code review to the pull request flow"), "{:?}", bullets_of(&ps, roles[1]));
    // The word-for-word rule reads the normalised text.
    assert!(is_verbatim("AI-assisted workflows", &text));
    assert!(is_verbatim("a cached build pipeline shared", &text));
    assert!(!is_verbatim("AI- assisted", &text));
}

#[test]
fn edge_unknown_headings_end_the_section_and_are_noted() {
    let (ps, _, notes) = wire(&edge_text());
    let summary = of(&ps, "summary")[0]["value"].as_str().unwrap().to_string();
    assert!(!summary.contains("Core Competencies"), "{summary}");
    let groups: Vec<&Value> = of(&ps, "skills");
    assert_eq!(groups.len(), 1, "{groups:#?}");
    assert_eq!(groups[0]["fields"], json!({"category": "Languages", "items": ["Go", "Rust", "TypeScript", "SQL"]}));
    for gone in ["Incident Response", "hackathon", "English, Spanish", "Taught weekly"] {
        assert!(!ps.iter().any(|p| p["value"].as_str().unwrap().contains(gone)), "{gone} was proposed: {ps:#?}");
    }
    assert!(
        notes.iter().any(|n| n == "Not imported (your profile has no place for them): Core Competencies, Achievements, Languages, Volunteering."),
        "{notes:?}"
    );
    // ALL CAPS headings, and Title Case ones after a blank line, outside the known list.
    let (ps, _, notes) = wire("Riley Fernsby\nriley.fernsby@example.com\n\nSummary\nBuilds sample dashboards for small teams.\n\nSide Quests\nRan a sample book club\nSPEAKING\nGave a sample talk on testing\n\nSkills\nTools: Git, Docker\n");
    assert_eq!(of(&ps, "summary")[0]["value"], "Builds sample dashboards for small teams.");
    assert_eq!(of(&ps, "skills").len(), 1, "{ps:#?}");
    assert!(notes.iter().any(|n| n.contains("Side Quests, SPEAKING")), "{notes:?}");
}

#[test]
fn edge_unknown_heading_detection_leaves_the_known_layouts_alone() {
    // The pdf-layout fixture's names ("Open Source Program", "Kestrel Commons") are not headings.
    let (ps, _, notes) = wire(&layout_text());
    assert_eq!(of(&ps, "roles").len(), 4);
    assert!(!notes.iter().any(|n| n.starts_with("Not imported")), "{notes:?}");
    let (_, ps, dropped, notes) = proposals_of("demo-resume.txt", Kind::Txt);
    assert_eq!(golden_view(&ps), golden());
    assert_eq!((dropped, notes), (0, vec![]));
}

#[test]
fn edge_title_company_city_state_on_one_line_keeps_the_location_and_acme_inc_is_one_company() {
    let (ps, _, _) = wire(&edge_text());
    let roles = of(&ps, "roles");
    assert_eq!(roles.len(), 2, "{ps:#?}");
    assert_eq!(roles[0]["fields"], json!({"title": "Platform Engineer", "company": "Bluefin Data", "dates": "Jan 2022 – Present", "location": "Austin, TX"}));
    assert_eq!(roles[1]["fields"], json!({"title": "Software Developer", "company": "Acme, Inc.", "dates": "Jun 2019 – Dec 2021", "location": ""}));
    for r in &roles {
        assert!(r.get("check").is_none_or(Value::is_null), "{r}");
    }
    for exp in ["Software Developer\nAcme, Inc.\nJun 2019 – Dec 2021\n• Built a sample billing export", "Acme, Inc. | Software Developer | Jun 2019 – Dec 2021\n• Built a sample billing export"] {
        let (ps, _, _) = one_role(exp);
        let r = of(&ps, "roles");
        assert_eq!((r[0]["fields"]["title"].as_str(), r[0]["fields"]["company"].as_str(), r[0]["fields"]["location"].as_str()), (Some("Software Developer"), Some("Acme, Inc."), Some("")), "{exp}");
    }
}

#[test]
fn edge_unusual_bullet_marks_are_bullets() {
    let (ps, _, _) = wire(&edge_text());
    let roles = of(&ps, "roles");
    assert_eq!(bullets_of(&ps, roles[0]), vec!["Cut deploy time from 40 to 12 minutes with a cached build pipeline shared by every service", "Wrote the on-call runbook used by 3 teams"]);
    assert_eq!(
        bullets_of(&ps, roles[1]),
        vec![
            "Built a billing export in Go for the finance team",
            "Moved 14 cron jobs to a queue-based scheduler",
            "Added AI-assisted code review to the pull request flow",
            "Mentored two interns through their first release",
            "Kept the sample API docs up to date",
            "Ran the weekly bug triage",
            "Shipped the audit log for the admin console",
            "Reduced flaky tests by half",
        ]
    );
}

#[test]
fn edge_projects_are_proposed_with_name_link_dates_stack_and_bullets() {
    let (ps, dropped, _) = wire(&edge_text());
    let projects = of(&ps, "projects");
    let f: Vec<&Value> = projects.iter().map(|p| &p["fields"]).collect();
    assert_eq!(
        f,
        vec![
            &json!({"name": "Tide Tracker", "stack": "", "dates": "2023", "link": "github.com/morgan-quill-demo/tide-tracker"}),
            &json!({"name": "Ledger Lite", "stack": "Rust, SQLite", "dates": "Mar 2021 – Aug 2021", "link": ""}),
        ]
    );
    assert!(projects.iter().all(|p| p["field"] == "project"));
    assert_eq!(bullets_of(&ps, projects[0]), vec!["A sample tide chart app built with Svelte and SQLite", "Works offline on a phone"]);
    assert_eq!(bullets_of(&ps, projects[1]), vec!["A small double-entry ledger for a fictional club"]);
    assert_eq!(dropped, 0);
    // The pdf-layout fixture's project; the demo's has no bullets and is not a project.
    let (ps, _, _) = wire(&layout_text());
    let p = of(&ps, "projects");
    assert_eq!(p.len(), 1, "{ps:#?}");
    assert_eq!(p[0]["fields"], json!({"name": "Pocket Planner", "stack": "React, IndexedDB", "dates": "", "link": ""}));
    assert_eq!(bullets_of(&ps, p[0]), vec!["A sample offline-first budgeting app"]);
    let (ps, _, _) = wire(&d19_text());
    assert!(of(&ps, "projects").is_empty());
}

#[test]
fn edge_certifications_are_proposed_one_per_line() {
    let (ps, _, _) = wire(&edge_text());
    let certs: Vec<&str> = of(&ps, "certifications").iter().map(|c| c["value"].as_str().unwrap()).collect();
    assert_eq!(certs, vec!["Certified Kubernetes Administrator (2023)", "AWS Certified Developer – Associate (2022)"]);
}

#[test]
fn edge_every_value_is_verbatim_and_passes_the_filter() {
    let text = edge_text();
    let c = propose(&text, &lexicon());
    assert!(assert_all_verbatim("edge", &text, &lexicon()) >= 25);
    for p in &c.proposals {
        assert!(passes_filter(p, &text, &lexicon()), "{p:?}");
    }
    let mut project = c.proposals.iter().find(|p| p.field == "project").unwrap().clone();
    project.fields = Some(Fields::Project { name: "Tide Tracker".into(), stack: "Kotlin".into(), dates: "2023".into(), link: String::new() });
    assert!(!passes_filter(&project, &text, &lexicon()), "a stack not in the text");
}

#[test]
fn edge_statuses_of_projects_and_certifications() {
    let c = propose(&edge_text(), &lexicon());
    let ps = with_status(&c.proposals, &blank());
    let by = |field: &str| ps.iter().filter(|p| p.candidate.field == field).collect::<Vec<_>>();
    // User decisions (2026-12-08, 2026-12-09): newly found projects and roles start ticked, with
    // their bullets, so the default save is valid (each needs a bullet).
    assert!(by("project").iter().all(|p| json!(p.status) == "new" && p.default_checked));
    let project_bullets: Vec<_> = ps.iter().filter(|p| p.candidate.section == resume::resume_import::Section::Projects && p.candidate.field == "bullet").collect();
    assert!(!project_bullets.is_empty() && project_bullets.iter().all(|p| p.default_checked), "a new project's bullets start ticked");
    assert!(by("role").iter().all(|p| json!(p.status) == "new" && p.default_checked), "new roles start ticked");
    let role_bullets: Vec<_> = ps.iter().filter(|p| p.candidate.section == resume::resume_import::Section::Roles && p.candidate.field == "bullet").collect();
    assert!(!role_bullets.is_empty() && role_bullets.iter().all(|p| p.default_checked), "a new role's bullets start ticked");
    assert!(by("certification").iter().all(|p| json!(p.status) == "new" && p.default_checked));
    // A root key goes before the first table.
    let raw = "certifications = \"Certified Kubernetes Administrator (2023)\"\n".to_string()
        + &std::fs::read_to_string(sources().join("blank-profile.toml")).unwrap()
        + "\n[[projects]]\nname = \"Tide Tracker\"\nstack = \"\"\ndates = \"2023\"\nbullets = [\"Works offline on a phone\"]\n";
    let profile = Profile::parse(&raw).unwrap();
    let ps = with_status(&c.proposals, &profile);
    let st = |pred: &dyn Fn(&Proposal) -> bool| json!(ps.iter().find(|p| pred(p)).unwrap().status);
    assert_eq!(st(&|p| p.candidate.value.starts_with("Tide Tracker")), "same");
    assert_eq!(st(&|p| p.candidate.value == "Works offline on a phone"), "same");
    assert_eq!(st(&|p| p.candidate.value.starts_with("A sample tide chart")), "new");
    assert_eq!(st(&|p| p.candidate.value.starts_with("Ledger Lite")), "new");
    assert_eq!(st(&|p| p.candidate.value == "Certified Kubernetes Administrator (2023)"), "same");
    assert_eq!(st(&|p| p.candidate.value.starts_with("AWS Certified")), "new");
}

// ------------------------------------------------------------------ left-1 part 2, review round

#[test]
fn review_a_hyphen_is_never_joined_across_a_blank_line() {
    assert_eq!(normalise_text("Built AI-\n\nassisted tools"), "Built AI-\n\nassisted tools");
    assert_eq!(normalise_text("Built AI-\n  \nassisted tools"), "Built AI-\n  \nassisted tools");
    assert_eq!(normalise_text("pipe\u{ad}\n\nline"), "pipe\n\nline");
    assert_eq!(normalise_text("Built AI-  \nassisted tools"), "Built AI-assisted tools");
}

#[test]
fn review_all_caps_entries_inside_projects_certifications_skills_and_education_are_not_headings() {
    let text = "Riley Fernsby\nriley.fernsby@example.com\n\nSkills\nFRONTEND:\nReact, Vue\n\nProjects\nLANTERN\n• Built a sample block explorer\n\nEducation\nBITS PILANI\nB.E. in Computer Science | 2015 – 2019\n\nCertifications\nAWS CERTIFIED DEVELOPER\nCERTIFIED SCRUM MASTER\n";
    let (ps, _, notes) = wire(text);
    assert!(!notes.iter().any(|n| n.starts_with("Not imported")), "{notes:?}");
    let projects = of(&ps, "projects");
    assert_eq!(projects.len(), 1, "{ps:#?}");
    assert_eq!(projects[0]["fields"]["name"], "LANTERN");
    let certs: Vec<&str> = of(&ps, "certifications").iter().map(|c| c["value"].as_str().unwrap()).collect();
    assert_eq!(certs, vec!["AWS CERTIFIED DEVELOPER", "CERTIFIED SCRUM MASTER"]);
    assert!(of(&ps, "skills").iter().any(|g| g["fields"]["items"].as_array().unwrap().iter().any(|i| i == "React")), "{ps:#?}");
    // Title Case lines after a blank line are entries there too.
    let (ps, _, notes) = wire("Riley Fernsby\nriley.fernsby@example.com\n\nCertifications\nScrum Master\n\nCloud Practitioner\n");
    assert!(!notes.iter().any(|n| n.starts_with("Not imported")), "{notes:?}");
    assert_eq!(of(&ps, "certifications").len(), 2, "{ps:#?}");
}

#[test]
fn review_experience_keeps_company_blocks_and_in_role_sub_headings() {
    let exp = "ACCENTURE\nFrontend Engineer\nLondon, UK\nJan 2020 – Present\n• Built the sample checkout in React\n\nKEY ACHIEVEMENTS\n• Cut the sample page load time by half\n\nBLUEFIN DATA\nSoftware Developer\nAustin, TX\nJun 2017 – Dec 2019\n• Wrote the sample billing export";
    let (ps, _, notes) = one_role(exp);
    assert!(!notes.iter().any(|n| n.starts_with("Not imported")), "{notes:?}");
    let roles = of(&ps, "roles");
    assert_eq!(roles.len(), 2, "{ps:#?}");
    assert!(bullets_of(&ps, roles[0]).contains(&"Cut the sample page load time by half"), "{ps:#?}");
    assert_eq!(bullets_of(&ps, roles[1]), vec!["Wrote the sample billing export"]);
}

#[test]
fn review_tech_names_are_not_project_links() {
    let (ps, _, _) = wire("Riley Fernsby\nriley.fernsby@example.com\n\nProjects\nTide Tracker | Node.js/Express | 2023\n• A sample tide chart app\nLedger Lite | v1.2.3 | 2022\n• A sample ledger\nPocket Planner | ASP.NET/Core | 2021\n• A sample planner\nSea Log | sealog.example.dev | 2020\n• A sample log\n");
    let f: Vec<(&str, &str)> = of(&ps, "projects").iter().map(|p| (p["fields"]["name"].as_str().unwrap(), p["fields"]["link"].as_str().unwrap())).collect();
    assert_eq!(f, vec![("Tide Tracker", ""), ("Ledger Lite", ""), ("Pocket Planner", ""), ("Sea Log", "sealog.example.dev")]);
    assert_eq!(of(&ps, "projects")[0]["fields"]["stack"], "Node.js/Express");
}

#[test]
fn review_a_certification_is_same_only_when_it_equals_a_stored_one() {
    let c = propose("Riley Fernsby\nriley.fernsby@example.com\n\nCertifications\nKubernetes Administrator\nCertified Kubernetes Administrator (2023)\n", &lexicon());
    let raw = "certifications = \"**Certified Kubernetes Administrator (2023)** | Scrum Master\"\n".to_string() + &std::fs::read_to_string(sources().join("blank-profile.toml")).unwrap();
    let ps = with_status(&c.proposals, &Profile::parse(&raw).unwrap());
    let st: Vec<(String, Value)> = ps.iter().filter(|p| p.candidate.field == "certification").map(|p| (p.candidate.value.clone(), json!(p.status))).collect();
    assert_eq!(st, vec![("Kubernetes Administrator".into(), json!("new")), ("Certified Kubernetes Administrator (2023)".into(), json!("same"))]);
}
