//! desktop-ai-provider 7.1 (hud spec "No developer-only instructions in user copy"): the HUD and the
//! server's user-facing messages never tell the user to set an environment variable, run
//! `resume serve`, run `claude auth login` or install with a package manager. Developer details
//! live in one "For developers" info tip (allowlisted below).
//!
//! Scanned: non-test `frontend/src` TypeScript (code and strings, comments skipped) and the string
//! literals of `src/api`, `src/generate` and the doctor (`src/core/system.rs`).

use std::path::{Path, PathBuf};

use resume::ai::copy;

const BANNED: [&str; 4] = ["ANTHROPIC_API_KEY", "resume serve", "claude auth login", "brew "];

/// The one place developer instructions may appear: the "For developers" tip text.
const ALLOWLIST: [(&str, &str); 1] = [("frontend/src/lib/ai-copy.ts", "FOR_DEVELOPERS_TIP")];

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn walk(dir: &Path, ext: &str, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            walk(&p, ext, out);
        } else if p.extension().and_then(|x| x.to_str()) == Some(ext) {
            out.push(p);
        }
    }
}

/// TypeScript with its comments removed (strings, templates and `${}` nesting followed).
fn ts_without_comments(src: &str) -> String {
    #[derive(Clone, Copy, PartialEq)]
    enum M {
        Code,
        Str(char),
        Tpl,
    }
    let c: Vec<char> = src.chars().collect();
    let mut out = String::with_capacity(src.len());
    // A stack of modes; a Code entry entered from a template counts its braces.
    let mut stack: Vec<(M, usize)> = vec![(M::Code, 0)];
    let mut i = 0;
    while i < c.len() {
        let (mode, depth) = *stack.last().unwrap();
        let ch = c[i];
        let next = c.get(i + 1).copied();
        match mode {
            M::Code => {
                if ch == '/' && next == Some('/') {
                    while i < c.len() && c[i] != '\n' {
                        i += 1;
                    }
                    continue;
                }
                if ch == '/' && next == Some('*') {
                    i += 2;
                    while i + 1 < c.len() && !(c[i] == '*' && c[i + 1] == '/') {
                        i += 1;
                    }
                    i += 2;
                    continue;
                }
                out.push(ch);
                match ch {
                    '\'' | '"' => stack.push((M::Str(ch), 0)),
                    '`' => stack.push((M::Tpl, 0)),
                    '{' => stack.last_mut().unwrap().1 += 1,
                    '}' if stack.len() > 1 => {
                        if depth == 0 {
                            stack.pop();
                        } else {
                            stack.last_mut().unwrap().1 -= 1;
                        }
                    }
                    _ => {}
                }
            }
            M::Str(q) => {
                out.push(ch);
                if ch == '\\' {
                    if let Some(n) = next {
                        out.push(n);
                    }
                    i += 2;
                    continue;
                }
                if ch == q || ch == '\n' {
                    stack.pop();
                }
            }
            M::Tpl => {
                out.push(ch);
                if ch == '\\' {
                    if let Some(n) = next {
                        out.push(n);
                    }
                    i += 2;
                    continue;
                }
                if ch == '`' {
                    stack.pop();
                } else if ch == '$' && next == Some('{') {
                    out.push('{');
                    i += 2;
                    stack.push((M::Code, 0));
                    continue;
                }
            }
        }
        i += 1;
    }
    out
}

