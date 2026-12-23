//! The tailoring pipeline, shared by the CLI and the local web app.

use crate::core::pdf_check::{self, PdfCheck};
use crate::keywords::{JdAnalysis, JdTerm, Lexicon};
use crate::profile::Profile;
use crate::tailor::{Ctx, Selection};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Command;

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, clap::ValueEnum)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    #[default]
    Tectonic,
    Pdflatex,
    Xelatex,
}

/// Where everything lives. Relative paths resolve against [`Paths::root`]: the source checkout for
/// a checkout run, else the working directory (desktop-core-portable D1).
#[derive(Clone, Debug)]
pub struct Paths {
    pub root: PathBuf,
    pub profile: PathBuf,
    pub lexicon: PathBuf,
    pub preamble: PathBuf,
    pub out: PathBuf,
    pub jobs: PathBuf,
    /// Where per-resume overrides are kept (the HUD's store); None disables overrides.
    pub overrides: Option<crate::store::SharedStore>,
}

impl Paths {
    /// Paths for tests and library callers: relative paths against the working directory,
    /// `output/` and `jobs/` there, and the embedded preamble. Nothing comes from the crate dir.
    pub fn new(profile: &Path, lexicon: &Path) -> Self {
        let root = std::env::current_dir().unwrap_or_default();
        let r = |p: &Path| if p.is_relative() { root.join(p) } else { p.to_path_buf() };
        Paths {
            profile: r(profile),
            lexicon: r(lexicon),
            preamble: embedded_preamble(),
            out: root.join("output"),
            jobs: root.join("jobs"),
            overrides: None,
            root,
        }
    }

    /// The paths for resolved [`AppDirs`](crate::dirs::AppDirs): the profile and lexicon in the
    /// data folder unless given, output and jobs from the dirs, and the preamble from the data
    /// folder's override or the embedded copy in the cache (D2).
    pub fn from_dirs(dirs: &crate::dirs::AppDirs, profile: Option<&Path>, lexicon: Option<&Path>) -> Result<Self> {
        let root = dirs.base();
        let r = |p: Option<&Path>, name: &str| match p {
            Some(p) if p.is_relative() => root.join(p),
            Some(p) => p.to_path_buf(),
            None => dirs.data.join(name),
        };
        Ok(Paths {
            profile: r(profile, "profile.toml"),
            lexicon: r(lexicon, "lexicon.txt"),
            preamble: crate::resources::preamble_path(&dirs.data, &dirs.cache)?,
            out: dirs.output.clone(),
            jobs: dirs.jobs.clone(),
            overrides: None,
            root,
        })
    }

    /// Resolve a path relative to [`Paths::root`] (absolute paths pass through).
    pub fn resolve(&self, p: &Path) -> PathBuf {
        if p.is_relative() { self.root.join(p) } else { p.to_path_buf() }
    }

    /// Ids of this job's overrides that were skipped because the profile changed under them.
    pub fn stale_overrides(&self, job: &str) -> Vec<String> {
        let Some(store) = &self.overrides else { return vec![] };
        let (Ok(mut p), Ok(o)) = (Profile::load(&self.profile), store.with(|s| s.overrides().get(job))) else { return vec![] };
        o.apply_report(&mut p).1
    }

    /// Load the profile with this job's overrides applied. Returns the ids that were overridden.
    pub fn load_for(&self, job: &str) -> Result<(Profile, Lexicon, std::collections::HashSet<String>)> {
        let mut profile = Profile::load(&self.profile)?;
        let mut touched = std::collections::HashSet::new();
        if let Some(store) = &self.overrides {
            touched = store.with(|s| s.overrides().get(job))?.apply(&mut profile);
        }
        let lex = Lexicon::load(&self.lexicon, &profile.all_skill_items())?;
        Ok((profile, lex, touched))
    }

    pub fn load(&self) -> Result<(Profile, Lexicon)> {
        let profile = Profile::load(&self.profile)?;
        let lex = Lexicon::load(&self.lexicon, &profile.all_skill_items())?;
        Ok((profile, lex))
    }
}

/// The embedded preamble for [`Paths::new`], written once per text to the temp dir (named by its
/// hash, so builds of different versions never share one file).
fn embedded_preamble() -> PathBuf {
    use std::hash::{Hash, Hasher};
    let text = crate::resources::preamble();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    let path = std::env::temp_dir().join("bullmastiff-embedded").join(format!("{:016x}", h.finish())).join(crate::resources::PREAMBLE);
    // A failed write surfaces as "reading preamble" when a build needs it.
    let _ = crate::resources::write_if_changed(&path, text);
    path
}

