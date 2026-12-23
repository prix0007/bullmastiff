//! The LaTeX templates and the bundled resources, compiled into the binary (desktop-core-portable
//! D2). `include_dir!` reads the source tree at compile time only: at run time nothing is read
//! from the checkout.

use anyhow::{Context, Result};
use include_dir::{include_dir, Dir};
use std::path::{Path, PathBuf};

static TEMPLATES: Dir<'static> = include_dir!("$CARGO_MANIFEST_DIR/templates");
static RESOURCES: Dir<'static> = include_dir!("$CARGO_MANIFEST_DIR/resources");

/// The blank starting profile (`resources/blank-profile.toml`).
pub const BLANK_PROFILE: &str = "blank-profile.toml";
/// The default skills lexicon (`resources/lexicon.txt`).
pub const LEXICON: &str = "lexicon.txt";
/// The resume preamble (`templates/preamble.tex`).
pub const PREAMBLE: &str = "preamble.tex";

/// A bundled resource by file name (`companies.toml`, `portals.toml`, `regions.toml`,
/// `title-synonyms.toml`, `blank-profile.toml`, `lexicon.txt`).
pub fn get(name: &str) -> Option<&'static str> {
    RESOURCES.get_file(name).and_then(|f| f.contents_utf8())
}

/// A LaTeX template by file name (`preamble.tex`, `letter.tex`, `sheet.tex`).
pub fn template(name: &str) -> Option<&'static str> {
    TEMPLATES.get_file(name).and_then(|f| f.contents_utf8())
}

/// The embedded blank profile.
pub fn blank_profile() -> &'static str {
    get(BLANK_PROFILE).expect("resources/blank-profile.toml is embedded")
}

/// The embedded resume preamble.
pub fn preamble() -> &'static str {
    template(PREAMBLE).expect("templates/preamble.tex is embedded")
}

/// Does this profile text equal the blank template, whitespace aside?
pub fn is_blank_profile(text: &str) -> bool {
    let norm = |s: &str| s.split_whitespace().collect::<String>();
    norm(text) == norm(blank_profile())
}

/// The user's preamble override, `<data>/templates/preamble.tex`.
pub fn preamble_override(data: &Path) -> PathBuf {
    data.join("templates").join(PREAMBLE)
}

/// The preamble a build reads: the user's override in the data folder when there is one, else the
/// embedded copy written to `<cache>/preamble.tex` (rewritten only when its text changed).
pub fn preamble_path(data: &Path, cache: &Path) -> Result<PathBuf> {
    let own = preamble_override(data);
    if own.is_file() {
        return Ok(own);
    }
    let cached = cache.join(PREAMBLE);
    write_if_changed(&cached, preamble())?;
    Ok(cached)
}

/// Write `body` to `path` unless it already holds exactly that. The write goes through a
/// temporary file and a rename, so concurrent writers (parallel tests) never see half a file.
pub fn write_if_changed(path: &Path, body: &str) -> Result<()> {
    if std::fs::read_to_string(path).is_ok_and(|t| t == body) {
        return Ok(());
    }
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir).with_context(|| format!("creating {}", dir.display()))?;
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
    let tmp = dir.join(format!(".{name}.{}.{seq}.tmp", std::process::id()));
    std::fs::write(&tmp, body).with_context(|| format!("writing {}", tmp.display()))?;
    std::fs::rename(&tmp, path).with_context(|| format!("writing {}", path.display()))?;
    Ok(())
}