/// The string literals of a Rust file (plain and raw), comments skipped.
fn rust_strings(src: &str) -> Vec<String> {
    let c: Vec<char> = src.chars().collect();
    let mut out = vec![];
    let mut i = 0;
    while i < c.len() {
        let ch = c[i];
        let next = c.get(i + 1).copied();
        if ch == '/' && next == Some('/') {
            while i < c.len() && c[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if ch == '/' && next == Some('*') {
            i += 2;
            while i + 1 < c.len() && !(c[i] == '*' && c[i + 1] == '/') {
                i += 1;
            }
            i += 2;
            continue;
        }
        // A char literal ('"') or a lifetime: never the start of a string.
        if ch == '\'' {
            if c.get(i + 2) == Some(&'\'') {
                i += 3;
                continue;
            }
            if next == Some('\\') {
                while i + 1 < c.len() && c[i + 1] != '\'' {
                    i += 1;
                }
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }
        if ch == 'r' && (next == Some('"') || next == Some('#')) && !c.get(i.wrapping_sub(1)).is_some_and(|p| p.is_alphanumeric() || *p == '_') {
            let mut j = i + 1;
            let mut hashes = 0;
            while c.get(j) == Some(&'#') {
                hashes += 1;
                j += 1;
            }
            if c.get(j) == Some(&'"') {
                let close: String = std::iter::once('"').chain(std::iter::repeat_n('#', hashes)).collect();
                let rest: String = c[j + 1..].iter().collect();
                let end = rest.find(&close).unwrap_or(rest.len());
                out.push(rest[..end].to_string());
                i = j + 1 + rest[..end].chars().count() + close.chars().count();
                continue;
            }
        }
        if ch == '"' {
            let mut s = String::new();
            i += 1;
            while i < c.len() && c[i] != '"' {
                if c[i] == '\\' && i + 1 < c.len() {
                    s.push(c[i]);
                    i += 1;
                }
                s.push(c[i]);
                i += 1;
            }
            out.push(s);
            i += 1;
            continue;
        }
        i += 1;
    }
    out
}

fn rel(p: &Path) -> String {
    p.strip_prefix(root()).unwrap().to_string_lossy().replace('\\', "/")
}

/// Drop the allowlisted snippet's statement from a file's text (the tip's constant and its value).
fn without_allowlisted(file: &str, text: &str) -> String {
    let mut t = text.to_string();
    for (f, name) in ALLOWLIST {
        if f == file {
            let start = t.find(&format!("export const {name}")).unwrap_or_else(|| panic!("stale allowlist entry: {name} is not in {f}"));
            let end = t[start..].find(';').map(|e| start + e + 1).unwrap_or(t.len());
            assert!(t[start..end].contains("For developers"), "the allowlisted tip is the For developers one: {}", &t[start..end]);
            t.replace_range(start..end, "");
        }
    }
    t
}

#[test]
fn no_developer_instructions_in_frontend_copy() {
    let mut files = vec![];
    walk(&root().join("frontend/src"), "ts", &mut files);
    let mut hits = vec![];
    for f in files.iter().filter(|f| !f.to_string_lossy().ends_with(".test.ts")) {
        let file = rel(f);
        let text = without_allowlisted(&file, &ts_without_comments(&std::fs::read_to_string(f).unwrap()));
        for b in BANNED {
            for (n, line) in text.lines().enumerate() {
                if line.contains(b) {
                    hits.push(format!("{file}: {b:?} in {:?} (stripped line {})", line.trim(), n + 1));
                }
            }
        }
    }
    assert!(hits.is_empty(), "developer-only instructions in user copy:\n{}", hits.join("\n"));
}

#[test]
fn no_developer_instructions_in_server_messages() {
    let mut files = vec![];
    for d in ["src/api", "src/generate"] {
        walk(&root().join(d), "rs", &mut files);
    }
    files.push(root().join("src/core/system.rs"));
    let mut hits = vec![];
    for f in &files {
        for s in rust_strings(&std::fs::read_to_string(f).unwrap()) {
            for b in BANNED {
                if s.contains(b) {
                    hits.push(format!("{}: {b:?} in {s:?}", rel(f)));
                }
            }
        }
    }
    assert!(hits.is_empty(), "developer-only instructions in server messages:\n{}", hits.join("\n"));
}

#[test]
fn the_ai_off_copy_points_at_settings() {
    assert_eq!(copy::AI_OFF, "AI is off. Turn it on in Settings → Connections.");
    assert_eq!(copy::AI_OFF_FIX, "settings/connections");
    for s in [copy::AI_OFF, copy::AI_KEY_INVALID, copy::AI_CLI_SIGNED_OUT, copy::AI_CLI_MISSING, copy::DOCTOR_AI_OFF] {
        assert!(s.contains("Settings") || s.contains("Claude Code"), "actionable: {s}");
        for b in BANNED {
            assert!(!s.contains(b), "{s}");
        }
    }
    let body = copy::ai_off_body();
    assert_eq!(body["code"], "ai_off");
    assert_eq!(body["error"], copy::AI_OFF);
    assert_eq!(body["fix"], copy::AI_OFF_FIX);
}

#[test]
fn the_scanners_see_strings_and_skip_comments() {
    let ts = ts_without_comments("// resume serve\nconst a = 'x // y'; /* brew x */ const b = html`<p>${c ? html`in` : 'z'}</p>`; // ANTHROPIC_API_KEY");
    assert!(!ts.contains("resume serve") && !ts.contains("brew ") && !ts.contains("ANTHROPIC_API_KEY"), "{ts}");
    assert!(ts.contains("'x // y'") && ts.contains("<p>") && ts.contains("'z'"), "{ts}");
    let rs = rust_strings("// \"resume serve\"\nlet a = \"one \\\"two\\\"\"; let c = '\"'; let b = r#\"raw \"x\"\"#;");
    assert_eq!(rs, vec!["one \\\"two\\\"".to_string(), "raw \"x\"".to_string()]);
}