/// A new data folder has no profile or lexicon. Seed the missing ones from the embedded files (the
/// blank profile the first-run wizard fills in, and the default skills lexicon; D2, D5), but only
/// at their places directly in `data`: a custom `--profile` that does not exist stays an error, a
/// file the user already has is never overwritten, and no other profile is ever copied. Returns
/// the files it created.
pub fn seed_missing(data: &Path, profile: &Path, lexicon: &Path) -> Result<Vec<PathBuf>> {
    let mut seeded = vec![];
    for (dst, body) in [(profile, crate::resources::blank_profile()), (lexicon, crate::resources::get(crate::resources::LEXICON).unwrap_or_default())] {
        if dst.exists() || dst.parent() != Some(data) {
            continue;
        }
        crate::store::perms::create_private_dir_all(data).with_context(|| format!("creating {}", data.display()))?;
        std::fs::write(dst, body).with_context(|| format!("writing {}", dst.display()))?;
        crate::store::perms::make_private(dst)?;
        seeded.push(dst.to_path_buf());
    }
    Ok(seeded)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Keyword {
    pub term: String,
    pub surface: String,
    pub count: usize,
    pub weight: f64,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Report {
    pub match_pct: f64,
    pub claim_pct: f64,
    pub verified_pct: Option<f64>,
    pub headline: String,
    pub total_terms: usize,
    pub matched: Vec<Keyword>,
    /// In the profile but not on this resume.
    pub cut: Vec<Keyword>,
    /// Asked for by the JD, absent from the whole profile.
    pub gaps: Vec<Keyword>,
    /// Repeated JD words the lexicon doesn't know.
    pub unknown: Vec<(String, usize)>,
    pub trimmed: Vec<String>,
    /// On the resume but not extractable from the PDF.
    pub lost_in_pdf: Vec<String>,
    pub pages: u32,
    /// Per-skill evidence strength (best-of-N builds only).
    #[serde(default)]
    pub confidence: Vec<crate::evals::SkillEvidence>,
    #[serde(default)]
    pub confidence_score: f64,
    /// Every variant evaluated by the build loop.
    #[serde(default)]
    pub rounds: Vec<Round>,
    /// Where the JD came from, when it was fetched from a link.
    #[serde(default)]
    pub source: Option<Source>,
    /// The printed resume as addressable lines (click-to-edit).
    #[serde(default)]
    pub document: Vec<crate::tailor::DocLine>,
    /// Page limit the build was asked for (None = profile default); kept by rebuilds.
    #[serde(default)]
    pub max_pages: Option<u32>,
    /// Per-resume edits skipped because the profile line changed after they were made.
    #[serde(default)]
    pub stale_overrides: Vec<String>,
    /// Built from a described brief instead of a job description.
    #[serde(default)]
    pub from_brief: bool,
    /// Non-blocking notes about the build (e.g. the profile has no work experience yet).
    /// Left out when empty, so stored reports without notes keep their exact shape.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    /// The page limit this build fitted to (add-resume-build-options); None with fit content and
    /// for builds from before it was recorded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_limit: Option<u32>,
    /// Built with no page limit: nothing was left out for space.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fit_content: bool,
    /// A hash of what the build was made from (the profile file and the effective build options),
    /// so the HUD can tell a resume built from an older profile (add-resume-rebuild). Set by the HUD.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inputs_hash: Option<String>,
    /// Where the headline came from (jd-title-headline D3): `jd_title` (the mission's role),
    /// `profile` (a profile headline) or `fixed` (build options / an explicit headline). None for
    /// builds from before it was recorded. Left out while None, so stored reports keep their shape.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub headline_origin: Option<String>,
    /// Ranks removed from the role because the profile doesn't support them (e.g. ["Staff"]).
    /// Left out while empty (read it as `[]` when absent).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub headline_removed: Vec<String>,
    /// How the printed summary was matched to the title (summary-follows-title D4): `profile` (as
    /// written), `role_swap` (its opening is the job-title headline) or `claude` (the swap, polished
    /// by Claude). None for builds from before it was recorded, or with no summary.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary_origin: Option<String>,
    /// Why the summary stayed as written (`core::summary_fit` notes), for `profile`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary_note: Option<String>,
    /// Claude's polish that passed every check, cached by its key (set by the HUD's build path).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary_fit: Option<SummaryFit>,
    /// Why Claude's polish was refused (the guard's reason), when it was.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary_fit_refused: Option<String>,
    /// The printed summary is the one a polish is made for (`preview_summary`'s): the HUD keeps a
    /// polish refusal only then. Never stored.
    #[serde(skip)]
    pub summary_polish_target: bool,
    /// Whether everything printed reads back from the PDF (`core::pdf_check`). None for builds from
    /// before it was checked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pdf_check: Option<PdfCheck>,
}

/// A cached summary polish: the text and the key it was made for
/// (`core::summary_fit::cache_key` of the summary as written, the headline and the JD).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SummaryFit {
    pub key: String,
    pub text: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Round {
    pub round: u32,
    pub label: String,
    pub match_pct: f64,
    pub verified_pct: Option<f64>,
    pub confidence: f64,
    pub pages: u32,
    pub score: f64,
    pub best: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Source {
    pub url: String,
    pub strategy: String,
    pub title: Option<String>,
    pub company: Option<String>,
    pub quality: f64,
    pub checks: Vec<crate::evals::Check>,
}

impl Report {
    pub fn to_text(&self) -> String {
        let f = |v: &[Keyword]| v.iter().map(|k| format!("{} (x{})", k.surface, k.count)).collect::<Vec<_>>().join(", ");
        let mut s = String::from("=== ATS keyword report ===\n");
        if self.from_brief {
            s += "Built from a brief (your description of the resume), not a job description.\n";
        }
        s += &format!(
            "Keyword match vs JD:            {:5.1}%  ({} of {} terms on resume)\n",
            self.match_pct,
            self.matched.len(),
            self.total_terms
        );
        s += &format!("Coverage of what you can claim: {:5.1}%  (JD terms found anywhere in your profile)\n", self.claim_pct);
        if let Some(v) = self.verified_pct {
            s += &format!("Verified from PDF text layer: {v:.1}% keyword match\n");
        }
        for l in self.pdf_check.iter().flat_map(PdfCheck::lines) {
            s += &format!("{l}\n");
        }
        s += &format!("Headline: {}\n", self.headline);
        s += &format!("\nMatched ({}): {}\n", self.matched.len(), f(&self.matched));
        if !self.cut.is_empty() {
            s += &format!("\nIn your profile but cut for space ({}): {}\n", self.cut.len(), f(&self.cut));
        }
        if !self.gaps.is_empty() {
            s += &format!(
                "\nGaps: JD asks for these and your profile never mentions them ({}): {}\n  -> Add one to data/profile.toml only if you genuinely have that experience.\n",
                self.gaps.len(),
                f(&self.gaps)
            );
        }
        if !self.unknown.is_empty() {
            let u: Vec<String> = self.unknown.iter().map(|(w, n)| format!("{w} (x{n})")).collect();
            s += &format!("\nRepeated JD terms not in the lexicon (review; add to data/lexicon.txt if they're skills): {}\n", u.join(", "));
        }
        if !self.trimmed.is_empty() {
            s += &format!("\nTrimmed to fit the page limit:\n  - {}\n", self.trimmed.join("\n  - "));
        }
        if !self.lost_in_pdf.is_empty() {
            s += &format!("\nWarning: on the resume but not extracted from the PDF: {}\n", self.lost_in_pdf.join(", "));
        }
        if let Some(src) = &self.source {
            s += &format!("\nSource: {} via {} (extraction quality {:.2})\n", src.url, src.strategy, src.quality);
        }
        if !self.confidence.is_empty() {
            s += &format!("\nSkill confidence: {:.0}% (JD-weighted evidence strength)\n", self.confidence_score * 100.0);
            for c in &self.confidence {
                s += &format!("  {:<7} {:>4.0}%  {} <- {}\n", format!("{:?}", c.level).to_lowercase(), c.confidence * 100.0, c.surface, c.evidence);
            }
        }
        if !self.rounds.is_empty() {
            s += "\nBuild rounds:\n";
            for r in &self.rounds {
                s += &format!(
                    "  R{} {:<52} match {:5.1}%  verified {:>6}  conf {:3.0}%  score {:6.2}{}\n",
                    r.round,
                    r.label,
                    r.match_pct,
                    r.verified_pct.map(|v| format!("{v:.1}%")).unwrap_or_else(|| "--".into()),
                    r.confidence * 100.0,
                    r.score,
                    if r.best { "  <- best" } else { "" }
                );
            }
        }
        s
    }
}

fn kw(lex: &Lexicon, t: &JdTerm) -> Keyword {
    Keyword { term: lex.terms[t.term].canonical.clone(), surface: t.surface.clone(), count: t.count, weight: t.weight }
}

pub fn build_report(ctx: &Ctx, sel: &Selection, trimmed: Vec<String>, pages: u32) -> Report {
    let (jd, lex) = (ctx.jd, ctx.lex);
    let on_resume = jd.covered(&ctx.plain_text(sel), lex);
    let in_profile = jd.covered(&ctx.profile.full_plain_text(), lex);
    let total = jd.total_weight();
    let got = jd.weight_of(&on_resume);
    let have = jd.weight_of(&in_profile);
    let mut terms = jd.terms.clone();
    terms.sort_by(|a, b| b.weight.partial_cmp(&a.weight).unwrap().then(a.surface.cmp(&b.surface)));
    Report {
        match_pct: if total > 0.0 { 100.0 * got / total } else { 0.0 },
        claim_pct: if have > 0.0 { 100.0 * got / have } else { 0.0 },
        verified_pct: None,
        headline: sel.headline.clone(),
        total_terms: jd.terms.len(),
        matched: terms.iter().filter(|t| on_resume.contains(&t.term)).map(|t| kw(lex, t)).collect(),
        cut: terms
            .iter()
            .filter(|t| !on_resume.contains(&t.term) && in_profile.contains(&t.term))
            .map(|t| kw(lex, t))
            .collect(),
        gaps: terms.iter().filter(|t| !in_profile.contains(&t.term)).map(|t| kw(lex, t)).collect(),
        unknown: jd.unknown.clone(),
        trimmed,
        lost_in_pdf: vec![],
        pages,
        warnings: profile_warnings(ctx.profile),
        ..Default::default()
    }
}

pub const NO_EXPERIENCE_WARNING: &str =
    "Your profile has no work experience yet. Add it in Settings → Profile for a stronger resume.";

/// Non-blocking notes about what the profile lacks, and links left out of the PDF; the resume
/// still builds.
pub fn profile_warnings(p: &Profile) -> Vec<String> {
    let mut w = vec![];
    if p.experience.is_empty() {
        w.push(NO_EXPERIENCE_WARNING.to_string());
    }
    // Only web and email links become clickable (desktop-security-hardening D8).
    for l in p.basics.links.iter().filter(|l| crate::latex::safe_href(&l.url).is_none()) {
        w.push(format!("Link for {} skipped: only web and email links are allowed.", l.label.trim()));
    }
    w
}

pub const BRIEF_NO_KEYWORDS: &str = "this brief names no skills or technologies I recognize; name the skills, technologies or role to emphasize (e.g. \"Rust, Go and Docker for platform roles\")";

/// A brief must name at least one recognizable skill, technology or role keyword to steer selection.
pub fn check_brief(lex: &Lexicon, text: &str) -> Result<()> {
    let t = text.trim();
    if t.is_empty() {
        bail!("describe the resume you want (skills, technologies or the kind of role to emphasize)");
    }
    if t.chars().count() > 5000 {
        bail!("keep the brief under 5000 characters");
    }
    if JdAnalysis::new(t, lex).terms.is_empty() {
        bail!(BRIEF_NO_KEYWORDS);
    }
    Ok(())
}

/// Keyword analysis without building anything.
pub fn analyze(paths: &Paths, jd_text: &str) -> Result<Report> {
    let (profile, lex) = paths.load()?;
    let jda = JdAnalysis::for_jd(jd_text, &lex);
    let ctx = Ctx { profile: &profile, lex: &lex, jd: &jda };
    let sel = ctx.initial(None);
    Ok(build_report(&ctx, &sel, vec![], 0))
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TailorOpts {
    pub job: String,
    pub headline: Option<String>,
    /// An explicit page limit (the CLI's `--max-pages`); wins over `build.pages`.
    pub max_pages: Option<u32>,
    #[serde(default)]
    pub engine: Engine,
    /// Build options (add-resume-build-options): the effective defaults and per-resume options.
    #[serde(default)]
    pub build: crate::build_options::BuildOptions,
    /// The resume's stable key when it differs from `job` (a renamed mission, mission-rename D2):
    /// the file stem, the build directory and the per-resume overrides use it, `job` only the PDF
    /// title. None: `job` is the key (every new build).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// The mission's clean role title (jd-title-headline D3): when set, and no fixed headline
    /// wins, the headline is this role minus ranks the profile doesn't support (`headline_for`).
    /// None: the headline comes from the profile, as before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<String>,
    /// Claude's guarded polish of the summary (summary-follows-title D3) and the key it was made
    /// for (`core::summary_fit::cache_key` of the summary as written, the headline and the JD),
    /// from the HUD's build path or a mission's last report. Printed only for the summary
    /// `preview_summary` names, when its key still matches the summary as loaded for this build,
    /// it passes the polish checks again, the headline is from the job title, no summary is fixed
    /// and that summary wins the build. None: the swap.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary_text: Option<SummaryFit>,
}

impl TailorOpts {
    /// What names the files and the overrides: `key`, else `job`.
    pub fn key(&self) -> &str {
        self.key.as_deref().filter(|k| !k.trim().is_empty()).unwrap_or(&self.job)
    }
}


#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Output {
    pub stem: String,
    pub pdf: PathBuf,
    pub tex: PathBuf,
    pub report_txt: PathBuf,
    pub report: Report,
}

/// One compiled variant: the selection after page-fit trimming, its report, and where it was built.
struct Built {
    sel: Selection,
    report: Report,
    dir: PathBuf,
    /// Contact details the PDF's text lacks: such a build is never published.
    lost_contact: Vec<String>,
}

struct Job<'a> {
    ctx: &'a Ctx<'a>,
    preamble: String,
    keywords: Vec<String>,
    stem: String,
    max_pages: u32,
    opts: &'a TailorOpts,
}

/// Compile a selection, trimming until it fits the page limit, then verify keywords from the PDF text layer.
fn build_variant(job: &Job, mut sel: Selection, dir: &Path, log: &mut dyn FnMut(String)) -> Result<Built> {
    let ctx = job.ctx;
    // Under output/build/: private like output/ itself (D2).
    crate::store::perms::create_private_dir_all(dir)?;
    let mut trimmed = vec![];
    let mut pages;
    let mut pass = 1;
    loop {
        let tex = ctx.latex(&sel, &job.preamble, &job.opts.job, &job.keywords);
        let tex_path = dir.join(format!("{}.tex", job.stem));
        std::fs::write(&tex_path, &tex)?;
        log(format!("Compiling LaTeX (pass {pass})..."));
        pages = match compile(job.opts.engine, &tex_path, dir, log) {
            Ok(n) => n,
            Err(e) => {
                // The error names the first LaTeX error; the log keeps the engine's full output.
                if let Some(f) = e.downcast_ref::<LatexFailure>() {
                    f.output.lines().filter(|l| !l.trim().is_empty()).for_each(|l| log(format!("  {l}")));
                }
                return Err(e);
            }
        };
        log(format!("  -> {pages} page{}", if pages == 1 { "" } else { "s" }));
        if pages <= job.max_pages {
            break;
        }
        match ctx.shrink(&mut sel) {
            Some(d) => {
                log(format!("Over {}-page limit; trimming {d}", job.max_pages));
                trimmed.push(d);
            }
            None => {
                log(format!("WARNING: still {pages} pages and nothing left to trim"));
                break;
            }
        }
        pass += 1;
    }
    let mut report = build_report(ctx, &sel, trimmed, pages);
    let mut lost_contact = vec![];
    match read_pdf_text(&dir.join(format!("{}.pdf", job.stem)), pages) {
        Ok((txt, backend)) => {
            let printed = ctx.printed(&sel);
            let check = pdf_check::check(&printed, &txt);
            lost_contact = pdf_check::lost_contact(&printed, &check);
            report.pdf_check = Some(check);
            let txt = txt.split_whitespace().collect::<Vec<_>>().join(" ");
            let extracted = ctx.jd.covered(&txt, ctx.lex);
            report.verified_pct = Some(100.0 * ctx.jd.weight_of(&extracted) / ctx.jd.total_weight());
            let planned: HashSet<usize> = ctx.jd.covered(&ctx.plain_text(&sel), ctx.lex);
            let mut lost: Vec<String> = planned.difference(&extracted).map(|&t| ctx.lex.terms[t].canonical.clone()).collect();
            lost.sort();
            report.lost_in_pdf = lost;
            log(format!("Verified PDF text layer: {:.1}% keyword match ({backend})", report.verified_pct.unwrap()));
        }
        Err(e) => {
            log(pdf_check_skipped(&e));
            report.pdf_check = Some(PdfCheck::not_verified(pdf_unread_reason(&e)));
        }
    }
    report.document = ctx.doc_lines(&sel);
    Ok(Built { sel, report, dir: dir.to_path_buf(), lost_contact })
}

fn mark_overridden(report: &mut Report, ids: &std::collections::HashSet<String>) {
    for l in report.document.iter_mut() {
        l.overridden = ids.contains(&l.id);
    }
}

/// Copy the chosen variant into output/ and write its report.
///
/// A resume nobody could answer is never saved: when the PDF's text lacks the name, phone or email
/// the build fails here, before the last good files are replaced.
fn publish(paths: &Paths, stem: &str, built: &Built, report: Report, log: &mut dyn FnMut(String)) -> Result<Output> {
    if !built.lost_contact.is_empty() {
        bail!(
            "the finished PDF doesn't show {} correctly, so this resume wasn't saved. Look for unusual characters there in Settings → Profile, then build again",
            built.lost_contact.join(" or ")
        );
    }
    crate::store::perms::create_private_dir_all(&paths.out)?;
    let pdf = paths.out.join(format!("{stem}.pdf"));
    let tex = paths.out.join(format!("{stem}.tex"));
    std::fs::copy(built.dir.join(format!("{stem}.pdf")), &pdf)?;
    std::fs::copy(built.dir.join(format!("{stem}.tex")), &tex)?;
    let report_txt = paths.out.join(format!("{stem}.ats.txt"));
    std::fs::write(&report_txt, report.to_text())?;
    // Private to the user (D2): `copy` keeps the build folder's mode, which may be wider.
    for f in [&pdf, &tex, &report_txt] {
        crate::store::perms::make_private(f)?;
    }
    report.pdf_check.iter().flat_map(PdfCheck::lines).for_each(&mut *log);
    for w in &report.warnings {
        log(format!("Note: {w}"));
    }
    log(format!("Wrote {}", pdf.display()));
    Ok(Output { stem: stem.to_string(), pdf, tex, report_txt, report })
}

fn prepare<'a>(paths: &Paths, ctx: &'a Ctx<'a>, opts: &'a TailorOpts) -> Result<(Job<'a>, PathBuf)> {
    let preamble = std::fs::read_to_string(&paths.preamble).context("reading preamble")?;
    let max_pages = opts.max_pages.or(opts.build.pages.map(crate::build_options::Pages::max_pages)).unwrap_or(ctx.profile.layout.max_pages);
    let slug = slugify(opts.key());
    anyhow::ensure!(!slug.is_empty(), "job name is empty");
    let stem = format!("{}-{}-Resume", ctx.profile.basics.first_name, slug);
    let mut keywords: Vec<String> = ctx.jd.terms.iter().map(|t| ctx.lex.terms[t.term].canonical.clone()).collect();
    keywords.truncate(25);
    let build = paths.out.join("build").join(&slug);
    Ok((Job { ctx, preamble, keywords, stem, max_pages, opts }, build))
}

/// Run the single-variant pipeline (the CLI default). `log` receives progress lines.
pub fn tailor(paths: &Paths, jd_text: &str, opts: &TailorOpts, log: &mut dyn FnMut(String)) -> Result<Output> {
    let (mut profile, lex, overridden) = paths.load_for(opts.key())?;
    let jda = JdAnalysis::for_jd(jd_text, &lex);
    anyhow::ensure!(!jda.terms.is_empty(), "no known keywords found in the job description");
    log(format!("Scanned JD: {} keywords recognised", jda.terms.len()));
    let chosen = resolve(&profile, opts);
    let mut fits = fit_summaries(&mut profile, &chosen, &overridden);
    let target = polish_target(&profile, &lex, &jda, &chosen, &fits);
    let polish = checked_polish(&profile, &lex, jd_text, &chosen, target.map(|i| (i, &fits[i])), opts, log);
    // The selection is made on the swapped text; the polish is printed only for its own summary.
    let mut sel = Ctx { profile: &profile, lex: &lex, jd: &jda }.initial_with(chosen.headline.as_deref(), chosen.summary);
    let polish = polish.filter(|p| p.index == sel.summary);
    if let Some(p) = &polish {
        apply_polish(&mut profile, &mut fits, p);
    }
    let ctx = Ctx { profile: &profile, lex: &lex, jd: &jda };
    let (job, build) = prepare(paths, &ctx, opts)?;
    ctx.apply_options(&mut sel, &opts.build);
    log(format!("Headline: {}", sel.headline));
    let n: usize = sel.bullets.iter().map(Vec::len).sum();
    log(format!("Selected {n} bullets and {} projects", sel.projects.len()));
    let built = build_variant(&job, sel, &build, log)?;
    let mut report = built.report.clone();
    mark_overridden(&mut report, &overridden);
    finish_report(&mut report, &job, chosen);
    summary_report(&mut report, &fits, target, polish.as_ref(), log);
    report.stale_overrides = paths.stale_overrides(job.opts.key());
    publish(paths, &job.stem, &built, report, log)
}

/// The build options resolved against the profile: the headline to use (an explicit one, else a
/// fixed one the profile still has), the fixed summary's index, and a note for each fixed choice
/// the profile no longer has (the build then picks automatically: never text outside the profile).
struct Resolved {
    headline: Option<String>,
    summary: Option<usize>,
    notes: Vec<String>,
    /// `fixed`, `jd_title` or `profile` (the report's `headline_origin`).
    origin: &'static str,
    /// Ranks removed from the role (the report's `headline_removed`).
    removed: Vec<String>,
}

/// The headline for a mission's role (jd-title-headline D3): the role's own words with every rank
/// the profile doesn't support removed (Staff, Principal, Lead, Head of, Manager, Director, VP,
/// Vice President, Distinguished, Chief; whole words, case-insensitive). A rank is supported when
/// any profile headline or experience title contains it. Returns the headline and the removed
/// ranks as written in the role, or None when removal leaves no role noun or nothing at all (the
/// caller then falls back to a profile headline). Never adds a word the role doesn't have.
///
pub fn headline_for(role: &str, profile: &Profile) -> Option<(String, Vec<String>)> {
    crate::core::headline::from_role(role, profile)
}

/// The role a build of a mission uses for its headline (jd-title-headline D3): the mission's own
/// role once it has been derived or set (`role_by` is Some; a derived `none` or a cleared role is
/// no role), else the listing title cleaned by `clean::role_title`. None: a profile headline.
pub fn build_role(role: Option<&str>, role_by: Option<&str>, source: Option<&Source>) -> Option<String> {
    let clean = |r: &str| Some(r.trim().to_string()).filter(|r| !r.is_empty());
    if role_by.is_some() {
        return role.and_then(clean);
    }
    let s = source?;
    crate::jobs::clean::role_title(s.title.as_deref()?, s.company.as_deref())
}

fn resolve(p: &Profile, opts: &TailorOpts) -> Resolved {
    let mut notes = vec![];
    let fixed = opts.build.headline.as_deref().map(str::trim).filter(|h| !h.is_empty());
    let mut headline = opts.headline.clone().or_else(|| match fixed {
        Some(h) if p.headlines.iter().any(|x| x.trim() == h) => Some(h.to_string()),
        Some(_) => {
            notes.push("The fixed headline in your build options is no longer in your profile; this build picked one automatically.".into());
            None
        }
        None => None,
    });
    // Precedence (D3): a fixed headline, then the mission's role, then a profile headline.
    let (mut origin, mut removed) = (if headline.is_some() { "fixed" } else { "profile" }, vec![]);
    if let (None, Some(role)) = (&headline, opts.role.as_deref().map(str::trim).filter(|r| !r.is_empty())) {
        match headline_for(role, p) {
            Some((h, gone)) => {
                headline = Some(h);
                origin = "jd_title";
                removed = gone;
            }
            None => notes.push(format!("The job title \"{role}\" leaves no role your profile supports{}; the headline is from your profile.", rank_note(role, p))),
        }
    }
    let summary = opts.build.summary.as_deref().map(str::trim).filter(|s| !s.is_empty()).and_then(|want| {
        let i = p.summaries.iter().position(|x| x.text.trim() == want);
        if i.is_none() {
            notes.push("The fixed summary in your build options is no longer in your profile; this build picked one automatically.".into());
        }
        i
    });
    Resolved { headline, summary, notes, origin, removed }
}

/// How one profile summary is printed in this build (summary-follows-title D2).
#[derive(Clone, Debug)]
struct SummaryState {
    /// `profile`, `role_swap` or `claude`.
    origin: &'static str,
    /// Why it stayed as written.
    note: Option<String>,
    /// The text as loaded (the profile's, or the user's override).
    original: String,
    /// The swap, when one was tried.
    swap: Option<crate::core::summary_fit::Swap>,
}

/// Swap every summary's opening for a job-title headline, in `profile` (in memory, this build
/// only): never a summary the user overrode for this resume, and only when the headline came from
/// the job title. Claude's polish is applied later, to the winning summary only ([`Polish`]).
fn fit_summaries(profile: &mut Profile, chosen: &Resolved, overridden: &HashSet<String>) -> Vec<SummaryState> {
    use crate::core::summary_fit::{swap_opening, NOT_FROM_JOB, OWN_TEXT};
    let headline = chosen.headline.as_deref().filter(|_| chosen.origin == "jd_title");
    profile
        .summaries
        .iter_mut()
        .enumerate()
        .map(|(i, s)| {
            let original = s.text.clone();
            let Some(h) = headline else { return SummaryState { origin: "profile", note: Some(NOT_FROM_JOB.into()), original, swap: None } };
            if overridden.contains(&format!("summary/{i}")) {
                return SummaryState { origin: "profile", note: Some(OWN_TEXT.into()), original, swap: None };
            }
            let sw = swap_opening(&s.text, h);
            if sw.swapped {
                s.text = sw.text.clone();
                SummaryState { origin: "role_swap", note: None, original, swap: Some(sw) }
            } else {
                SummaryState { origin: "profile", note: sw.note.clone(), original, swap: Some(sw) }
            }
        })
        .collect()
}

/// The summary a polish is made for (`preview_summary`'s): the one the build would choose with
/// the swapped profile, when the headline is from the job title, no summary is fixed and that
/// summary was swapped.
fn polish_target(profile: &Profile, lex: &Lexicon, jd: &JdAnalysis, chosen: &Resolved, fits: &[SummaryState]) -> Option<usize> {
    let headline = chosen.headline.as_deref().filter(|_| chosen.origin == "jd_title" && chosen.summary.is_none())?;
    let i = Ctx { profile, lex, jd }.initial_with(Some(headline), None).summary;
    fits.get(i).filter(|st| st.origin == "role_swap" && st.swap.is_some()).map(|_| i)
}

/// Claude's polish, checked for this build: the summary it is for and the text to print.
struct Polish {
    index: usize,
    fit: SummaryFit,
}

/// `opts.summary_text`, when it may be printed for summary `target` (summary-follows-title D3):
/// its key is still the summary as loaded for this build, the headline and the JD (the user may
/// have edited the summary while Claude answered, and a polish of one summary never applies to
/// another); it starts with the swapped opening, ending at a word boundary; and it passes the
/// polish checks again against this profile.
fn checked_polish(profile: &Profile, lex: &Lexicon, jd_text: &str, chosen: &Resolved, target: Option<(usize, &SummaryState)>, opts: &TailorOpts, log: &mut dyn FnMut(String)) -> Option<Polish> {
    let fit = opts.summary_text.as_ref().filter(|f| !f.text.trim().is_empty())?;
    let (Some((index, st)), Some(headline)) = (target, chosen.headline.as_deref()) else { return None };
    let swap = st.swap.as_ref()?;
    let text = fit.text.trim();
    if crate::core::summary_fit::cache_key(&st.original, headline, jd_text) != fit.key {
        log("Summary: Claude's polish was made for other text or another job; printed the summary matched to the job title.".into());
        return None;
    }
    if !opens_with(text, &swap.opening) {
        log("Summary: Claude's polish no longer starts with the job title; printed the summary matched to the job title.".into());
        return None;
    }
    let f = crate::ai::summary_fit::FitInput { profile, index, swap, headline, jd: jd_text, lex };
    if let Some(why) = crate::ai::summary_fit::check(&f, text) {
        log(format!("Summary: Claude's polish failed its checks ({why}); printed the summary matched to the job title."));
        return None;
    }
    Some(Polish { index, fit: SummaryFit { key: fit.key.clone(), text: text.to_string() } })
}

/// Whether `text` starts with `opening` (case and whitespace aside) and the opening ends a word.
fn opens_with(text: &str, opening: &str) -> bool {
    let squash = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let (t, o) = (squash(text), squash(opening));
    !o.is_empty() && t.starts_with(&o) && !t[o.len()..].chars().next().is_some_and(char::is_alphanumeric)
}

/// Print `polish` in `profile` and mark its summary `claude`.
fn apply_polish(profile: &mut Profile, fits: &mut [SummaryState], polish: &Polish) {
    profile.summaries[polish.index].text = polish.fit.text.clone();
    fits[polish.index].origin = "claude";
}

/// The report's summary origin and note, for the summary the build printed; the polish it
/// printed (cached for the next rebuild) and whether it is the summary a polish is made for.
fn summary_report(report: &mut Report, fits: &[SummaryState], target: Option<usize>, polish: Option<&Polish>, log: &mut dyn FnMut(String)) {
    let printed = report.document.iter().find_map(|l| l.id.strip_prefix("summary/").and_then(|i| i.parse::<usize>().ok()));
    report.summary_polish_target = printed.is_some() && printed == target;
    report.summary_fit = polish.filter(|p| printed == Some(p.index) && fits.get(p.index).is_some_and(|st| st.origin == "claude")).map(|p| p.fit.clone());
    let Some(st) = printed.and_then(|i| fits.get(i)) else { return };
    report.summary_origin = Some(st.origin.to_string());
    report.summary_note = st.note.clone();
    log(match (st.origin, &st.note) {
        ("claude", _) => "Summary: matched to the job title, polished by Claude".to_string(),
        ("role_swap", _) => "Summary: matched to the job title".to_string(),
        (_, Some(n)) => format!("Summary: as written ({n})"),
        _ => "Summary: as written".to_string(),
    });
}

/// What `preview_summary` gives the HUD's build path for Claude's polish.
pub struct SummaryPreview {
    /// The summary the build will choose.
    pub index: usize,
    /// Its text as loaded (the cache key's summary).
    pub original: String,
    /// Its swap (always swapped here).
    pub swap: crate::core::summary_fit::Swap,
    /// The job-title headline.
    pub headline: String,
    /// The profile with the per-resume overrides applied and every summary swapped.
    pub profile: Profile,
    pub lex: Lexicon,
}

impl SummaryPreview {
    /// The polish's input for this summary and job description.
    pub fn fit_input<'a>(&'a self, jd: &'a str) -> crate::ai::summary_fit::FitInput<'a> {
        crate::ai::summary_fit::FitInput { profile: &self.profile, index: self.index, swap: &self.swap, headline: &self.headline, jd, lex: &self.lex }
    }
}

/// The summary a build of `opts` would polish (summary-follows-title D3), resolved with the same
/// functions the build uses: Some only when the headline comes from the job title, no summary is
/// fixed in the build options, the user has no override for the chosen summary, and its opening
/// was swapped.
pub fn preview_summary(paths: &Paths, jd_text: &str, opts: &TailorOpts) -> Result<Option<SummaryPreview>> {
    let (mut profile, lex, overridden) = paths.load_for(opts.key())?;
    let chosen = resolve(&profile, opts);
    let headline = match (&chosen.headline, chosen.origin, chosen.summary) {
        (Some(h), "jd_title", None) => h.clone(),
        _ => return Ok(None),
    };
    // No summary printed, or a build that fails for want of keywords: no polish to pay for.
    if !opts.build.sections().summary {
        return Ok(None);
    }
    let jda = JdAnalysis::for_jd(jd_text, &lex);
    if jda.terms.is_empty() {
        return Ok(None);
    }
    let fits = fit_summaries(&mut profile, &chosen, &overridden);
    let Some(index) = polish_target(&profile, &lex, &jda, &chosen, &fits) else { return Ok(None) };
    let Some(st) = fits.into_iter().nth(index) else { return Ok(None) };
    let Some(swap) = st.swap else { return Ok(None) };
    Ok(Some(SummaryPreview { index, original: st.original, swap, headline, profile, lex }))
}

/// " once <ranks> are left out" when the role has ranks the profile doesn't support.
fn rank_note(role: &str, p: &Profile) -> String {
    let ranks = crate::core::headline::unsupported_ranks(role, p);
    if ranks.is_empty() {
        String::new()
    } else {
        format!(" once {} {} left out", ranks.join(", "), if ranks.len() == 1 { "is" } else { "are" })
    }
}

/// What every build's report records about the options it was built with.
fn finish_report(report: &mut Report, job: &Job, chosen: Resolved) {
    report.headline_origin = Some(chosen.origin.to_string());
    report.headline_removed = chosen.removed;
    let notes = chosen.notes;
    report.max_pages = job.opts.max_pages;
    report.fit_content = job.max_pages == u32::MAX;
    report.page_limit = (!report.fit_content).then_some(job.max_pages);
    report.warnings.extend(notes);
}

/// Re-eval rounds after the best-of-N round.
const MAX_REEVAL_ROUNDS: u32 = 2;
/// Re-eval stops once a round improves the score by less than this.
const MIN_GAIN: f64 = 0.5;

/// Best-of-N build with eval and re-eval loops.
///
/// Round 1 compiles the baseline plus headline/summary variants and scores each by
/// PDF-verified match, skill-evidence confidence, and page fit. Re-eval rounds then try to turn
/// weakly evidenced JD skills into strong ones by promoting true profile bullets, adopting any
/// improvement and stopping once a round gains less than `MIN_GAIN`. Nothing outside the profile is ever added.
pub fn tailor_best(paths: &Paths, jd_text: &str, opts: &TailorOpts, log: &mut dyn FnMut(String)) -> Result<Output> {
    use crate::evals::{candidate_score, skill_confidence, Level};
    let (mut profile, lex, overridden) = paths.load_for(opts.key())?;
    let jda = JdAnalysis::for_jd(jd_text, &lex);
    anyhow::ensure!(!jda.terms.is_empty(), "no known keywords found in the job description");
    log(format!("Scanned JD: {} keywords recognised", jda.terms.len()));
    let chosen = resolve(&profile, opts);
    // Every summary variant is swapped before it is scored (summary-follows-title D2a); the
    // variants are compared on the swapped text alone, and Claude's polish is printed only when
    // its own summary wins.
    let mut fits = fit_summaries(&mut profile, &chosen, &overridden);
    let target = polish_target(&profile, &lex, &jda, &chosen, &fits);
    let polish = checked_polish(&profile, &lex, jd_text, &chosen, target.map(|i| (i, &fits[i])), opts, log);
    let ctx = Ctx { profile: &profile, lex: &lex, jd: &jda };
    let (job, build) = prepare(paths, &ctx, opts)?;

    // ---- Round 1: baseline + variants. A fixed or role headline is the only one tried, so its
    // variants differ in the summary alone.
    let mut baseline = ctx.initial_with(chosen.headline.as_deref(), chosen.summary);
    ctx.apply_options(&mut baseline, &opts.build);
    let mut variants: Vec<(String, Selection)> = vec![("baseline".into(), baseline.clone())];
    let headlines: Vec<Option<String>> = match &chosen.headline {
        Some(h) => vec![Some(h.clone())],
        None => ctx.ranked_headlines().into_iter().take(2).map(Some).collect(),
    };
    let summaries: Vec<usize> = match chosen.summary {
        Some(i) => vec![i],
        // No summary in the profile: still try the headlines (index 0 prints no summary).
        None => Some(ctx.ranked_summaries().into_iter().take(2).collect::<Vec<_>>()).filter(|v| !v.is_empty()).unwrap_or_else(|| vec![0]),
    };
    'outer: for (hi, h) in headlines.iter().enumerate() {
        for (si, &s) in summaries.iter().enumerate() {
            let mut sel = ctx.initial_with(h.as_deref(), Some(s));
            ctx.apply_options(&mut sel, &opts.build);
            if sel.headline == baseline.headline && sel.summary == baseline.summary {
                continue;
            }
            variants.push((format!("headline #{} + summary #{}", hi + 1, si + 1), sel));
            if variants.len() >= 4 {
                break 'outer;
            }
        }
    }

    let mut rounds: Vec<Round> = vec![];
    let mut best: Option<(Built, f64, Vec<crate::evals::SkillEvidence>, f64, usize)> = None;
    for (i, (label, sel)) in variants.into_iter().enumerate() {
        log(format!("Round 1 · building {label} ..."));
        let built = build_variant(&job, sel, &build.join(format!("r1-{i}")), log)?;
        let (conf, cscore) = skill_confidence(&ctx, &built.sel);
        let score = candidate_score(&built.report, cscore, job.max_pages);
        log(format!(
            "Round 1 · {label}: match {:.1}% · verified {} · confidence {:.0}% · {} page(s) → score {score:.2}",
            built.report.match_pct,
            built.report.verified_pct.map(|v| format!("{v:.1}%")).unwrap_or_else(|| "--".into()),
            cscore * 100.0,
            built.report.pages
        ));
        rounds.push(Round {
            round: 1,
            label,
            match_pct: built.report.match_pct,
            verified_pct: built.report.verified_pct,
            confidence: cscore,
            pages: built.report.pages,
            score,
            best: false,
        });
        if best.as_ref().is_none_or(|b| score > b.1 + 1e-9) {
            best = Some((built, score, conf, cscore, rounds.len() - 1));
        }
    }
    let (mut best_built, mut best_score, mut best_conf, mut best_cscore, mut best_idx) = best.expect("at least the baseline");
    log(format!("Round 1 winner: {} (score {best_score:.2})", rounds[best_idx].label));

    // ---- Re-eval rounds: strengthen weakly evidenced skills with true bullets (a different skill each round).
    let mut tried: HashSet<usize> = HashSet::new();
    for round in 2..=1 + MAX_REEVAL_ROUNDS {
        let mut weak: Vec<&crate::evals::SkillEvidence> = best_conf.iter().filter(|c| c.level != Level::Strong).collect();
        weak.sort_by(|a, b| a.confidence.partial_cmp(&b.confidence).unwrap().then(b.weight.partial_cmp(&a.weight).unwrap()));
        let weak_idx: Vec<usize> = weak
            .iter()
            .filter_map(|c| lex.terms.iter().position(|t| t.canonical == c.term))
            .filter(|i| !tried.contains(i))
            .collect();
        log(format!("Re-eval round {round}: {} skill(s) below strong evidence", weak_idx.len()));
        let mut sel = best_built.sel.clone();
        let Some((promoted, change)) = ctx.promote_evidence(&mut sel, &weak_idx) else {
            log("  No unused bullet can strengthen them; converged.".into());
            break;
        };
        tried.insert(promoted);
        log(format!("  Trying: strengthen {change}"));
        let built = build_variant(&job, sel, &build.join(format!("r{round}")), log)?;
        let (conf, cscore) = skill_confidence(&ctx, &built.sel);
        let score = candidate_score(&built.report, cscore, job.max_pages);
        let gain = score - best_score;
        log(format!(
            "  Round {round}: match {:.1}% · confidence {:.0}% → score {score:.2} ({gain:+.2})",
            built.report.match_pct,
            cscore * 100.0
        ));
        rounds.push(Round {
            round,
            label: format!("strengthen {}", change.split(" via ").next().unwrap_or(&change)),
            match_pct: built.report.match_pct,
            verified_pct: built.report.verified_pct,
            confidence: cscore,
            pages: built.report.pages,
            score,
            best: false,
        });
        // Scores are deterministic, so any strict improvement is adopted; small gains end the loop.
        if gain > 1e-9 {
            log("  Kept (improved).".into());
            best_built = built;
            best_score = score;
            best_conf = conf;
            best_cscore = cscore;
            best_idx = rounds.len() - 1;
        } else {
            log("  Discarded (no improvement).".into());
        }
        if gain < MIN_GAIN && gain > 1e-9 {
            log(format!("  Gain below {MIN_GAIN}; converged."));
            break;
        }
    }
    rounds[best_idx].best = true;
    log(format!(
        "Selected: {} · match {:.1}% · confidence {:.0}% · score {best_score:.2}",
        rounds[best_idx].label,
        best_built.report.match_pct,
        best_cscore * 100.0
    ));

    // The winner prints Claude's polish only when it chose the polished summary: build it once
    // more with the polish in place.
    let polish = polish.filter(|p| p.index == best_built.sel.summary);
    let Some(p) = polish else {
        let mut report = best_built.report.clone();
        report.confidence = best_conf;
        report.confidence_score = best_cscore;
        report.rounds = rounds;
        mark_overridden(&mut report, &overridden);
        finish_report(&mut report, &job, chosen);
        summary_report(&mut report, &fits, target, None, log);
        report.stale_overrides = paths.stale_overrides(job.opts.key());
        return publish(paths, &job.stem, &best_built, report, log);
    };
    apply_polish(&mut profile, &mut fits, &p);
    let pctx = Ctx { profile: &profile, lex: &lex, jd: &jda };
    let (pjob, _) = prepare(paths, &pctx, opts)?;
    log("Building the winner with Claude's polished summary ...".into());
    let mut final_built = build_variant(&pjob, best_built.sel.clone(), &build.join("polished"), log)?;
    // Lines trimmed for space while choosing stay listed.
    let mut trimmed = best_built.report.trimmed.clone();
    trimmed.append(&mut final_built.report.trimmed);
    final_built.report.trimmed = trimmed;
    let (conf, cscore) = skill_confidence(&pctx, &final_built.sel);
    let mut report = final_built.report.clone();
    report.confidence = conf;
    report.confidence_score = cscore;
    report.rounds = rounds;
    mark_overridden(&mut report, &overridden);
    finish_report(&mut report, &pjob, chosen);
    summary_report(&mut report, &fits, target, Some(&p), log);
    report.stale_overrides = paths.stale_overrides(pjob.opts.key());
    publish(paths, &pjob.stem, &final_built, report, log)
}

