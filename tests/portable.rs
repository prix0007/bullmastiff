//! desktop-core-portable 3.1 and 4.1, plus the owner's compatibility requirement (design D1, D2, D5).
//!
//! - A build run from a source checkout that already has `data/` keeps using it: same folder, no
//!   move, copy, reset or re-seed. This holds for release builds too (the owner runs
//!   `./target/release/resume serve` from the checkout). `cargo test --release --test portable`
//!   runs the same tests against a release binary, and `RESUME_RELEASE_BIN=<path>` adds that binary.
//! - `--data-dir` and `--workspace` on a new folder seed only the embedded blank profile, even when
//!   the checkout beside the binary has a filled one, and the first-run suggestion is empty.
//! - A resume builds with the embedded preamble away from the source tree; a preamble in the data
//!   folder wins.
//!
//! Every server runs on port 0 with fake mail, assistant and keychain. The profiles are the
//! FICTIONAL test fixtures (Jordan Sample). Nothing touches this checkout's `data/`.

mod session_link;

use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn fixtures() -> PathBuf {
    repo().join("tests/fixtures")
}

const BLANK: &str = include_str!("../resources/blank-profile.toml");

/// The binaries under test: this build's, plus an extra one named by `RESUME_RELEASE_BIN`.
fn binaries() -> Vec<PathBuf> {
    let mut v = vec![PathBuf::from(env!("CARGO_BIN_EXE_resume"))];
    if let Some(p) = std::env::var_os("RESUME_RELEASE_BIN") {
        v.push(PathBuf::from(p));
    }
    v
}

/// A fake source checkout with a filled (fictional) profile in `data/` and the binary copied to
/// `target/release/resume`, as the owner's checkout looks.
struct Checkout {
    _dir: tempfile::TempDir,
    root: PathBuf,
    exe: PathBuf,
}

fn checkout(bin: &Path) -> Checkout {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("resume");
    std::fs::create_dir_all(root.join("target/release")).unwrap();
    std::fs::create_dir_all(root.join("data")).unwrap();
    std::fs::write(root.join("Cargo.toml"), "[package]\nname = \"resume\"\nversion = \"0.1.0\"\n").unwrap();
    std::fs::copy(fixtures().join("apply/profile.toml"), root.join("data/profile.toml")).unwrap();
    std::fs::copy(fixtures().join("lexicon.txt"), root.join("data/lexicon.txt")).unwrap();
    let exe = root.join("target/release/resume");
    std::fs::copy(bin, &exe).unwrap();
    Checkout { _dir: dir, root, exe }
}

fn snapshot(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut v: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.path().is_file())
        .map(|e| (e.path(), std::fs::read(e.path()).unwrap()))
        .collect();
    v.sort();
    v
}

