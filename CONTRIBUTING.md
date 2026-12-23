# Contributing to Bullmastiff

Thanks for helping. This file covers the developer setup, the tests, the command line and MCP server, how a resume is tailored, and how changes are proposed and signed off. The [README](README.md) is for people who use the app.

Before you open an issue or a pull request: **never paste emails, resumes, API keys or app passwords**, and never commit your own `data/` folder. Use the fictional Jordan Sample profile in `tests/fixtures/` for examples.

| Read | For |
|---|---|
| [docs/user-guide.md](docs/user-guide.md) | Every stage and workflow in the HUD, the CLI and MCP |
| [docs/architecture.md](docs/architecture.md) | Modules, store and migrations, matching, learning, scheduler, portals, providers, generators, MCP, frontend, security and privacy (with diagrams) |

## Quick start: run it on your computer

You need macOS 12 or later and [Homebrew](https://brew.sh). Details on each step are in the sections below.

```sh
brew install rustup tectonic poppler
export PATH="/opt/homebrew/opt/rustup/bin:$PATH"   # Intel Macs: /usr/local/opt/rustup/bin
rustup default stable

git clone <repository url> bullmastiff
cd bullmastiff
cargo build --release
./target/release/resume serve --open
```

The last command opens the app in your browser through a link that works once. Keep the terminal open while you use it, and press `Ctrl+C` to stop. If the window says its session ended, run the command again. `./target/release/resume doctor` checks that everything it needs is in place. Node is only needed to change the interface.

To build the Mac app itself, see [docs/desktop/BUILDING.md](docs/desktop/BUILDING.md).

### Let a coding agent set it up

Paste this into Claude Code in an empty folder:

> Clone <repository url>, read README.md and CONTRIBUTING.md, install the requirements with Homebrew after asking me, build it with `cargo build --release`, run `./target/release/resume doctor` and fix what it reports, then start it with `./target/release/resume serve --open`. Don't ask me to paste API keys or passwords into this chat: I'll add them in the app's Settings.

## Toolchains

macOS with Homebrew:

```sh
brew install tectonic poppler        # LaTeX engine and pdftotext (PDF verification)
brew install rustup                  # Rust toolchain (stable)
export PATH=/opt/homebrew/opt/rustup/bin:$PATH
```

Optional:
- **Pdfium** instead of poppler for PDF text: `scripts/fetch-pdfium.sh` (checksum-pinned), then point `RESUME_PDFIUM_LIB` at the path it prints with `--print-path`.
- **Node.js 22+**, only to change the frontend or run the E2E tests.
- **Brave, Chrome or Edge**, to open the HUD and fetch job pages that block plain requests.
- **Claude Code** (`claude`), to use your Claude subscription for chat, polish and rerank, and to drive the tool over MCP. Or set `ANTHROPIC_API_KEY`.

## Build

```sh
# 1. Frontend (only after changing frontend/src; the build output frontend/dist is committed)
cd frontend
npm ci                   # pinned versions from package-lock.json
npm run build            # icons, tsc, vite build -> frontend/dist
cd ..

# 2. The binary (embeds frontend/dist)
cargo build --release    # -> target/release/resume
scripts/sign-local.sh    # optional, macOS: keeps Keychain "Always Allow" across rebuilds
```

**Why `frontend/dist` is committed:** so `cargo install --git <repo url>` and a plain `cargo build` work without Node. Rebuild and commit it whenever `frontend/src` changes; `scripts/check-frontend-dist.sh` runs the frontend's typecheck, Vitest and build, and fails if the committed `frontend/dist` is stale or over its size budget.

`scripts/sign-local.sh` signs the binary with a self-signed "Resume HUD Local Signing" identity from your login keychain (create one with Keychain Access → Certificate Assistant, type Code Signing). It does nothing when that identity is missing. The desktop app (Tauri, `desktop/`) is built and released as described in `docs/desktop/RELEASING.md`.

## Run

```sh
./target/release/resume serve --open        # opens the HUD's one-time link in Brave
```

Every start makes a new session token and prints the one link that opens the HUD:

```text
Bullmastiff HUD online at http://127.0.0.1:7878/__session?t=<64 hex digits>  (Ctrl+C to stop)
```

Open that link (or use `--open`): it sets a private cookie for this run and takes you to the HUD. A plain `http://127.0.0.1:7878/` bookmark, or a window left open across a restart, shows "This window's session ended. Reopen Bullmastiff."; open the new link to continue. Without the cookie every API, PDF, download and event route answers 401. The token is never written to disk or logged anywhere else.

`resume serve` takes `--port <n>`, `--open` and `--workspace <dir>` (keep a separate `jobs/`, `output/`, database and copy of the profile in another folder).

From the terminal:

```sh
./target/release/resume tailor --jd jobs/example-frontend.txt --job "Example Corp Senior Frontend Engineer"
#   -> output/Jordan-Example-Corp-Senior-Frontend-Engineer-Resume.pdf (+ .tex and .ats.txt report)
./target/release/resume analyze --jd jobs/example-frontend.txt          # keyword coverage only
./target/release/resume from-url --url https://boards.greenhouse.io/acme/jobs/123
./target/release/resume batch --file links.txt --dry-run              # then without --dry-run
./target/release/resume brief --job "Platform Engineer" --text "platform roles, emphasize Rust and Go"
./target/release/resume cover-letter --jd jobs/example-frontend.txt --job "Example Corp Senior Frontend Engineer"
./target/release/resume answers --jd jobs/example-frontend.txt --job "Example Corp Senior Frontend Engineer" --questions questions.txt
./target/release/resume interview-prep --jd jobs/example-frontend.txt --job "Example Corp Senior Frontend Engineer"
./target/release/resume import data --dry-run                         # what importing old JSON data would do
```

`./target/release/resume --help` and `resume <command> --help` list every option.

`tailor`, `brief`, `from-url` and `batch` build with your **Settings → Resume defaults** (page limit, headline, summary, sections, contact links), as the HUD does. They read them, without writing anything, from `resume.db` next to the profile (`data/resume.db` by default); with no database or nothing saved they build with the automatic choices. `--max-pages` and `--headline` override the saved page limit and headline for that build. The build says on stderr when it uses them.

## Use it from Claude Code (MCP)

`resume mcp` is an MCP server on stdio. Register it once with the absolute path of your build:

```sh
cargo build --release
claude mcp add resume -- /absolute/path/to/resume/target/release/resume mcp
claude mcp list                     # "resume" should be listed as connected
```

Add `--workspace <dir>` after `mcp` (or `--profile` / `--lexicon`) to point it at other data. Then ask Claude, for example, "search jobs for senior frontend react and rank them" or "tailor my resume to this JD and draft a cover letter".

| Tool | What it does |
|---|---|
| `search_jobs` | Searches the portals switched on in the HUD and your watchlist, ranks against your profile and preferences, and saves the search like the HUD (returns a `search_id`). |
| `rank_jobs` | Ranks a saved search or listings you pass in, best first, with the 0-100 fit and why. |
| `tailor_resume` | Builds the tailored PDF from a JD or a link, exactly like the HUD (with your saved Resume defaults; its `max_pages` and `headline` arguments override them), and records the application. |
| `list_applications` | Lists your applications (optionally by `status`). |
| `draft_cover_letter` | Drafts a cover letter from your profile, stored as a **DRAFT** to approve in the HUD. |

Nothing over MCP can send email, approve a document, edit your profile or delete anything. It uses the same data as the HUD, so its builds and drafts show up there.

## Your data in a checkout

| Path | What |
|---|---|
| `data/profile.toml` | Your master profile: every bullet, summary, headline and skill. Edit it here or in Settings → Profile. |
| `data/lexicon.txt` | ATS keyword dictionary with aliases (`React\|ReactJS\|React.js`); it lists skills you don't have too, so gaps get reported. |
| `data/resume.db` | Everything else: applications, jobs and matches, feedback, saved searches, contacts and emails, letters, generated documents, the audit log (SQLite). |
| `data/profile.backups/`, `data/backups/` | Profile backups (last 20) and the backups taken before Delete everything. |
| `output/`, `output/documents/` | Built resumes (`.pdf`, `.tex`, `.ats.txt`) and generated document PDFs. |
| `jobs/` | Saved job descriptions. |

`data/` is your private data and is never committed. On the first run the app creates `data/profile.toml` from `resources/blank-profile.toml` (the first-run wizard fills it in) and `data/lexicon.txt` from `resources/lexicon.txt`; it never overwrites files you already have. On the first start with data from the older JSON version, the server imports it in one verified transaction, writes `data/import-report.json`, and leaves the JSON files as a backup.

### Environment

| Variable | Effect |
|---|---|
| `ANTHROPIC_API_KEY` | Claude API for chat, email polish, rerank and `--polish` (otherwise connect your Claude subscription in Settings). |
| `RESUME_CLAUDE_BIN` | Path to the `claude` CLI if it is not on `PATH`. |
| `RESUME_PDF_BACKEND` | The PDF text reader for this run: `auto` (default: pdftotext where installed, else Pdfium), `pdftotext` or `pdfium`. Overrides Settings. |
| `RESUME_PDFIUM_LIB` | Absolute path to `libpdfium` (`scripts/fetch-pdfium.sh` installs the pinned one under `desktop/binaries/pdfium/`). |
| `RESUME_SCHEDULER=off` | Saved searches run only with Run now; no nightly retrain; the job index refreshes only with Refresh now; application emails are checked only with Check now. |
| `RESUME_DEBUG=1` | Print every bullet's relevance score during a build. |
| `RESUME_NO_BROWSER_FETCH=1` | Never fall back to a browser when fetching a job page. |
| `RESUME_ALLOW_PRIVATE_FETCH=1` | Test-only: let the fetchers reach loopback and private hosts (the E2E fixture server). The desktop app ignores it. |
| `RESUME_SESSION_TOKEN` | Test-only: a launcher-chosen session token (exactly 64 hex digits) instead of a fresh random one; the E2E harness uses it. Anything else stops the server at start. The desktop app ignores it. |
| `RESUME_FAKE_MAIL=1`, `RESUME_FAKE_ASSISTANT=1`, `RESUME_JOBSEARCH_BASE`, `RESUME_COMPANY_SEED`, `RESUME_FAKE_KEYCHAIN=1` | Test-only fake modes: simulated email, a canned assistant, job sources, company boards and job aggregators pointed at a fixture server, a starter company list read from a file, and aggregator keys kept in memory instead of the Keychain. Use them for every manual test, so nothing real is sent. |

## How a resume is tailored

1. Finds lexicon keywords in the JD and weights them by frequency.
2. Picks the headline and summary that best match, then picks bullets per role by relevance, with a bonus for JD keywords nothing else covers yet.
3. Puts JD-matching skills first and mirrors the JD's spelling (`Go (Golang)`).
4. Compiles with tectonic and trims the least valuable content until it fits the page limit.
5. Builds several variants, verifies each one's keyword match from the **PDF text layer** (pdftotext, or Pdfium without it; `src/core/pdf_text.rs`), scores skill confidence (a bullet with a result is strong, the skills list alone is weak), runs re-eval rounds that swap in true bullets, and keeps the best.

The report shows the **keyword match vs the JD** and the **coverage of what you can claim**. A score below 95% means adding experience you really have to `profile.toml`, not inserting keywords. The PDF is ATS-friendly: one column, standard section names, a Unicode text layer, no hyphenation, and PDF metadata.

## Tests

```sh
export PATH=/opt/homebrew/opt/rustup/bin:$PATH
cargo test                                   # Rust unit and integration tests (temp dirs, never data/)
cargo clippy --all-targets                   # must stay clean
scripts/check-frontend-dist.sh               # frontend: tsc, Vitest, build, dist freshness
scripts/evals.sh                             # evals E1-E6 and E8, gated against evals/baseline.json; exits 1 if a suite fails
cargo build --release && cd e2e && npm ci && npx playwright test   # E2E in a browser, throwaway workspace
```

The E2E suite starts its own server and fixture job server (`HUD_PORT`, `HUD_FIXTURE_PORT`).

**Goldens.** `tests/cli.rs` compares the CLI's output with `tests/fixtures/*.golden`. After an intended output change, rewrite them with `UPDATE_GOLDENS=1 cargo test --test cli` and read every golden diff before committing it: it must contain only the fictional persona.

**Personal-data guard.** `cargo test` runs `scripts/check-personal-data.py` over the tracked files (everything except `data/`). To have it catch your own details, list their SHA-256 hashes in `data/personal-data-hashes.txt`; the format is at the top of the script. Never commit that file: a phone number can be recovered from its hash. A hit prints the file and line, not the text.

**Third-party notices.** After changing a dependency, run `scripts/notices.sh` (it needs `cargo install cargo-about --version 0.8.4 --locked`; after a frontend dependency change run `npm run licenses` in `frontend/` first) and commit `THIRD_PARTY_NOTICES.md`. CI runs `scripts/notices.sh --check` and fails when the file is stale.

**Versions.** `Cargo.toml` holds the version; `desktop/Cargo.toml`, `frontend/package.json` and `desktop/tauri.conf.json` must match it, and `CHANGELOG.md` gets an entry per release.

## How changes are made

1. For anything bigger than a small fix, open an issue first and describe the problem, so we can agree on the change before you write it.
2. Work test-first: add a failing test, then the change that makes it pass.
3. Open a pull request. Say what changed and how you checked it, and update the user guide when the app behaves differently.

## Commits and sign-off (DCO)

- Commit messages: a short imperative subject with a type prefix (`feat:`, `fix:`, `test:`, `docs:`, `chore:`), then a body that says why.
- Every commit is signed off under the [Developer Certificate of Origin](https://developercertificate.org/) 1.1: by adding the line below, you certify that you wrote the change or otherwise have the right to submit it under the project's license.

  ```
  Signed-off-by: Your Name <you@users.noreply.github.com>
  ```

  `git commit -s` adds it for you. A GitHub noreply address is fine.
- Pull requests need green CI: tests, clippy, the frontend check, the personal-data guard and the notices check.

By contributing, you agree that your contribution is licensed under the project's license (see [LICENSE](LICENSE)).