pub fn slugify(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if c == '+' {
            out.push_str("plus");
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    out.trim_end_matches('-').to_string()
}

/// A failed LaTeX run. It displays as one line naming the first LaTeX error (what the HUD shows);
/// the engine's full output is kept for the build log.
#[derive(Debug)]
pub struct LatexFailure {
    pub first_error: Option<String>,
    pub output: String,
    /// The engine needed the network for its first download and had none (desktop-first-run D7).
    pub offline: bool,
}

impl std::fmt::Display for LatexFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.offline {
            return f.write_str(crate::core::latex_warmup::OFFLINE);
        }
        match &self.first_error {
            Some(e) => write!(f, "LaTeX compilation failed: {e}"),
            None => {
                let tail: Vec<&str> = self.output.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
                let last = tail.last().copied().unwrap_or("no output from the LaTeX engine");
                write!(f, "LaTeX compilation failed: {}", last.chars().take(200).collect::<String>())
            }
        }
    }
}

impl std::error::Error for LatexFailure {}

/// The first TeX error line ("! LaTeX Error: ...", "! Undefined control sequence."), with the
/// "l.<n> ..." line that locates it when there is one.
pub fn first_latex_error(output: &str) -> Option<String> {
    let lines: Vec<&str> = output.lines().collect();
    let i = lines.iter().position(|l| l.starts_with("! "))?;
    let mut msg = lines[i].trim_end().chars().take(200).collect::<String>();
    if let Some(at) = lines[i + 1..].iter().take(12).find(|l| l.starts_with("l.")) {
        let at: String = at.trim_end().chars().take(80).collect();
        msg.push_str(&format!(" (at {at})"));
    }
    Some(msg)
}

