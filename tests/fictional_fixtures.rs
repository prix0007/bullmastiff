//! desktop-oss-release section 4 (design D2): the test and eval data is visibly fictional.
//!
//! - The fixture profile is Jordan Sample, a data analyst in Springfield, at the invented
//!   employers Northwind Analytics and Contoso Retail.
//! - The eval JDs and the JD fixtures are the fictional postings (Example Corp, Nova Labs,
//!   Fabrikam), and the goldens are named after them.
//! - Mail fixtures come from an ATS or job-board vendor host, or from a `.example` domain, and any
//!   ATS tenant label is an invented one.
//!
//! The checks only name the fictional values, never the old ones; the personal-data guard
//! (`tests/personal_data.rs`) holds the hashes of what must not come back.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn read(rel: &str) -> String {
    std::fs::read_to_string(root().join(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
}

fn names(dir: &Path, keep: impl Fn(&str) -> bool) -> BTreeSet<String> {
    std::fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| keep(n))
        .collect()
}

fn set(xs: &[&str]) -> BTreeSet<String> {
    xs.iter().map(|s| s.to_string()).collect()
}

#[test]
fn the_fixture_profile_is_jordan_sample_a_fictional_data_analyst() {
    let p = resume::profile::Profile::load(&root().join("tests/fixtures/profile.toml")).unwrap();
    assert_eq!(p.basics.name, "Jordan Sample");
    assert_eq!(p.basics.email, "jordan.sample@example.com");
    assert!(p.basics.phone.contains("555"), "a 555 number");
    for l in &p.basics.links {
        let host = l.url.split("://").nth(1).unwrap_or("").split('/').next().unwrap_or("");
        assert!(host.ends_with("example.com") || host.ends_with("example.org"), "link {}", l.url);
    }
    assert!(p.headlines.first().is_some_and(|h| h.starts_with("Data Analyst")), "{:?}", p.headlines);
    let employers: BTreeSet<&str> = p.experience.iter().map(|r| r.company.trim_end_matches(" Ltd")).collect();
    assert_eq!(employers, ["Contoso Retail", "Northwind Analytics"].into_iter().collect());
    for r in &p.experience {
        assert!(r.location.starts_with("Springfield"), "{} is in Springfield: {}", r.company, r.location);
    }
    let text = p.full_plain_text();
    for want in ["Ledgerline dashboards", "Basketwise forecasting", "Tidepool", "SQL", "Python", "dbt", "Looker", "statistics"] {
        assert!(text.contains(want), "the profile names {want}");
    }
    assert!(p.projects.iter().any(|x| x.name == "Tidepool"), "the open-data notebook side project");
}

#[test]
fn the_eval_jds_are_the_three_fictional_postings() {
    let jds = names(&root().join("evals/fixtures/jds"), |n| n.ends_with(".txt"));
    assert_eq!(
        jds,
        set(&["Example-Corp-Senior-Data-Analyst.txt", "Fabrikam-Frontend-Engineer.txt", "Nova-Labs-Analytics-Engineer.txt"])
    );
    let evals = read("tests/evals_generators.rs");
    for f in &jds {
        assert!(evals.contains(f.as_str()), "tests/evals_generators.rs lists {f}");
    }
}

#[test]
fn the_jd_fixtures_and_goldens_are_named_after_fictional_companies() {
    let dir = root().join("tests/fixtures");
    assert_eq!(names(&dir, |n| n.starts_with("jd-")), set(&["jd-frontend.txt", "jd-nova-labs.txt"]));
    assert_eq!(names(&dir, |n| n.ends_with(".golden")), set(&["frontend.ats.golden", "frontend.tex.golden", "nova-labs.analyze.golden"]));
    assert!(read("tests/fixtures/jd-nova-labs.txt").contains("Nova Labs"));
    assert!(read("tests/fixtures/nova-labs.analyze.golden").contains("Headline: Analytics Engineer"));
}

/// Hosts that belong to an ATS, a job board or a mail provider: vendor names stay generic.
const VENDOR_HOSTS: &[&str] = &[
    "greenhouse-mail.io",
    "greenhouse.io",
    "lever.co",
    "ashbyhq.com",
    "myworkday.com",
    "myworkdayjobs.com",
    "rippling-ats.com",
    "rippling.com",
    "smartrecruiters.com",
    "keka.com",
    "oraclecloud.com",
    "icims.com",
    "hackerrankforwork.com",
    "workatastartup.com",
    "hirist.tech",
];

/// Invented tenant labels allowed in front of a vendor host (`spe.wd5.myworkdayjobs.com`).
const FICTIONAL_TENANTS: &[&str] = &["us", "hire", "hcm", "ats", "careers-oscorp", "spe"];

fn check_sender(where_: &str, addr: &str) {
    let host = addr.rsplit('@').next().unwrap_or("").trim_end_matches('>').to_lowercase();
    if host.ends_with(".example") {
        return;
    }
    let vendor = VENDOR_HOSTS.iter().find(|v| host == **v || host.ends_with(&format!(".{v}")));
    let Some(vendor) = vendor else { panic!("{where_}: {addr} is neither a vendor host nor a .example domain") };
    let prefix = host.strip_suffix(vendor).unwrap_or("").trim_end_matches('.');
    for label in prefix.split('.').filter(|l| !l.is_empty() && !l.starts_with("wd")) {
        assert!(FICTIONAL_TENANTS.contains(&label), "{where_}: tenant {label:?} in {addr} is not an invented one");
    }
}

fn from_addr(line: &str) -> Option<String> {
    let s = line.split('<').nth(1)?.split('>').next()?;
    Some(s.to_string())
}

#[test]
fn mail_fixtures_come_from_vendor_hosts_or_example_domains() {
    for (i, l) in read("evals/fixtures/mail.jsonl").lines().enumerate() {
        let v: serde_json::Value = serde_json::from_str(l).unwrap();
        if let Some(from) = v["from"].as_str() {
            check_sender(&format!("mail.jsonl:{}", i + 1), &from_addr(from).unwrap_or_else(|| from.to_string()));
        }
    }
    let dir = root().join("tests/fixtures/app-mail");
    for f in names(&dir, |n| n.ends_with(".eml")) {
        let raw = std::fs::read_to_string(dir.join(&f)).unwrap();
        for line in raw.lines().filter(|l| l.starts_with("From:") || l.starts_with("Reply-To:")) {
            if let Some(a) = from_addr(line) {
                check_sender(&format!("app-mail/{f}"), &a);
            }
        }
    }
    let spec = read("e2e/pipeline-ack-flow.spec.js");
    assert!(spec.contains("Quillfeather Labs"), "the e2e ack flow uses the fictional startup");
}

// ------------------------------------------------------------------ leftovers of the old fixture

/// Runs the personal-data guard with extra token and phrase hashes, over `files` (all tracked
/// files when empty). The old values are only named by their SHA-256, like the guard's own table.
#[cfg(unix)]
fn guard_with(tokens: &[&str], phrases: &[&str], files: &[String]) -> (bool, String) {
    let mut cmd = std::process::Command::new("python3");
    cmd.arg(root().join("scripts/check-personal-data.py")).arg("--repo").arg(root());
    for h in tokens {
        cmd.args(["--extra-hash", h]);
    }
    for h in phrases {
        cmd.args(["--extra-phrase-hash", h]);
    }
    cmd.current_dir(root()).args(files);
    let out = cmd.output().expect("python3 runs the guard script");
    (out.status.success(), format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)))
}
