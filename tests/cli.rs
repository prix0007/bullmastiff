//! Behavior-preservation tests: the CLI must produce byte-identical output to the
//! baseline (goldens captured from commit 53b80ff before the library refactor, regenerated for
//! the fictional data-analyst fixture in desktop-oss-release 4.4).
//!
//! Update path: `UPDATE_GOLDENS=1 cargo test --test cli` rewrites the goldens from the current
//! output instead of comparing; review every golden diff by hand before committing it.

mod session_link;

use std::path::PathBuf;
use std::process::Command;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// Compare `actual` with the golden `name`, or rewrite the golden when `UPDATE_GOLDENS=1`.
fn golden(name: &str, actual: &str) {
    let path = fixtures().join(name);
    if std::env::var("UPDATE_GOLDENS").is_ok_and(|v| v == "1") {
        std::fs::write(&path, actual).unwrap();
        return;
    }
    let want = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{name}: {e} (UPDATE_GOLDENS=1 writes it)"));
    assert_eq!(actual, want, "{name} differs (UPDATE_GOLDENS=1 rewrites it; review the diff)");
}

fn resume() -> Command {
    let f = fixtures();
    let mut c = Command::new(env!("CARGO_BIN_EXE_resume"));
    c.arg("--profile").arg(f.join("profile.toml")).arg("--lexicon").arg(f.join("lexicon.txt"));
    c
}

#[test]
fn analyze_output_matches_baseline() {
    let out = resume().arg("analyze").arg("--jd").arg(fixtures().join("jd-nova-labs.txt")).output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    golden("nova-labs.analyze.golden", &String::from_utf8_lossy(&out.stdout));
}

#[test]
fn tailor_tex_and_report_match_baseline() {
    let dir = tempfile::tempdir().unwrap();
    let out = resume()
        .args(["tailor", "--job", "Golden Co Frontend", "--jd"])
        .arg(fixtures().join("jd-frontend.txt"))
        .arg("--out")
        .arg(dir.path())
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));

    let tex = std::fs::read_to_string(dir.path().join("Jordan-Golden-Co-Frontend-Resume.tex")).unwrap();
    golden("frontend.tex.golden", &tex);
    assert!(dir.path().join("Jordan-Golden-Co-Frontend-Resume.pdf").exists());

    // The report file may gain the PDF-verified line; everything else must be identical.
    let ats = std::fs::read_to_string(dir.path().join("Jordan-Golden-Co-Frontend-Resume.ats.txt")).unwrap();
    let ats: String = ats.lines().filter(|l| !l.starts_with("Verified from PDF")).map(|l| format!("{l}\n")).collect();
    golden("frontend.ats.golden", &ats);
}