/// Compile `tex` in `dir` with tectonic through `warmup` (desktop-first-run D7): a build that
/// starts while the PDF engine warms up waits for it and logs its first-time step; a missing
/// engine and a first download with no network fail with plain copy; the `.tex` is kept.
pub fn compile_tectonic_with(warmup: &crate::core::latex_warmup::Warmup, tex: &Path, dir: &Path, log: &mut dyn FnMut(String)) -> Result<u32> {
    warmup.wait(log);
    let file = tex.file_name().context("the .tex has no file name")?;
    let output = warmup
        .command()?
        .args(["--keep-intermediates", "--chatter", "minimal", "--outdir", "."])
        .arg(file)
        .current_dir(dir)
        .output()
        .map_err(|_| anyhow::anyhow!(crate::core::latex_warmup::MISSING))?;
    let pages = finish_compile(tex, output)?;
    warmup.mark_ready();
    Ok(pages)
}

/// Compile a .tex in `dir` with tectonic; returns the page count.
pub fn compile_tex(tex: &Path, dir: &Path) -> Result<u32> {
    compile(Engine::Tectonic, tex, dir, &mut |_| {})
}

/// pdflatex or xelatex for `file`: never `\write18` (`-no-shell-escape`), and reads and writes
/// only under the working dir (`openin_any=p`, `openout_any=p`; desktop-security-hardening 8.2).
pub fn latex_command(engine: Engine, file: &std::ffi::OsStr) -> Command {
    let mut c = Command::new(match engine {
        Engine::Pdflatex => "pdflatex",
        _ => "xelatex",
    });
    c.args(["-no-shell-escape", "-interaction=nonstopmode", "-halt-on-error"])
        .env("openin_any", "p")
        .env("openout_any", "p")
        .arg(file);
    c
}