struct Server {
    child: Child,
    port: u16,
    token: String,
    /// The stderr lines up to the online line.
    log: Vec<String>,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Server {
    fn start(mut cmd: Command) -> Server {
        let mut child = cmd
            .env("RESUME_FAKE_MAIL", "1")
            .env("RESUME_FAKE_ASSISTANT", "1")
            .env("RESUME_FAKE_KEYCHAIN", "1")
            .env("RESUME_NO_APPLY_BROWSER", "1")
            .env("RESUME_SCHEDULER", "off")
            .env_remove("RESUME_DATA_DIR")
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stderr = std::io::BufReader::new(child.stderr.take().unwrap());
        let mut lines = stderr.lines();
        let mut log = vec![];
        let online = loop {
            match lines.next() {
                Some(Ok(l)) if l.contains("HUD online at") => break l,
                Some(Ok(l)) => log.push(l),
                _ => panic!("the server stopped before it was online: {log:#?}"),
            }
        };
        std::thread::spawn(move || lines.for_each(drop));
        let url = online.split("HUD online at ").nth(1).unwrap().split_whitespace().next().unwrap().to_string();
        let port: u16 = url.trim_start_matches("http://127.0.0.1:").split('/').next().unwrap().parse().unwrap();
        let token = session_link::open(port, url.split("/__session?t=").nth(1).expect("a session link"));
        Server { child, port, token, log }
    }

    fn get(&self, path: &str) -> serde_json::Value {
        let mut s = std::net::TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nCookie: bm_session={}\r\nConnection: close\r\n\r\n", self.port, self.token).unwrap();
        let mut raw = String::new();
        s.read_to_string(&mut raw).unwrap();
        assert!(raw.starts_with("HTTP/1.1 200"), "{raw}");
        let body = raw.split_once("\r\n\r\n").unwrap().1;
        // Tolerate a chunked body: the JSON object is between the first '{' and the last '}'.
        let (a, b) = (body.find('{').unwrap(), body.rfind('}').unwrap());
        serde_json::from_str(&body[a..=b]).unwrap()
    }

    /// The folder the server named in its "Data folder:" line.
    fn data_folder(&self) -> PathBuf {
        let l = self.log.iter().find_map(|l| l.strip_prefix("Data folder: ")).unwrap_or_else(|| panic!("a Data folder line in {:#?}", self.log));
        PathBuf::from(l.trim())
    }
}

fn same_file(a: &Path, b: &Path) -> bool {
    a.canonicalize().unwrap() == b.canonicalize().unwrap()
}

#[test]
fn a_build_run_from_a_checkout_with_data_keeps_using_it() {
    for bin in binaries() {
        let co = checkout(&bin);
        let before = snapshot(&co.root.join("data"));
        let mut cmd = Command::new(&co.exe);
        // Exactly the owner's command, from the checkout, with no flag and no env var.
        cmd.args(["serve", "--port", "0"]).current_dir(&co.root);
        let srv = Server::start(cmd);
        assert!(same_file(&srv.data_folder(), &co.root.join("data")), "{}: {:#?}", bin.display(), srv.log);
        let v = srv.get("/api/account");
        assert_eq!(v["suggested"]["name"], "Jordan Sample", "{}: the checkout's own profile is loaded: {v}", bin.display());
        assert!(co.root.join("data/resume.db").is_file(), "the database is in the checkout's data/");
        drop(srv);
        // Nothing the user had was moved, reset or re-seeded.
        for (path, bytes) in before {
            assert_eq!(std::fs::read(&path).unwrap(), bytes, "{} is unchanged", path.display());
        }
    }
}

#[test]
fn a_checkout_run_from_another_folder_still_finds_its_data() {
    // The step goes by the binary's own path, not the working directory.
    let co = checkout(&binaries()[0]);
    let elsewhere = tempfile::tempdir().unwrap();
    let mut cmd = Command::new(&co.exe);
    cmd.args(["serve", "--port", "0"]).current_dir(elsewhere.path());
    let srv = Server::start(cmd);
    assert!(same_file(&srv.data_folder(), &co.root.join("data")), "{:#?}", srv.log);
}

#[test]
fn data_dir_on_a_new_folder_seeds_only_the_blank_profile() {
    for bin in binaries() {
        let co = checkout(&bin);
        let target = tempfile::tempdir().unwrap();
        let dir = target.path().join("fresh");
        let mut cmd = Command::new(&co.exe);
        cmd.args(["serve", "--port", "0", "--data-dir"]).arg(&dir).current_dir(&co.root);
        let srv = Server::start(cmd);
        assert!(same_file(&srv.data_folder(), &dir), "{:#?}", srv.log);
        assert_eq!(std::fs::read_to_string(dir.join("profile.toml")).unwrap(), BLANK, "the new folder starts blank");
        let v = srv.get("/api/account");
        assert_eq!(v["suggested"], serde_json::Value::Null, "no identity is suggested: {v}");
        assert!(!co.root.join("data/resume.db").exists(), "the checkout's data/ is not opened");
    }
}

#[test]
fn workspace_on_a_new_folder_seeds_only_the_blank_profile() {
    let co = checkout(&binaries()[0]);
    let target = tempfile::tempdir().unwrap();
    let mut cmd = Command::new(&co.exe);
    cmd.args(["serve", "--port", "0", "--workspace"]).arg(target.path()).current_dir(&co.root);
    let srv = Server::start(cmd);
    assert_eq!(std::fs::read_to_string(target.path().join("profile.toml")).unwrap(), BLANK, "the checkout's profile is not copied");
    let v = srv.get("/api/account");
    assert_eq!(v["suggested"], serde_json::Value::Null, "{v}");
    assert!(target.path().join("lexicon.txt").is_file(), "the default lexicon is seeded");
}

#[test]
fn a_workspace_gets_a_fixture_profile_only_when_the_test_asks() {
    let co = checkout(&binaries()[0]);
    let target = tempfile::tempdir().unwrap();
    let mut cmd = Command::new(&co.exe);
    cmd.arg("--profile").arg(fixtures().join("profile.toml")).args(["serve", "--port", "0", "--workspace"]).arg(target.path()).current_dir(&co.root);
    let srv = Server::start(cmd);
    assert_eq!(std::fs::read(target.path().join("profile.toml")).unwrap(), std::fs::read(fixtures().join("profile.toml")).unwrap());
    assert_eq!(srv.get("/api/account")["suggested"]["name"], "Jordan Sample");
}

/// Build one resume with `--data-dir dir`, run from a folder outside any checkout.
fn build_away(dir: &Path) -> (PathBuf, std::process::Output) {
    let cwd = tempfile::tempdir().unwrap();
    let empty = tempfile::tempdir().unwrap();
    let out_dir = dir.join("out");
    let out = Command::new(env!("CARGO_BIN_EXE_resume"))
        .arg("--data-dir")
        .arg(dir)
        .arg("--profile")
        .arg(fixtures().join("profile.toml"))
        .arg("--lexicon")
        .arg(fixtures().join("lexicon.txt"))
        .args(["tailor", "--job", "Away Co Frontend", "--jd"])
        .arg(fixtures().join("jd-frontend.txt"))
        .arg("--out")
        .arg(&out_dir)
        .current_dir(cwd.path())
        .env("CARGO_MANIFEST_DIR", empty.path())
        .env_remove("RESUME_DATA_DIR")
        .output()
        .unwrap();
    (out_dir, out)
}

#[test]
fn a_resume_builds_with_the_embedded_preamble_away_from_the_source_tree() {
    let d = tempfile::tempdir().unwrap();
    let (out_dir, out) = build_away(d.path());
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    assert!(out_dir.join("Jordan-Away-Co-Frontend-Resume.pdf").is_file());
    let cached = d.path().join("cache/preamble.tex");
    assert_eq!(std::fs::read_to_string(&cached).unwrap(), include_str!("../templates/preamble.tex"), "the embedded preamble, written to the cache");
}

#[test]
fn a_preamble_in_the_data_folder_wins() {
    let d = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(d.path().join("templates")).unwrap();
    let mine = format!("% bm-override-marker (Jordan's own preamble)\n{}", include_str!("../templates/preamble.tex"));
    std::fs::write(d.path().join("templates/preamble.tex"), &mine).unwrap();
    let (out_dir, out) = build_away(d.path());
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let tex = std::fs::read_to_string(out_dir.join("Jordan-Away-Co-Frontend-Resume.tex")).unwrap();
    assert!(tex.starts_with("% bm-override-marker"), "the user's preamble is used");
}

/// D2: no runtime read of the compile-time crate dir is left in `src/`, except the dev-only eval
/// tooling and the debug branch of `dirs.rs`. `include_dir!` reads it at compile time only, and
/// `#[cfg(test)]` modules are not shipped.
#[test]
fn no_runtime_crate_dir_outside_the_allowed_places() {
    let mut bad = vec![];
    let mut stack = vec![repo().join("src")];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(&dir).unwrap().filter_map(Result::ok) {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
                continue;
            }
            if p.extension().and_then(|x| x.to_str()) != Some("rs") {
                continue;
            }
            let rel = p.strip_prefix(repo()).unwrap().to_string_lossy().replace('\\', "/");
            if rel == "src/core/evalkit.rs" || rel == "src/core/dirs.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&p).unwrap();
            let shipped = text.split("#[cfg(test)]").next().unwrap_or("");
            for (i, line) in shipped.lines().enumerate() {
                if line.contains("CARGO_MANIFEST_DIR") && !line.contains("include_dir!") && !line.trim_start().starts_with("//") {
                    bad.push(format!("{rel}:{}: {}", i + 1, line.trim()));
                }
            }
        }
    }
    assert!(bad.is_empty(), "runtime reads of the crate dir:\n{}", bad.join("\n"));
    // In dirs.rs, it is only in the debug branch.
    let dirs = std::fs::read_to_string(repo().join("src/core/dirs.rs")).unwrap();
    for (i, l) in dirs.lines().enumerate().filter(|(_, l)| l.contains("env!(\"CARGO_MANIFEST_DIR\")")) {
        let above = dirs.lines().take(i).collect::<Vec<_>>();
        assert!(above.iter().rev().take(3).any(|a| a.contains("cfg(debug_assertions)")), "dirs.rs:{}: {l} is not behind cfg(debug_assertions)", i + 1);
    }
}

