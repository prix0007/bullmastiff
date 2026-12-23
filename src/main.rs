use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use resume::build_options::BuildOptions;
use resume::engine::{self, Engine, Paths, TailorOpts};
use resume::server::AppConfig;
use std::io::Read;
use std::path::{Path, PathBuf};

/// Tailor Jordan's LaTeX resume to a job description and compile it to PDF.
#[derive(Parser)]
#[command(version)]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
    /// Master profile (TOML). Default: profile.toml in the data folder.
    #[arg(long, global = true)]
    profile: Option<PathBuf>,
    /// Keyword lexicon. Default: lexicon.txt in the data folder.
    #[arg(long, global = true)]
    lexicon: Option<PathBuf>,
    /// The data folder (also RESUME_DATA_DIR). Default: data/ in a source checkout that has one,
    /// else the system's app data folder. Cache, logs, output/ and jobs/ go inside it.
    #[arg(long, global = true)]
    data_dir: Option<PathBuf>,
}

#[derive(Subcommand)]
enum Cmd {
    /// Build a tailored PDF: <first-name>-<JOB-NAME>-Resume.pdf
    Tailor {
        /// Job description file ("-" reads stdin).
        #[arg(long)]
        jd: PathBuf,
        /// Job name used in the file name, e.g. "Stripe Senior Frontend Engineer".
        #[arg(long)]
        job: String,
        /// Override the headline under your name (otherwise the best-matching one is used).
        #[arg(long)]
        headline: Option<String>,
        #[arg(long, value_enum, default_value_t = Engine::Tectonic)]
        engine: Engine,
        /// Output folder. Default: the data folder's output folder.
        #[arg(long)]
        out: Option<PathBuf>,
        /// LaTeX preamble. Default: templates/preamble.tex in the data folder, else the built-in one.
        #[arg(long)]
        preamble: Option<PathBuf>,
        /// Override the page limit from the profile.
        #[arg(long)]
        max_pages: Option<u32>,
    },
    /// Show JD keywords and what your profile covers, without building anything.
    Analyze {
        #[arg(long)]
        jd: PathBuf,
    },
    /// Clean a saved job description (page chrome, repeats, bullets). A dry run unless --write;
    /// --write keeps the original under .raw/ beside the file.
    CleanJd {
        #[arg(long)]
        jd: PathBuf,
        #[arg(long)]
        write: bool,
    },
    /// Build from a description of the resume you want instead of a job description.
    Brief {
        /// The brief, e.g. "1 page, platform roles, emphasize Rust, Go and Docker".
        #[arg(long, conflicts_with = "file")]
        text: Option<String>,
        /// Read the brief from a file ("-" reads stdin).
        #[arg(long)]
        file: Option<PathBuf>,
        #[arg(long)]
        job: String,
        #[arg(long)]
        headline: Option<String>,
        #[arg(long)]
        out: Option<PathBuf>,
        #[arg(long)]
        max_pages: Option<u32>,
    },
    /// Fetch a job listing link, evaluate the extraction, and build the best-scoring resume.
    FromUrl {
        /// Job listing URL (Greenhouse, Lever, Ashby, or any career page).
        #[arg(long)]
        url: String,
        /// Job name for the file; derived from the listing's title and company when omitted.
        #[arg(long)]
        job: Option<String>,
        #[arg(long)]
        headline: Option<String>,
        #[arg(long)]
        out: Option<PathBuf>,
        #[arg(long)]
        max_pages: Option<u32>,
    },
    /// Build a resume for every job link in a file (comma/newline separated; `#` comments allowed).
    Batch {
        /// Text file of job links.
        #[arg(long)]
        file: PathBuf,
        #[arg(long)]
        out: Option<PathBuf>,
        /// Only show which links would be built.
        #[arg(long)]
        dry_run: bool,
        /// Builds to run at once (1-4).
        #[arg(long, default_value_t = 2, value_parser = clap::value_parser!(u8).range(1..=4))]
        parallel: u8,
        #[arg(long)]
        headline: Option<String>,
        #[arg(long)]
        max_pages: Option<u32>,
    },
    /// Draft a cover letter from the profile and a JD (DRAFT: review and approve it in the HUD).
    CoverLetter(GenArgs),
    /// Draft answers to application questions (one per line in --questions) from the profile.
    Answers(GenArgs),
    /// Draft interview prep: likely questions per must-have with profile evidence, and the gaps.
    InterviewPrep(GenArgs),
    /// Serve MCP tools on stdio for Claude Code or Claude Desktop (search, rank, tailor, list
    /// applications, draft cover letters). Register: claude mcp add resume -- <path>/resume mcp
    Mcp {
        /// Like --data-dir, for tests: a new folder starts blank unless --profile/--lexicon name files to copy in.
        #[arg(long)]
        workspace: Option<PathBuf>,
    },
    /// Import a JSON data directory into its database, as `serve` does on the first start.
    Import {
        /// The data directory, e.g. data.
        dir: PathBuf,
        /// Only report what would be imported, skipped or fail; write nothing.
        #[arg(long)]
        dry_run: bool,
        /// Print the result as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Check this install: folders, database, tools, PDF text, keychain, browser, AI provider and
    /// Gmail. Read-only and redacted (no addresses, keys or tokens). Exits 1 when a check fails.
    Doctor {
        /// Print the report as JSON.
        #[arg(long)]
        json: bool,
        /// Also build a 1-page sample PDF (can take a minute on the first run).
        #[arg(long)]
        deep: bool,
        /// Check this workspace (as `serve --workspace` uses it) instead of the project's data/.
        #[arg(long)]
        workspace: Option<PathBuf>,
    },
    /// Copy an existing data folder into a new, empty one (never automatic). The source is only
    /// read; the database is copied with VACUUM INTO and every table's row count is checked.
    MigrateData {
        /// A checkout (with data/, output/, jobs/) or a data folder.
        #[arg(long)]
        from: PathBuf,
        /// The new data folder: missing or empty.
        #[arg(long)]
        to: PathBuf,
        /// Where the auto-apply browser profile goes (default: <to>/cache).
        #[arg(long)]
        cache_dir: Option<PathBuf>,
        /// Show what would be copied, with row counts and sizes; write nothing.
        #[arg(long)]
        dry_run: bool,
        /// Also copy the auto-apply browser profile (its size is shown first).
        #[arg(long)]
        with_browser_profile: bool,
        /// Copy even though a server answers on the probed port (the data lock still applies).
        #[arg(long)]
        force_live: bool,
        /// Print the outcome as JSON.
        #[arg(long)]
        json: bool,
        /// Ports where the source's server would answer (default 7878).
        #[arg(long = "live-port", hide = true)]
        live_ports: Vec<u16>,
    },
    /// Run the HUD web app on http://127.0.0.1:<port> (loopback only).
    Serve {
        /// Loopback port; 0 picks a free one (named in the "online" line).
        #[arg(long, default_value_t = 7878)]
        port: u16,
        /// Open the HUD in the system's default browser.
        #[arg(long)]
        open: bool,
        /// Like --data-dir, for tests: a new folder starts blank unless --profile/--lexicon name files to copy in.
        #[arg(long)]
        workspace: Option<PathBuf>,
        /// No effect: the per-launch session cookie is always required now; kept so old scripts run.
        #[arg(long, hide = true)]
        session: bool,
    },
}

#[derive(clap::Args)]
struct GenArgs {
    /// Job description file ("-" reads stdin).
    #[arg(long)]
    jd: PathBuf,
    /// Job name, e.g. "Stripe Senior Frontend Engineer".
    #[arg(long)]
    job: String,
    /// Company name to address (only the company and role come from outside the profile).
    #[arg(long)]
    company: Option<String>,
    /// Role title (defaults to the job name).
    #[arg(long)]
    role: Option<String>,
    /// Answers: a file with one question per line ("-" reads stdin).
    #[arg(long)]
    questions: Option<PathBuf>,
    /// Reword the draft with the connected Claude provider (ANTHROPIC_API_KEY); fact-guarded.
    #[arg(long)]
    polish: bool,
    /// Print the draft, covered must-haves, gaps and notes as JSON.
    #[arg(long)]
    json: bool,
}

/// Run one generator and print the draft (stdout) and its gaps and notes (stderr).
fn run_generator(paths: &Paths, kind: resume::generate::DocKind, a: GenArgs) -> Result<()> {
    use resume::generate::{self as g, GenInput};
    let (profile, lex) = paths.load()?;
    let questions = match (&a.questions, kind) {
        (Some(f), _) => read_jd(f)?.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect(),
        (None, g::DocKind::Answers) => anyhow::bail!("give the questions with --questions <file> (one per line)"),
        (None, _) => vec![],
    };
    let input = GenInput { jd: read_jd(&a.jd)?, company: a.company, role: Some(a.role.unwrap_or_else(|| a.job.clone())), questions };
    let provider: Option<Box<dyn resume::ai::Provider>> = if resume::core::release::test_switch("RESUME_FAKE_ASSISTANT") {
        Some(Box::new(resume::ai::Fake))
    } else {
        resume::ai::ClaudeApi::from_env().map(|p| Box::new(p) as Box<dyn resume::ai::Provider>)
    };
    let out = g::generate(kind, &profile, &lex, &input, provider.as_deref(), a.polish)?.with_unavailable_note(g::POLISH_UNAVAILABLE_NO_KEY);
    let d = &out.draft;
    if a.json {
        let v = serde_json::json!({
            "kind": kind.as_str(),
            "job": a.job,
            "status": "draft",
            "body": d.body,
            "covered": d.covered,
            "gaps": d.gaps,
            "notes": d.notes,
            "items": d.items,
            "polish": out.polish,
        });
        println!("{}", serde_json::to_string_pretty(&v)?);
    } else {
        println!("{}", d.body);
    }
    eprintln!("DRAFT: review it and approve it in the HUD before you use it.");
    if !d.gaps.is_empty() {
        eprintln!("Not in your profile (left out of the text): {}", d.gaps.join(", "));
    }
    for n in &d.notes {
        eprintln!("Note: {n}");
    }
    Ok(())
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    // clean-jd reads one file only: it never resolves or creates the data folder.
    if let Cmd::CleanJd { jd, write } = &cli.cmd {
        return clean_jd(jd, *write);
    }
    // import works on its own --dir only: it never resolves, creates or seeds the data folder, so a
    // later migrate-data still finds an empty target.
    if let Cmd::Import { dir, dry_run, json } = &cli.cmd {
        return import(dir, *dry_run, *json);
    }
    // migrate-data reads --from and writes --to only: the data folder is never resolved or seeded.
    if let Cmd::MigrateData { from, to, cache_dir, dry_run, with_browser_profile, force_live, json, live_ports } = &cli.cmd {
        let abs = |p: &Path| if p.is_absolute() { p.to_path_buf() } else { std::env::current_dir().map(|d| d.join(p)).unwrap_or_else(|_| p.to_path_buf()) };
        let mut opts = resume::cli::migrate::MigrateOpts::new(abs(from), abs(to));
        opts.cache = cache_dir.as_deref().map(abs);
        opts.dry_run = *dry_run;
        opts.with_browser_profile = *with_browser_profile;
        opts.force_live = *force_live;
        if !live_ports.is_empty() {
            opts.live_ports = live_ports.clone();
        }
        return migrate_data(&opts, *json);
    }
    let workspace = match &cli.cmd {
        Cmd::Serve { workspace, .. } | Cmd::Mcp { workspace } => workspace.clone(),
        _ => None,
    };
    anyhow::ensure!(workspace.is_none() || cli.data_dir.is_none(), "use --data-dir or --workspace, not both");
    let env = |k: &str| std::env::var(k).ok();
    let dirs = resume::dirs::AppDirs::resolve(cli.data_dir.as_deref().or(workspace.as_deref()), &env)?;
    let (profile, lexicon) = match &workspace {
        Some(_) => {
            copy_into_workspace(&dirs, cli.profile.as_deref(), "profile.toml")?;
            copy_into_workspace(&dirs, cli.lexicon.as_deref(), "lexicon.txt")?;
            (None, None)
        }
        None => (cli.profile, cli.lexicon),
    };
    let mut paths = Paths::from_dirs(&dirs, profile.as_deref(), lexicon.as_deref())?;
    // The PDF engine's cache rule and warm-up (desktop-first-run D7; latex_warmup.rs): its own
    // cache only for the OS per-user dirs; a checkout, --data-dir, --workspace and RESUME_DATA_DIR
    // keep tectonic's shared cache, as before.
    let latex_cache = (dirs.source == resume::dirs::DirSource::Os).then(|| dirs.cache.clone());
    resume::latex_warmup::install(resume::latex_warmup::Warmup::new(resume::latex_warmup::WarmupConfig::from_env(latex_cache)));
    // doctor and migrate-data only read the data they look at: nothing is seeded for them.
    if let Cmd::Doctor { json, deep, workspace } = &cli.cmd {
        return doctor(&paths, workspace.as_deref(), *json, *deep);
    }
    // A new data folder starts from the embedded blank profile and default lexicon (D5).
    for f in engine::seed_missing(&dirs.data, &paths.profile, &paths.lexicon)? {
        eprintln!("Created {} (first run)", f.display());
    }

    match cli.cmd {
        Cmd::CleanJd { .. } | Cmd::Import { .. } | Cmd::Doctor { .. } | Cmd::MigrateData { .. } => unreachable!("handled before seeding"),
        Cmd::Analyze { jd } => {
            let report = engine::analyze(&paths, &read_jd(&jd)?)?;
            print!("{}", report.to_text());
        }
        Cmd::Tailor { jd, job, headline, engine, out, preamble, max_pages } => {
            set_out(&mut paths, out.as_deref());
            if let Some(p) = preamble {
                paths.preamble = paths.resolve(&p);
            }
            let opts = TailorOpts { job, headline, max_pages, engine, build: resume_defaults(&paths), key: None, role: None, summary_text: None };
            let o = engine::tailor(&paths, &read_jd(&jd)?, &opts, &mut |line| eprintln!("  {line}"))?;
            print!("{}", o.report.to_text());
            let pages = o.report.pages;
            println!("\nPDF:    {}  ({pages} page{})", o.pdf.display(), if pages == 1 { "" } else { "s" });
            println!("{}", page_limit_line(&o.report));
            println!("LaTeX:  {}", o.tex.display());
            println!("Report: {}", o.report_txt.display());
        }
        Cmd::Brief { text, file, job, headline, out, max_pages } => {
            set_out(&mut paths, out.as_deref());
            let brief = match (text, file) {
                (Some(t), _) => t,
                (None, Some(f)) => read_jd(&f)?,
                (None, None) => anyhow::bail!("give the brief with --text or --file"),
            };
            let (_, lex) = paths.load()?;
            engine::check_brief(&lex, &brief)?;
            let opts = TailorOpts { job, headline, max_pages, engine: Engine::Tectonic, build: resume_defaults(&paths), key: None, role: None, summary_text: None };
            let mut o = engine::tailor(&paths, brief.trim(), &opts, &mut |line| eprintln!("  {line}"))?;
            o.report.from_brief = true;
            std::fs::write(&o.report_txt, o.report.to_text())?;
            print!("{}", o.report.to_text());
            println!("\nPDF:    {}  ({} page{})", o.pdf.display(), o.report.pages, if o.report.pages == 1 { "" } else { "s" });
            println!("{}", page_limit_line(&o.report));
        }
        Cmd::FromUrl { url, job, headline, out, max_pages } => {
            set_out(&mut paths, out.as_deref());
            let (_, lex) = paths.load()?;
            let quality = |p: &resume::fetch::JobPosting| resume::evals::extraction_quality(p, &lex);
            let mut log = |line: String| eprintln!("  {line}");
            let mut posting = resume::fetch::fetch_job(&url, &resume::fetch::HttpSources::from_env(), &quality, &mut log)?;
            let q = quality(&posting);
            let intake = resume::jobs::clean::polish_posting(&mut posting);
            let job = job.unwrap_or_else(|| link_name(&posting));
            eprintln!("  Job: {job}");
            let role = link_role(&posting);
            let opts = TailorOpts { job, headline, max_pages, engine: Engine::Tectonic, build: resume_defaults(&paths), key: None, role, summary_text: None };
            let mut o = engine::tailor_best(&paths, &posting.text, &opts, &mut log)?;
            o.report.source = Some(engine::Source {
                url: url.clone(),
                strategy: posting.strategy.as_str().into(),
                title: posting.title.clone(),
                company: posting.company.clone(),
                quality: q.score,
                checks: q.checks,
            });
            std::fs::write(&o.report_txt, o.report.to_text())?;
            let jd_copy = paths.out.join(format!("{}.jd.txt", o.stem));
            std::fs::write(&jd_copy, format!("Source: {url}\n\n{}", posting.text))?;
            resume::jobs::clean::save_original(&jd_copy, &intake)?;
            print!("{}", o.report.to_text());
            println!("\nPDF:    {}  ({} pages)", o.pdf.display(), o.report.pages);
            println!("{}", page_limit_line(&o.report));
            println!("JD:     {}", jd_copy.display());
            println!("Report: {}", o.report_txt.display());
        }
        Cmd::Batch { file, out, dry_run, parallel, headline, max_pages } => {
            set_out(&mut paths, out.as_deref());
            let text = std::fs::read_to_string(&file).with_context(|| format!("reading {}", file.display()))?;
            let parsed = resume::batch::parse_links(&text);
            let plural = |n: usize, w: &str| format!("{n} {w}{}", if n == 1 { "" } else { "s" });
            println!(
                "{} · {} invalid · {}{}",
                plural(parsed.valid.len(), "link"),
                parsed.invalid.len(),
                plural(parsed.duplicates, "duplicate"),
                if parsed.truncated > 0 { format!(" · {} over the {}-link limit", parsed.truncated, resume::batch::MAX_BATCH_LINKS) } else { String::new() }
            );
            for t in &parsed.invalid {
                println!("  skipped: {t}");
            }
            anyhow::ensure!(!parsed.valid.is_empty(), "no valid links in {}", file.display());
            if dry_run {
                for (i, u) in parsed.valid.iter().enumerate() {
                    println!("  {:>3}. {u}", i + 1);
                }
                return Ok(());
            }
            let build = resume_defaults(&paths);
            let failed = run_batch(&paths, &parsed.valid, parallel as usize, headline, max_pages, build);
            if failed > 0 {
                std::process::exit(1);
            }
        }
        Cmd::CoverLetter(a) => run_generator(&paths, resume::generate::DocKind::CoverLetter, a)?,
        Cmd::Answers(a) => run_generator(&paths, resume::generate::DocKind::Answers, a)?,
        Cmd::InterviewPrep(a) => run_generator(&paths, resume::generate::DocKind::InterviewPrep, a)?,
        Cmd::Mcp { .. } => run_mcp(paths, &dirs.data)?,
        Cmd::Serve { port, open, workspace: _, session: _ } => {
            let data_dir = dirs.data.clone();
            resume::store::perms::create_private_dir_all(&data_dir)?;
            eprintln!("Data folder: {}", data_dir.display());
            let layout = resume::app::Layout::new(paths, data_dir);
            let opts = resume::app::StartOpts::from_env(port);
            let rt = tokio::runtime::Runtime::new()?;
            let served = rt.block_on(async move {
                let srv = resume::app::start(layout, opts).await?;
                // Announced after the bind, with the bound port (`--port 0` picks a free one).
                // A link that works once; the token itself is never printed.
                let mut more = LinkSignal::new();
                let url = srv.session_url();
                eprintln!("Bullmastiff HUD online at {url}  (Ctrl+C to stop)");
                if more.ready() {
                    eprintln!("That link works once. For a new one: kill -USR1 {}", std::process::id());
                }
                if open {
                    open_browser(&url);
                }
                // D5: Ctrl-C (or SIGTERM) stops the server gracefully.
                let stop = shutdown_signal();
                tokio::pin!(stop);
                loop {
                    tokio::select! {
                        _ = &mut stop => break,
                        _ = more.recv() => eprintln!("New link (works once): {}", srv.session_url()),
                    }
                }
                eprintln!("Stopping…");
                let r = srv.shutdown().await;
                if r.timed_out {
                    eprintln!("Stopped after {:.1}s (some tasks did not finish in time)", r.elapsed.as_secs_f32());
                } else {
                    eprintln!("Stopped cleanly in {:.1}s", r.elapsed.as_secs_f32());
                }
                anyhow::Ok(())
            });
            // A blocking task still running (a LaTeX build, an IMAP fetch) must not hold the exit.
            rt.shutdown_timeout(std::time::Duration::from_millis(500));
            // D3: another server holds this data folder: say who, and exit 3.
            if let Err(e) = &served {
                if let Some(running) = resume::store::lock::already_running(e) {
                    eprintln!("{running}");
                    std::process::exit(resume::store::lock::EXIT_ALREADY_RUNNING);
                }
            }
            served?;
        }
    }
    Ok(())
}

/// `import [--dry-run] <dir>`: read and write `dir` only.
fn import(dir: &Path, dry_run: bool, json: bool) -> Result<()> {
    if dry_run {
        let run = resume::store::import::dry_run(dir).with_context(|| format!("dry run of the import from {}; nothing was written", dir.display()))?;
        if json {
            println!("{}", serde_json::to_string_pretty(&run)?);
        } else {
            print_dry_run(dir, &run);
        }
        if !run.failures.is_empty() {
            std::process::exit(1);
        }
    } else {
        // D2: the database, its WAL/SHM files and the report are private from the start.
        resume::store::perms::set_private_umask();
        resume::store::perms::harden_and_report(dir, &dir.join("output"));
        let opened = resume::store::import::open_data_dir(dir)?;
        let db = dir.join(resume::store::import::DB_FILE);
        match &opened.imported {
            Some(r) if json => println!("{}", serde_json::to_string_pretty(r)?),
            Some(r) => println!("Imported into {}: {}", db.display(), r.summary()),
            None => println!("Nothing to import: {} is ready to use.", db.display()),
        }
    }
    Ok(())
}

/// `--out`, relative to the project root (a checkout) or the working directory; default: the data
/// folder's output folder.
fn set_out(paths: &mut Paths, out: Option<&Path>) {
    if let Some(o) = out {
        paths.out = paths.resolve(o);
    }
}

/// `--workspace`: a file the test named with `--profile`/`--lexicon` is copied in once, so the
/// original is never edited from a workspace. Without one the workspace starts blank (D5): no
/// other profile is ever copied in. Either way the workspace's own file is used.
fn copy_into_workspace(dirs: &resume::dirs::AppDirs, src: Option<&Path>, name: &str) -> Result<()> {
    let Some(src) = src else { return Ok(()) };
    let src = if src.is_relative() { dirs.base().join(src) } else { src.to_path_buf() };
    resume::store::perms::create_private_dir_all(&dirs.data)?;
    let dst = dirs.data.join(name);
    if !dst.exists() {
        // `copy` keeps the source's mode whatever the umask, so the copy is made private.
        std::fs::copy(&src, &dst).with_context(|| format!("copying {} into the workspace", src.display()))?;
        resume::store::perms::make_private(&dst)?;
    }
    Ok(())
}

/// `resume doctor`: the diagnostics report for the folders `serve` would use (same flags), without
/// creating or seeding anything.
fn doctor(paths: &Paths, workspace: Option<&Path>, json: bool, deep: bool) -> Result<()> {
    // Read-only by design; should anything still be created, it is private (as `serve` does it).
    resume::store::perms::set_private_umask();
    let (data_dir, out_dir, jobs_dir) = match workspace {
        Some(ws) => {
            let ws = paths.resolve(ws);
            (ws.clone(), ws.join("output"), ws.join("jobs"))
        }
        None => (paths.root.join("data"), paths.out.clone(), paths.jobs.clone()),
    };
    let fakes = resume::app::Fakes::from_env();
    let cfg = resume::core::system::SystemConfig { data_dir, out_dir, jobs_dir, fake_keychain: fakes.keychain, fake_assistant: fakes.assistant };
    let report = resume::core::system::report(&cfg, deep);
    if json {
        println!("{}", serde_json::to_string_pretty(&report)?);
    } else {
        print!("{}", resume::core::system::to_text(&report));
    }
    if report.failed() {
        std::process::exit(1);
    }
    Ok(())
}

/// `resume migrate-data`: progress on stderr, the plan or outcome on stdout.
fn migrate_data(opts: &resume::cli::migrate::MigrateOpts, json: bool) -> Result<()> {
    // The copies are private from the start (the database's WAL and SHM files included).
    resume::store::perms::set_private_umask();
    let outcome = resume::cli::migrate::run(opts, &mut |p| eprintln!("  {}", p.message))?;
    if json {
        println!("{}", serde_json::to_string_pretty(&outcome)?);
    } else {
        print!("{}", resume::cli::migrate::plan_text(&outcome));
    }
    Ok(())
}

/// `resume mcp`: the MCP server on stdin/stdout. Stdout carries protocol messages only; every
/// diagnostic goes to stderr.
fn run_mcp(paths: Paths, data_dir: &Path) -> Result<()> {
    // D2, as `serve` does it: private before the database and its WAL/SHM files are created,
    // and an older folder tightened.
    resume::store::perms::set_private_umask();
    resume::store::perms::create_private_dir_all(data_dir)?;
    resume::store::perms::harden_and_report(data_dir, &paths.out);
    paths.load()?; // fail fast on a broken profile/lexicon
    let opened = resume::store::import::open_data_dir(data_dir)?;
    if let Some(r) = &opened.imported {
        eprintln!("resume mcp: imported the JSON data in {} ({})", data_dir.display(), r.summary());
    }
    let store = opened.store;
    resume::store::perms::create_private_dir_all(&paths.out)?;
    // The same builder (best-of-N with eval loops) and fetcher as the HUD, with this store's overrides.
    let app = AppConfig::with_engine(paths.clone(), store.clone());
    let endpoints = match std::env::var("RESUME_JOBSEARCH_BASE") {
        Ok(b) if !b.is_empty() => resume::jobsearch::Endpoints::with_base(&b),
        _ => resume::jobsearch::Endpoints::real(),
    };
    let mut sources = resume::fetch::HttpSources::from_env();
    sources.use_browser = false;
    // The polish runs only when a call asks for it, through the AI provider chosen in the HUD
    // (desktop-ai-provider D1). This is another process, so the choice is read again before each
    // polish: a switch in Settings applies here with no restart.
    let fakes = resume::app::Fakes::from_env();
    let ai = std::sync::Arc::new(resume::ai_api::AiState::default());
    ai.configure(resume::app::ai_config_for(fakes.assistant, fakes.keychain), &store)?;
    let provider = ai.slot();
    let refresh_store = store.clone();
    let refresh: resume::agent::tools::Refresh = std::sync::Arc::new(move || {
        if let Err(e) = ai.resolve(&refresh_store) {
            eprintln!("resume mcp: couldn't read the AI provider choice: {e:#}");
        }
    });
    let mut tool_paths = paths.clone();
    tool_paths.overrides = Some(store.clone());
    let tools = resume::agent::Tools::new(resume::agent::ToolConfig {
        paths: tool_paths,
        store,
        sources: std::sync::Arc::new(sources),
        endpoints,
        builder: app.builder,
        fetcher: app.fetcher,
        provider,
        refresh: Some(refresh),
        polish_timeout: resume::ai::Purpose::Generate.timeout(),
    });
    eprintln!("resume mcp: serving 5 tools on stdio (data: {})", data_dir.display());
    let stdin = std::io::stdin();
    resume::agent::serve(tools, stdin.lock(), std::io::stdout())
}

/// The dry-run report as a table: per type, its source and the counts; then skips and failures.
fn print_dry_run(dir: &Path, run: &resume::store::import::DryRun) {
    println!("Dry run of the import from {}: nothing was written.", dir.display());
    println!("{}", run.note);
    if let Some(r) = &run.report {
        println!("\n  {:<20} {:<17} {:>6} {:>7} {:>5}", "TYPE", "SOURCE", "FOUND", "IMPORT", "SKIP");
        for (kind, t) in &r.types {
            println!("  {kind:<20} {:<17} {:>6} {:>7} {:>5}", t.source, t.found, t.imported, t.skipped.len());
        }
        for (kind, t) in &r.types {
            for sk in &t.skipped {
                println!("  skipped ({kind}): {}: {}", sk.item, sk.reason);
            }
        }
    }
    for f in &run.failures {
        println!("  FAILED {}: {}", f.source, f.error);
    }
}

/// `--open` (desktop-first-run D6): the session link in the system's default browser. Not the
/// `opener` crate: it runs `open` by bare name and honours `$BROWSER`, against
/// desktop-security-hardening D6. The vetted `/usr/bin/open` with only the URL does the same.
/// Only the one-use loopback link the server just printed is ever passed.
fn open_browser(url: &str) {
    use resume::core::tools::{command, Tool};
    if !url.starts_with("http://127.0.0.1:") {
        return;
    }
    let opened = command(Tool::Open).map(|mut open| open.arg(url).status());
    if !matches!(opened, Ok(Ok(s)) if s.success()) {
        eprintln!("Couldn't open the browser. Open the link above yourself.");
    }
}

/// SIGUSR1 asks `resume serve` for a new session link: each works once, and a browser that was
/// closed has lost its cookie. Only this user (or root) can send it.
struct LinkSignal {
    #[cfg(unix)]
    usr1: Option<tokio::signal::unix::Signal>,
}

impl LinkSignal {
    fn new() -> LinkSignal {
        LinkSignal {
            #[cfg(unix)]
            usr1: tokio::signal::unix::signal(tokio::signal::unix::SignalKind::user_defined1()).ok(),
        }
    }