fn compile(engine: Engine, tex: &Path, dir: &Path, log: &mut dyn FnMut(String)) -> Result<u32> {
    // tectonic: a vetted absolute path (the override, the desktop app's bundled tectonic, the
    // install folders, then PATH; tools.rs), through the warm-up (latex_warmup.rs).
    if matches!(engine, Engine::Tectonic) {
        return compile_tectonic_with(&crate::core::latex_warmup::global(), tex, dir, log);
    }
    let file = tex.file_name().unwrap();
    let output = latex_command(engine, file).current_dir(dir).output().context("running the LaTeX engine (is it installed and on PATH?)")?;
    finish_compile(tex, output)
}

/// A finished LaTeX run: the page count from the `.aux`, or the failure.
fn finish_compile(tex: &Path, output: std::process::Output) -> Result<u32> {
    if !output.status.success() {
        let out = format!("{}\n{}", String::from_utf8_lossy(&output.stdout), String::from_utf8_lossy(&output.stderr));
        let offline = crate::core::latex_warmup::is_offline(&out);
        return Err(LatexFailure { first_error: first_latex_error(&out), output: out, offline }.into());
    }
    let aux = std::fs::read_to_string(tex.with_extension("aux")).context("reading .aux for page count")?;
    aux.lines()
        .filter_map(|l| l.strip_prefix("\\resumepages{"))
        .filter_map(|l| l.trim_end_matches('}').parse::<u32>().ok())
        .next_back()
        .context("page count not found in .aux")
}