/// The Keychain items the owner already has are found by these names (D4): whatever store reads
/// them, the service names must not change.
#[test]
fn the_keychain_service_names_are_unchanged() {
    let mut all = String::new();
    let mut stack = vec![repo().join("src")];
    while let Some(dir) = stack.pop() {
        for e in std::fs::read_dir(&dir).unwrap().filter_map(Result::ok) {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else if p.extension().and_then(|x| x.to_str()) == Some("rs") {
                all.push_str(&std::fs::read_to_string(&p).unwrap());
            }
        }
    }
    for name in ["\"resume-hud-gmail\"", "\"resume-hud-aggregators\""] {
        assert!(all.contains(name), "the service {name} is still used");
    }
}

/// Review fix: the owner's release binary started through a symlink placed outside the checkout
/// (for example `~/bin/resume`) still uses the checkout's `data/`, not an empty OS folder.
#[cfg(unix)]
#[test]
fn a_checkout_binary_started_through_a_symlink_keeps_its_data() {
    for bin in binaries() {
        let co = checkout(&bin);
        let away = tempfile::tempdir().unwrap();
        let link = away.path().join("resume");
        std::os::unix::fs::symlink(&co.exe, &link).unwrap();
        let mut cmd = Command::new(&link);
        cmd.args(["serve", "--port", "0"]).current_dir(away.path());
        let srv = Server::start(cmd);
        assert!(same_file(&srv.data_folder(), &co.root.join("data")), "{}: {:#?}", bin.display(), srv.log);
        assert_eq!(srv.get("/api/account")["suggested"]["name"], "Jordan Sample");
    }
}

/// Review fix: `import --dir X` works on X only. It must not create, seed or cache anything in the
/// resolved data folder (a later `migrate-data` refuses a non-empty target).
#[test]
fn import_leaves_the_resolved_data_folder_untouched() {
    let t = tempfile::tempdir().unwrap();
    let src = t.path().join("src");
    std::fs::create_dir_all(&src).unwrap();
    let flag_target = t.path().join("by-flag");
    let env_target = t.path().join("by-env");
    for dry in [true, false] {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_resume"));
        cmd.arg("--data-dir").arg(&flag_target).arg("import");
        if dry {
            cmd.arg("--dry-run");
        }
        let out = cmd.arg(&src).env_remove("RESUME_DATA_DIR").output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(!flag_target.exists(), "import --data-dir created {}", flag_target.display());
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_resume"));
        cmd.arg("import");
        if dry {
            cmd.arg("--dry-run");
        }
        let out = cmd.arg(&src).env("RESUME_DATA_DIR", &env_target).output().unwrap();
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        assert!(!env_target.exists(), "import with RESUME_DATA_DIR created {}", env_target.display());
    }
}