/// The output name's first part is the profile's `basics.first_name`, never a hard-coded name.
#[test]
fn output_file_name_comes_from_the_profiles_first_name() {
    let dir = tempfile::tempdir().unwrap();
    let src = std::fs::read_to_string(fixtures().join("profile.toml")).unwrap();
    assert!(src.contains("first_name = \"Jordan\""), "the fixture's first name moved");
    let profile = dir.path().join("profile.toml");
    std::fs::write(&profile, src.replace("first_name = \"Jordan\"", "first_name = \"Casey\"")).unwrap();
    let out_dir = dir.path().join("out");
    let out = Command::new(env!("CARGO_BIN_EXE_resume"))
        .arg("--profile")
        .arg(&profile)
        .arg("--lexicon")
        .arg(fixtures().join("lexicon.txt"))
        .args(["tailor", "--job", "Name Co Frontend", "--jd"])
        .arg(fixtures().join("jd-frontend.txt"))
        .arg("--out")
        .arg(&out_dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert!(out_dir.join("Casey-Name-Co-Frontend-Resume.pdf").exists(), "{}", String::from_utf8_lossy(&out.stdout));
    assert!(out_dir.join("Casey-Name-Co-Frontend-Resume.tex").exists());
    assert!(!out_dir.join("Jordan-Name-Co-Frontend-Resume.pdf").exists(), "no name is hard-coded");
}

#[test]
fn slugify_names_files_safely() {
    use resume::engine::slugify;
    assert_eq!(slugify("Nova Labs Analytics Engineer"), "Nova-Labs-Analytics-Engineer");
    assert_eq!(slugify("  C++ / Rust (Senior) "), "Cplusplus-Rust-Senior");
    assert_eq!(slugify("../../etc/passwd"), "etc-passwd");
    assert_eq!(slugify("!!!"), "");
}

#[test]
fn serve_binds_loopback_and_answers_health() {
    // Port 0: the server binds a free port itself and names it in its "online" line, printed only
    // once the socket is bound. No probe-then-rebind race with other tests, and no request before
    // the server is listening.
    use std::io::{BufRead, Read, Write};
    let ws = tempfile::tempdir().unwrap();
    struct KillOnDrop(std::process::Child);
    impl Drop for KillOnDrop {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let mut child = KillOnDrop(
        resume()
            .args(["serve", "--port", "0", "--workspace"])
            .arg(ws.path())
            .env("RESUME_SCHEDULER", "off")
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let stderr = std::io::BufReader::new(child.0.stderr.take().unwrap());
    let mut lines = stderr.lines();
    let online = lines.by_ref().map_while(Result::ok).find(|l| l.contains("HUD online at")).expect("the server names its bound address");
    // Keep draining stderr so the server never blocks on a full pipe.
    std::thread::spawn(move || lines.for_each(drop));
    let url = online.split("HUD online at ").nth(1).unwrap().split_whitespace().next().unwrap().to_string();
    let port: u16 = url.split('/').nth(2).and_then(|a| a.rsplit(':').next()).unwrap().parse().unwrap_or_else(|_| panic!("a port in {online:?}"));
    assert_ne!(port, 0, "the line names the bound port, not the requested 0");
    assert!(url.starts_with("http://127.0.0.1:"), "{url}");
    // The one-time link (desktop-security-hardening D1): the cookie it sets opens the API.
    let (_, token) = url.split_once("/__session?t=").unwrap_or_else(|| panic!("a session link in {online:?}"));
    let token = session_link::open(port, token);
    let mut s = std::net::TcpStream::connect(("127.0.0.1", port)).expect("listening once the online line is printed");
    write!(s, "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nCookie: bm_session={token}\r\nConnection: close\r\n\r\n").unwrap();
    let mut body = String::new();
    s.read_to_string(&mut body).unwrap();
    assert!(body.starts_with("HTTP/1.1 200"), "{body}");
    assert!(body.contains(r#"{"ok":true}"#));
}

/// Serve one HTML body on a random loopback port (any path), forever, on a background thread.
fn serve_fixture(body: String) -> u16 {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for mut s in listener.incoming().flatten() {
            let mut buf = [0u8; 4096];
            let _ = s.read(&mut buf);
            let _ = write!(
                s,
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
        }
    });
    port
}

#[test]
fn from_url_fetches_evaluates_and_builds_the_best_resume() {
    let body = std::fs::read_to_string(fixtures().join("jobs/jsonld.html")).unwrap();
    let port = serve_fixture(body);
    let out = tempfile::tempdir().unwrap();
    let res = resume()
        .env("RESUME_ALLOW_PRIVATE_FETCH", "1")
        .env("RESUME_NO_BROWSER_FETCH", "1")
        .args(["from-url", "--url", &format!("http://127.0.0.1:{port}/jobs/senior-frontend"), "--out"])
        .arg(out.path())
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&res.stdout);
    let stderr = String::from_utf8_lossy(&res.stderr);
    assert!(res.status.success(), "{stderr}");
    assert!(out.path().join("Jordan-Senior-Frontend-Engineer-Nova-Labs-Resume.pdf").exists(), "{stdout}\n{stderr}");
    assert!(stderr.contains("Extraction eval [json-ld]"), "{stderr}");
    assert!(stdout.contains("Source: http://127.0.0.1"), "{stdout}");
    assert!(stdout.contains("Skill confidence"), "{stdout}");
    assert!(stdout.contains("<- best"), "{stdout}");
}

#[test]
fn from_url_refuses_private_targets_without_the_test_override() {
    let res = resume().args(["from-url", "--url", "http://127.0.0.1:9/job"]).output().unwrap();
    assert!(!res.status.success());
    assert!(String::from_utf8_lossy(&res.stderr).contains("private or local"));
}

/// Serve files from tests/fixtures/jobs by path (404 for anything else) on a random loopback port.
fn serve_fixture_dir() -> u16 {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let dir = fixtures().join("jobs");
    std::thread::spawn(move || {
        for mut s in listener.incoming().flatten() {
            let mut buf = [0u8; 4096];
            let n = s.read(&mut buf).unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let path = req.split_whitespace().nth(1).unwrap_or("/").trim_start_matches('/').to_string();
            let file = (!path.contains("..") && !path.is_empty()).then(|| dir.join(&path)).filter(|p| p.is_file());
            let _ = match file {
                Some(f) => {
                    let body = std::fs::read_to_string(f).unwrap();
                    write!(s, "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len())
                }
                None => write!(s, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
            };
        }
    });
    port
}

#[test]
fn batch_dry_run_lists_what_would_be_built() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("links.txt");
    std::fs::write(&file, "https://a.example/1, https://a.example/1\nftp://bad.example/x\nhttps://b.example/2\n").unwrap();
    let res = resume().args(["batch", "--dry-run", "--out"]).arg(dir.path()).arg("--file").arg(&file).output().unwrap();
    let out = String::from_utf8_lossy(&res.stdout);
    assert!(res.status.success(), "{}", String::from_utf8_lossy(&res.stderr));
    assert!(out.contains("2 links · 1 invalid · 1 duplicate"), "{out}");
    assert!(out.contains("https://a.example/1") && out.contains("https://b.example/2"), "{out}");
    assert!(out.contains("skipped: ftp://bad.example/x"), "{out}");
    assert!(std::fs::read_dir(dir.path()).unwrap().all(|e| !e.unwrap().path().extension().is_some_and(|x| x == "pdf")));
}

#[test]
fn batch_builds_every_link_in_parallel_and_reports_failures_without_stopping() {
    let port = serve_fixture_dir();
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("links.txt");
    std::fs::write(
        &file,
        format!("http://127.0.0.1:{port}/jsonld.html\nhttp://127.0.0.1:{port}/missing.html\nhttp://127.0.0.1:{port}/jsonld2.html\n"),
    )
    .unwrap();
    let res = resume()
        .env("RESUME_ALLOW_PRIVATE_FETCH", "1")
        .env("RESUME_NO_BROWSER_FETCH", "1")
        .args(["batch", "--parallel", "2", "--out"])
        .arg(dir.path())
        .arg("--file")
        .arg(&file)
        .output()
        .unwrap();
    let out = String::from_utf8_lossy(&res.stdout);
    let err = String::from_utf8_lossy(&res.stderr);
    assert_eq!(res.status.code(), Some(1), "one link failed -> exit 1\n{out}\n{err}");
    assert!(dir.path().join("Jordan-Senior-Frontend-Engineer-Nova-Labs-Resume.pdf").exists(), "{out}\n{err}");
    assert!(dir.path().join("Jordan-Full-Stack-Engineer-Helix-Data-Resume.pdf").exists(), "{out}\n{err}");
    assert!(out.contains("2 built, 1 failed"), "{out}");
    assert!(out.contains("FAILED") && out.contains("missing.html"), "{out}");
    assert!(out.contains("Senior Frontend Engineer · Nova Labs") && out.contains("Full Stack Engineer · Helix Data"), "{out}");
}

#[test]
fn batch_rejects_bad_options_and_empty_files() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("links.txt");
    std::fs::write(&file, "# nothing here\n").unwrap();
    let res = resume().args(["batch", "--file"]).arg(&file).output().unwrap();
    assert!(!res.status.success());
    assert!(String::from_utf8_lossy(&res.stderr).contains("no valid links"));
    std::fs::write(&file, "https://a.example/1").unwrap();
    let res = resume().args(["batch", "--parallel", "9", "--file"]).arg(&file).output().unwrap();
    assert!(!res.status.success(), "parallel must be 1-4");
}

#[test]
fn brief_builds_from_a_description() {
    let dir = tempfile::tempdir().unwrap();
    let out = resume()
        .args(["brief", "--job", "Brief Co Platform", "--text", "Platform roles: emphasize Rust, Go and Docker", "--out"])
        .arg(dir.path())
        .output()
        .unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert!(dir.path().join("Jordan-Brief-Co-Platform-Resume.pdf").exists());
    assert!(String::from_utf8_lossy(&out.stdout).contains("Built from a brief"));
    let bad = resume().args(["brief", "--job", "X", "--text", "make it nice", "--out"]).arg(dir.path()).output().unwrap();
    assert!(!bad.status.success());
}

/// finish-small-leftovers: the CLI builds with the Resume defaults saved in the HUD's database next
/// to the profile (read only); `--max-pages` wins; no database builds as before and creates none.
#[test]
fn tailor_uses_the_saved_resume_defaults_next_to_the_profile_and_max_pages_wins() {
    let dir = tempfile::tempdir().unwrap();
    let profile = dir.path().join("profile.toml");
    std::fs::copy(fixtures().join("profile.toml"), &profile).unwrap();
    let db = dir.path().join(resume::store::import::DB_FILE);
    let run = |job: &str, extra: &[&str]| {
        let out_dir = dir.path().join("out");
        let out = Command::new(env!("CARGO_BIN_EXE_resume"))
            .arg("--profile")
            .arg(&profile)
            .arg("--lexicon")
            .arg(fixtures().join("lexicon.txt"))
            .args(["tailor", "--job", job, "--jd"])
            .arg(fixtures().join("jd-frontend.txt"))
            .arg("--out")
            .arg(&out_dir)
            .args(extra)
            .output()
            .unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        (String::from_utf8_lossy(&out.stdout).into_owned(), String::from_utf8_lossy(&out.stderr).into_owned())
    };
    // No database: built as before, and none is created.
    let (_, err) = run("Nodb Co Frontend", &[]);
    assert!(!db.exists(), "the CLI never creates the database");
    assert!(!err.contains("Resume defaults"), "{err}");
    // Saved defaults: a 1-page limit (the fixture profile's own is 2).
    {
        let store = resume::store::Store::open(&db).unwrap();
        store.settings().set("resume_defaults", &serde_json::json!({ "pages": 1 })).unwrap();
    }
    let (out, err) = run("Saved Co Frontend", &[]);
    assert!(err.contains("Using your Resume defaults (1 page)"), "{err}");
    assert!(out.contains("Page limit: 1"), "{out}");
    let (out, _) = run("Flag Co Frontend", &["--max-pages", "2"]);
    assert!(out.contains("Page limit: 2"), "{out}");
}

#[test]
fn saved_defaults_are_read_without_writing() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("resume.db");
    assert_eq!(resume::build_options::saved_at(&db).unwrap(), resume::build_options::BuildOptions::default());
    assert!(!db.exists());
    {
        let store = resume::store::Store::open(&db).unwrap();
        store.settings().set("resume_defaults", &serde_json::json!({ "pages": "fit", "headline": "Data Analyst" })).unwrap();
    }
    let o = resume::build_options::saved_at(&db).unwrap();
    assert_eq!(o.pages, Some(resume::build_options::Pages::Fit));
    assert_eq!(o.headline.as_deref(), Some("Data Analyst"));
}