/// The build log's line when no PDF text backend works here (neither pdftotext nor Pdfium;
/// desktop-core-portable D6). No install command.
pub const PDFTOTEXT_MISSING: &str = "PDF text check skipped: PDF reading isn't available on this computer. The PDF was built but not checked.";

/// The built PDF's text and the backend that read it (`pdf_text`, the process's setting).
fn read_pdf_text(pdf: &Path, pages: u32) -> std::result::Result<(String, &'static str), crate::core::pdf_text::PdfTextError> {
    let reader = crate::core::pdf_text::active()?;
    let mut limits = crate::core::pdf_text::Limits::default();
    // "Fit content" has no page limit, and every page is checked.
    limits.max_pages = limits.max_pages.max(pages);
    Ok((reader.extract(pdf, &limits)?, reader.name()))
}

/// Why the PDF was not read back, for the report (`Missing`'s own copy is about uploads).
fn pdf_unread_reason(e: &crate::core::pdf_text::PdfTextError) -> String {
    match e {
        crate::core::pdf_text::PdfTextError::Missing => "this computer has no PDF reader the app can use".to_string(),
        other => other.to_string(),
    }
}

/// Why the PDF text check was skipped, for the build log.
fn pdf_check_skipped(e: &crate::core::pdf_text::PdfTextError) -> String {
    match e {
        crate::core::pdf_text::PdfTextError::Missing => PDFTOTEXT_MISSING.to_string(),
        other => format!("PDF text check skipped: {other}"),
    }
}