    fn ready(&self) -> bool {
        #[cfg(unix)]
        return self.usr1.is_some();
        #[cfg(not(unix))]
        false
    }

    async fn recv(&mut self) {
        #[cfg(unix)]
        if let Some(s) = self.usr1.as_mut() {
            if s.recv().await.is_some() {
                return;
            }
        }
        std::future::pending().await
    }
}

/// Ctrl-C or SIGTERM.
async fn shutdown_signal() {
    #[cfg(unix)]
    {
        let mut term = match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(t) => t,
            Err(_) => return std::future::pending().await,
        };
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {}
            _ = term.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}

/// Settings → Resume defaults, as the HUD builds with them: read (never written) from the HUD's
/// database next to the profile (`data/resume.db` by default). `--max-pages` and `--headline` win.
fn resume_defaults(paths: &Paths) -> BuildOptions {
    let Some(db) = paths.profile.parent().map(|d| d.join(resume::store::import::DB_FILE)) else { return BuildOptions::default() };
    match resume::build_options::saved_at(&db) {
        Ok(o) => {
            if !o.is_empty() {
                eprintln!("  Using your Resume defaults ({}) from {}; --max-pages and --headline override them", o.label().trim_start_matches("Custom: "), db.display());
            }
            o
        }
        Err(e) => {
            eprintln!("  Note: couldn't read your Resume defaults from {} ({e:#}); building without them", db.display());
            BuildOptions::default()
        }
    }
}

/// "Page limit: 1" or "Page limit: none (fit content)": what the build fitted to.
fn page_limit_line(r: &engine::Report) -> String {
    match r.page_limit {
        Some(n) => format!("Page limit: {n}"),
        None if r.fit_content => "Page limit: none (fit content)".into(),
        None => "Page limit: the profile's".into(),
    }
}

fn read_jd(p: &Path) -> Result<String> {
    if p == Path::new("-") {
        let mut s = String::new();
        std::io::stdin().read_to_string(&mut s)?;
        Ok(s)
    } else {
        std::fs::read_to_string(p).with_context(|| format!("reading job description {}", p.display()))
    }
}

struct BatchRow {
    url: String,
    result: Result<(String, f64, f64, PathBuf), String>,
}

/// Build every link with `parallel` workers; prints a summary table and returns the failure count.
fn run_batch(paths: &Paths, urls: &[String], parallel: usize, headline: Option<String>, max_pages: Option<u32>, build: BuildOptions) -> usize {
    use std::collections::{HashMap, VecDeque};
    use std::sync::{Arc, Mutex};
    let queue: Arc<Mutex<VecDeque<(usize, String)>>> = Arc::new(Mutex::new(urls.iter().cloned().enumerate().collect()));
    // Names claimed in this batch: lowercase slug -> source URL.
    let names: Arc<Mutex<HashMap<String, String>>> = Arc::new(Mutex::new(HashMap::new()));
    let rows: Arc<Mutex<Vec<Option<BatchRow>>>> = Arc::new(Mutex::new((0..urls.len()).map(|_| None).collect()));
    let workers: Vec<_> = (0..parallel.min(urls.len()))
        .map(|_| {
            let (queue, names, rows, paths, headline, build) = (queue.clone(), names.clone(), rows.clone(), paths.clone(), headline.clone(), build.clone());
            std::thread::spawn(move || loop {
                let Some((i, url)) = queue.lock().unwrap().pop_front() else { break };
                let mut log = |line: String| eprintln!("  [{}] {line}", i + 1);
                let result = build_one(&paths, &url, &names, headline.clone(), max_pages, build.clone(), &mut log).map_err(|e| format!("{e:#}"));
                rows.lock().unwrap()[i] = Some(BatchRow { url, result });
            })
        })
        .collect();
    for w in workers {
        let _ = w.join();
    }
    let rows: Vec<BatchRow> = Arc::try_unwrap(rows).ok().unwrap().into_inner().unwrap().into_iter().flatten().collect();
    println!("\n  #  STATUS   MATCH   CONF  JOB / ERROR");
    let mut failed = 0;
    for (i, r) in rows.iter().enumerate() {
        match &r.result {
            Ok((job, m, c, _)) => println!("{:>3}  built   {m:5.1}%  {:3.0}%  {job}", i + 1, c * 100.0),
            Err(e) => {
                failed += 1;
                println!("{:>3}  FAILED      --    --  {}  ({})", i + 1, r.url, e.lines().next().unwrap_or(""));
            }
        }
    }
    println!("\n{} built, {failed} failed -> {}", rows.len() - failed, paths.out.display());
    failed
}

fn build_one(
    paths: &Paths,
    url: &str,
    names: &std::sync::Mutex<std::collections::HashMap<String, String>>,
    headline: Option<String>,
    max_pages: Option<u32>,
    build: BuildOptions,
    log: &mut dyn FnMut(String),
) -> Result<(String, f64, f64, PathBuf)> {
    let (_, lex) = paths.load()?;
    let quality = |p: &resume::fetch::JobPosting| resume::evals::extraction_quality(p, &lex);
    let mut posting = resume::fetch::fetch_job(url, &resume::fetch::HttpSources::from_env(), &quality, log)?;
    let q = quality(&posting);
    let intake = resume::jobs::clean::polish_posting(&mut posting);
    let job = {
        let mut taken = names.lock().unwrap();
        let owner = |n: &str| taken.get(&engine::slugify(n).to_ascii_lowercase()).map(|u| Some(u.clone()));
        let job = resume::batch::unique_name(&link_name(&posting), url, &owner);
        taken.insert(engine::slugify(&job).to_ascii_lowercase(), url.to_string());
        job
    };
    log(format!("Job: {job}"));
    let role = link_role(&posting);
    let opts = TailorOpts { job: job.clone(), headline, max_pages, engine: Engine::Tectonic, build, key: None, role, summary_text: None };
    let mut o = engine::tailor_best(paths, &posting.text, &opts, log)?;
    o.report.source = Some(engine::Source {
        url: url.to_string(),
        strategy: posting.strategy.as_str().into(),
        title: posting.title.clone(),
        company: posting.company.clone(),
        quality: q.score,
        checks: q.checks,
    });
    std::fs::write(&o.report_txt, o.report.to_text())?;
    let jd_copy = paths.out.join(format!("{}.jd.txt", o.stem));
    std::fs::write(&jd_copy, format!("Source: {url}\n\n{}", posting.text))?;
    resume::jobs::clean::save_original(&jd_copy, &intake)?;
    Ok((job, o.report.match_pct, o.report.confidence_score, o.pdf))
}

/// `resume clean-jd`: what cleaning would change in a saved JD, and with --write, the change.
fn clean_jd(file: &std::path::Path, write: bool) -> Result<()> {
    use resume::jobs::clean;
    let raw = std::fs::read_to_string(file).with_context(|| format!("reading {}", file.display()))?;
    // The file name is the job name it was saved under: a hint for the company.
    let stem = file.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let i = clean::intake_hinted(&raw, None, None, &[stem.as_str()]);
    let count = |why: &str| i.cleaned.removed.iter().filter(|r| r.why == why).count();
    println!("Clean JD: {}", file.display());
    println!(
        "{} lines removed (chrome {}, duplicate {}, meta {})",
        i.cleaned.removed.len(),
        count("chrome"),
        count("duplicate"),
        count("meta")
    );
    for r in &i.cleaned.removed {
        println!("  - {}  [{}]", r.line, r.why);
    }
    let before: std::collections::HashSet<&str> = raw.lines().map(str::trim).collect();
    let rewritten = i.cleaned.text.lines().filter(|l| !before.contains(l.trim())).count();
    println!("{rewritten} lines normalised (bullets, spaces, links); {} -> {} characters", raw.chars().count(), i.cleaned.text.chars().count());
    let kinds: Vec<String> = clean::sections(&i.cleaned.text)
        .iter()
        .map(|s| format!("{}{}", serde_json::to_value(s.kind).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default(), if s.kind.counts() { "" } else { " (ignored by the analysis)" }))
        .collect();
    println!("Sections: {}", if kinds.is_empty() { "none recognised".into() } else { kinds.join(", ") });
    let m = &i.meta;
    let show = |o: &Option<String>| o.clone().unwrap_or_else(|| "-".into());
    println!("Title: {} · Company: {}", show(&m.title), show(&m.company));
    println!(
        "Location: {} · Workplace: {} · Type: {} · Salary: {} · Experience: {}",
        show(&m.location),
        show(&m.workplace),
        show(&m.employment_type),
        show(&m.salary_text),
        show(&m.years)
    );
    if let Some(n) = clean::default_name(m) {
        println!("Suggested name: {n} (file {}.txt)", engine::slugify(&n));
    }
    if !i.changed() {
        println!("Nothing to change.");
    } else if write {
        std::fs::write(file, &i.cleaned.text)?;
        clean::save_original(file, &i)?;
        println!("Written; the original is at {}", clean::raw_path(file).map(|p| p.display().to_string()).unwrap_or_default());
    } else {
        println!("dry run: nothing written (pass --write to save the cleaned text; the original goes to .raw/)");
    }
    Ok(())
}

/// A new link mission's name (jd-title-headline D6): "role · company" when the listing gives both,
/// else the listing's own naming.
fn link_name(posting: &resume::fetch::JobPosting) -> String {
    resume::jobs::clean::role_company_name(posting.title.as_deref(), posting.company.as_deref()).unwrap_or_else(|| resume::fetch::job_name(posting))
}

/// The headline role of a link build (jd-title-headline D3): the listing title, cleaned.
fn link_role(posting: &resume::fetch::JobPosting) -> Option<String> {
    resume::jobs::clean::role_title(posting.title.as_deref()?, posting.company.as_deref())
}
