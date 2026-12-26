# Architecture (v2)

Bullmastiff (formerly Resume Command) is one local Rust binary, `resume`, for a single user. It tailors a LaTeX resume to a job description (JD), finds and ranks jobs, learns from your feedback, runs saved searches, drafts cover letters and other documents, and tracks applications and outreach. It runs as a CLI, as a web HUD on `127.0.0.1`, and as an MCP server for Claude Code or Claude Desktop. Everything it knows lives on your computer.

The user guide is [`docs/user-guide.md`](user-guide.md).

The diagrams are Mermaid, which GitHub and most Markdown viewers render. `tests/docs.rs` checks that every endpoint, CLI command, flag, environment variable, migration and MCP tool named here exists in the code.

## Overview

```mermaid
flowchart LR
    subgraph Clients
        HUD["HUD in Brave<br/>Lit + Shoelace (frontend/dist, embedded)"]
        CLI["CLI<br/>tailor · analyze · brief · from-url · batch<br/>cover-letter · answers · interview-prep · import"]
        MC["Claude Code / Desktop<br/>(MCP client)"]
    end

    subgraph Binary["resume (one Rust binary)"]
        SRV["resume serve<br/>axum on 127.0.0.1:7878"]
        MCP["resume mcp<br/>JSON-RPC 2.0 on stdio"]
        LIB["Library: core · jobs · matching · learning<br/>scheduler · generate · ai · mail · store"]
    end

    subgraph Local["Your computer"]
        DB[("data/resume.db<br/>SQLite, WAL")]
        PROF["data/profile.toml<br/>data/lexicon.txt"]
        OUT["output/ PDFs · .tex · .ats.txt<br/>output/documents/"]
        JOBS["jobs/*.txt (saved JDs)"]
        KC["System keychain<br/>(Gmail app password, aggregator keys)"]
        TEX["tectonic · pdftotext · Brave"]
    end

    subgraph Internet["Internet: only when you act"]
        BOARDS["Job pages and public job feeds"]
        CLAUDE["Claude (API key or your subscription)<br/>only when switched on or asked"]
        GMAIL["Gmail SMTP / IMAP<br/>only after a confirm"]
    end

    HUD -->|"same-origin fetch"| SRV
    MC -->|"spawns"| MCP
    CLI --> LIB
    SRV --> LIB
    MCP --> LIB
    LIB --> DB & PROF & OUT & JOBS & TEX
    LIB --> KC
    LIB --> BOARDS
    LIB -.-> CLAUDE
    LIB -.-> GMAIL
```

The three entry points share the library and the data directory, so a resume built over MCP or the CLI shows up in the HUD.

## Modules

`src/lib.rs` re-exports each module under its old flat name too (`resume::engine`, `resume::tracker`, ...), so the CLI and tests kept working through the Phase 1 split (`tests/modules.rs` checks the boundaries).

| Module | Files | Responsibility |
|---|---|---|
| `core` | `engine`, `tailor`, `keywords`, `latex`, `evals`, `evalkit`, `profile`, `profile_edit`, `overrides` | The resume engine: lexicon keyword scan, bullet selection, LaTeX rendering, page trimming, best-of-N builds with eval loops and re-eval rounds, PDF verification, in-place profile edits with backups and undo, per-resume overrides, eval metrics. |
| `jobs` | `fetch`, `batch`, `jobsearch`, `portals`, `salary` | Job-page fetching (ATS APIs, JSON-LD, embedded JSON, readable text, Brave) behind an SSRF guard; links files; job search over the portal feeds and your company watchlist; the portal catalogue. |
| `matching` | `preferences`, `filter`, `semantic`, `features`, `score`, `explain`, `rerank` | The four-stage ranking pipeline and its "why this ranks" explanations. |
| `learning` | `feedback`, `logreg`, `auc`, `gate`, `model` | Feedback events, the logistic regression, the E4 gate and the model in use. |
| `scheduler` | `mod`, `saved`, `backoff`, `notify`, `clock`, `inbox` | Saved searches on a timer, source backoff, new-match notifications, the nightly retrain, the inbox poller. |
| `generate` | `select`, `cover_letter`, `answers`, `interview_prep`, `compose`, `document`, `render`, `lor` | Evidence selection, the document generators, the email composer, the central document guard, PDF rendering, recommendation letters. |
| `ai` | `mod`, `assist`, `claude_api`, `claude_code`, `fake` | The `Provider` trait, its purposes and implementations, and the fact guard on every answer. |
| `mail` | `transport`, `outreach`, `sentiment` | Gmail SMTP/IMAP, contacts, drafts, the send cap, follow-ups and reply sentiment. |
| `store` | `migrations`, `import`, `privacy`, `audit` and one repository per aggregate | The SQLite store, its migrations, the JSON importer, export and delete, and the audit log. |
| `api` | `server`, `ui` and one `*_api` file per area | The axum server, its guard and the HUD's JSON API. |
| `agent` | `mcp`, `tools` | The MCP server and its five tools. |
| `apply` | `detect`, `adapters/{greenhouse,lever,ashby,workable,generic}`, `agent`, `fields`, `defaults`, `state`, `session`, `driver`, `cdp`, `browser`, `fake`, `navigate`, `js/{scan,fill,probe,step,observe,act,options}.js` | Auto-apply (add-auto-apply, apply-agent): ATS detection by URL with a generic adapter for any other https form, the field classifier and value resolution with the honesty rules and the protected categories, the form agent (Claude's per-field decisions, each through `agent::Judge`), the navigator (from a listing to its form: which elements may be pressed, and Claude's pick among them), application defaults and the "Let Claude fill every field" switch, the state machine as data, the one-session runner with multi-step forms, the in-house CDP client and the Brave launcher, and a scripted fake browser and Claude for tests. |

```mermaid
flowchart TD
    api["api (axum)"] --> core & jobs & matching & learning & scheduler & generate & mail & store
    agent["agent (MCP)"] --> core & jobs & matching & generate & store
    scheduler --> jobs & learning & store & mail
    jobs --> matching
    matching --> learning
    matching -->|"stage 4 only"| ai
    generate --> ai
    mail --> ai
    core -->|"resume chat"| ai
    learning --> store
    core --> store
```

## The HUD server

`resume serve [--port 7878] [--open] [--workspace <dir>]` starts axum on `127.0.0.1` only. Every request passes the same layers before it reaches a handler.

```mermaid
flowchart LR
    REQ[Request] --> G["Guard<br/>Host must be 127.0.0.1/localhost<br/>no cross-site writes (Origin, Sec-Fetch-Site)<br/>256 KB body limit"]
    G --> CSP["Strict CSP and security headers"]
    CSP --> GATE{"Account saved?"}
    GATE -- "no (API writes)" --> R428["428: finish the welcome screen"]
    GATE -- yes --> H["Handler (*_api.rs)"]
    H --> ST[("store")]
    H --> Q["Build queue<br/>2 parallel · 20 in flight<br/>per-job lock + name reservation"]
```

| Area | Endpoints |
|---|---|
| Health and HUD | `GET /api/health`; `/` and the embedded assets (`src/api/ui.rs`); `/next/...` redirects to `/` |
| Account | `GET/PUT /api/account`, `POST /api/account/tour` |
| Builds | `POST /api/analyze`, `POST/GET /api/runs`, `GET /api/runs/{id}`, `POST /api/batch`, `POST /api/batch/parse` |
| Applications | `GET /api/applications`, `GET/PATCH/DELETE /api/applications/{id}`, `POST /api/applications/{id}/rebuild`, `GET /api/stats`, `GET /pdf/{id}` (preview), `GET /download/{id}` (counted) |
| Profile and edits | `GET /api/profile/doc`, `POST /api/profile/ops`, `POST /api/profile/undo`, `POST /api/edits`, `GET /api/profile/bullets` |
| Profile sources and import | `GET/PUT /api/profile/sources` (links and basics, `profile_rev`), `POST /api/profile/imports` (multipart, one `file`, 10 MiB + 64 KiB on this route only), `GET/DELETE /api/profile/imports/{id}`, `POST /api/profile/imports/{id}/apply` (`src/api/sources_api.rs`; add-onboarding-sources D24) |
| Resume chat | `GET /api/chat/status`, `POST /api/chat/connect`, `POST /api/chat/disconnect`, `POST /api/chat`, `GET /api/chat/threads`, `GET/PUT/DELETE /api/chat/thread/{id}` |
| Jobs | `POST /api/jobs/search`, `POST /api/jobs/search/more`, `POST /api/jobs/refilter`, `POST /api/jobs/rerank`, `POST /api/jobs/rerank/offer`, `GET /api/jobs/filter-options`, `GET/POST /api/jobs/shortlist`, `DELETE /api/jobs/shortlist/{id}`, `GET/PUT /api/jobs/watchlist`, `GET /api/portals`, `PUT /api/portals/{id}`, `GET/PUT /api/preferences` |
| Learning | `GET/POST /api/feedback`, `DELETE /api/feedback/{id}`, `GET /api/learning/status`, `POST /api/learning/retrain`, `PUT /api/learning/settings` |
| Scheduler | `GET/POST /api/saved-searches`, `PUT/DELETE /api/saved-searches/{id}`, `POST /api/saved-searches/{id}/run`, `POST /api/saved-searches/{id}/cancel`, `GET /api/search-runs/{id}`, `GET /api/notifications`, `POST /api/notifications/{id}/read`, `POST /api/notifications/read-all` |
| Generators | `POST /api/generate/{kind}` (`cover-letter`, `answers`, `interview-prep`), `GET/DELETE /api/generate/jobs/{id}`, `GET /api/documents`, `GET/PUT /api/documents/{id}`, `POST /api/documents/{id}/approve`, `POST /api/documents/{id}/regenerate`, `GET /pdf/doc/{id}` |
| Library | `GET /api/library` (`kind`, `status`, `mission_id`, `job`, `q`, `sort`, `limit`, `offset`; unknown parameters 400) and `GET /api/library/{kind}/{id}` (the full plain text, `Cache-Control: no-store`). Read-only: one list of every generated text (cover letters, answers, interview prep, recommendation letters, outreach emails) for Resumes → Documents, built by `store::library` (`src/store/library.rs`, `src/api/library_api.rs`; add-documents-library D2-D11). "Documents" is the view's name, "library" the API's: `/api/documents` stays the generator's. `Library::approved_for_mission` is the Rust query `add-auto-apply` reuses. |
| Outreach and inbox | `GET /api/outreach`, `PUT/DELETE /api/mail/account`, `POST /api/mail/test`, `PATCH /api/mail/settings`, `POST /api/contacts`, `DELETE /api/contacts/{id}`, `POST /api/emails/draft`, `PATCH/DELETE /api/emails/{id}`, `POST /api/emails/{id}/polish`, `POST /api/emails/{id}/send`, `POST /api/inbox/check`, `POST /api/replies/{id}/seen`, `GET /api/sentiment` |
| Letters | `GET /api/letters`, `POST /api/recommenders`, `PUT/DELETE /api/recommenders/{id}`, `POST /api/letters/generate`, `PATCH/DELETE /api/letters/{id}`, `POST /api/letters/{id}/render`, `POST /api/letters/{id}/approve`, `POST /api/letters/{id}/send`, `GET /letters/{id}/pdf` |
| Privacy | `POST /api/export`, `POST`/`DELETE /api/import/check`, `POST /api/import/replace`, `POST /api/delete-all`, `GET /api/audit-log` |
| Tutorials | `GET /api/tutorials/progress`, `PUT /api/tutorials/progress` (the `tutorials` settings key; validated, 16 KiB) |
| Assistant | `GET /api/assistant/status`, `POST /api/assistant` (one turn: the message and the HUD's context), `GET /api/assistant/threads`, `GET/DELETE /api/assistant/threads/{id}`, `POST /api/assistant/accept`, `POST /api/assistant/reject`, `POST /api/assistant/undo`, `POST /api/assistant/undo-all`, `PUT /api/assistant/settings`, `POST /api/assistant/auto-confirm` (Auto-accept's deferred cards, with what is unsaved now; harden-assistant), `POST /api/assistant/gate` and `POST /api/assistant/gate-done` (a user-gated card's freshness check before the user's click runs the UI's own route, and the check that it happened; assistant-full-coverage) (`src/api/assistant_api.rs` and its `assistant_*` area modules; add-assistant). The old improve routes are gone (remove-ask-claude-entry-points): the assistant is the one way to ask Claude to change a letter or the profile. |
| This Mac (desktop app only, else 404) | `POST /api/desktop/pick-folder`, `/pick-file`, `/reveal-download` (the app's own last download, never a path from the page), `GET/PUT /api/desktop/autostart`, `GET/PUT /api/desktop/update` (state, version, automatic on or off), `POST /api/desktop/update/check`, `POST /api/desktop/update/install` (409 when none is ready or an application is being filled). The shell tells the page about downloads and updates with the window events `bullmastiff:download` and `bullmastiff:update` (`src/api/desktop_api.rs`, `desktop/src/{downloads,updates}.rs`) |
| Auto-apply | `GET /api/apply/missions`, `GET /api/apply/{app_id}/details`, `POST /api/apply/{app_id}/start` (`{}`, or `{"confirm": true}` after the "may have already applied" warning), `GET /api/apply/current`, `GET /api/apply/sessions/{sid}`, `GET /api/apply/sessions/{sid}/events` (SSE), `POST /api/apply/sessions/{sid}/fill-overrides`, `POST /api/apply/sessions/{sid}/rescan`, `POST /api/apply/sessions/{sid}/submit`, `POST /api/apply/sessions/{sid}/cancel`, `POST /api/apply/sessions/{sid}/focus`, `POST /api/apply/sessions/{sid}/mark-applied`, `GET /api/apply/attempts`, `GET /api/apply/attempts/{attempt_id}/screenshot`, `GET/PUT /api/apply/defaults`, `GET/PUT /api/apply/fill-all` (on only with `"confirm": true`; apply-agent A7) (`src/api/apply_api.rs`; add-auto-apply D26, D27, D32) |

**The tutorial sandbox refusal** (`tutorials_api::refuse_in_tutorial`, add-feature-tutorials). A request that carries `X-Resume-Tutorial` (any value) comes from a running tutorial's sandbox. After the guard and before the first-run gate and every handler, such a request gets 409 `{"error": "tutorial_sandbox"}` on every route that is not a read, and on counted downloads (`/download/{id}`). The only write it may make is `PUT /api/tutorials/progress` (the reviewed allowlist). `tests/tutorial_sandbox.rs` reads every `.route(...)` in `src/api` and requires each write route to be refused under the header or allowlisted, and shows that a marked send reaches no mailer, writes no audit entry, and that a marked build, delete-all or preferences save changes nothing.

## One build, end to end

```mermaid
flowchart TD
    A[Link or JD] --> B{Link?}
    B -- yes --> C[detect_board]
    C --> D["1 · ATS API (Greenhouse / Lever / Ashby)"]
    D --> E{"extraction quality ≥ 0.6?"}
    E -- no --> F["2 · Page: JSON-LD JobPosting, then embedded JSON<br/>(client-rendered sites), then readable text"]
    F --> G{"quality ≥ 0.6?"}
    G -- no --> H["3 · Brave fallback (bot-protected pages)"]
    H --> I{"quality ≥ 0.6?"}
    I -- no --> X[Fail: 'Paste the JD text instead']
    E -- yes --> K
    G -- yes --> K
    I -- yes --> K
    B -- no --> K["Scan JD keywords (lexicon + aliases)"]
    K --> R1["Round 1: baseline + headline × summary variants"]
    R1 --> C1["Each variant: select bullets → render LaTeX → tectonic → trim until it fits the page limit"]
    C1 --> V1["Verify the keyword match from the PDF text layer (pdftotext)"]
    V1 --> S1["score = verified match + 3 × skill confidence − penalties"]
    S1 --> RE{"Weak/medium skills with an unused true bullet?"}
    RE -- yes --> P["Re-eval round: promote that bullet (never drops a JD keyword)"]
    P --> C1
    RE -- "no, or gain < 0.5" --> W[Pick the best-scoring variant]
    W --> OUT["output/Jordan-JOB-Resume.pdf + .tex + .ats.txt"]
    OUT --> TRK["applications row: status, downloads, report, source"]
```

```mermaid
sequenceDiagram
    actor You
    participant HUD
    participant API as resume serve
    participant Q as Queue (2 slots)
    participant F as jobs::fetch
    participant E as engine (tailor_best)
    participant T as store

    You->>HUD: paste link / attach .txt → Process
    HUD->>API: POST /api/runs {url} or /api/batch {urls}
    API->>API: validate (http(s), size) · reserve job name
    API-->>HUD: 202 {run_id} (status: queued #n)
    API->>Q: wait for a build slot
    Q->>F: fetch + extraction eval (strategy fallback)
    F-->>Q: JobPosting + quality
    Q->>E: best-of-N build + re-eval rounds
    E-->>Q: PDF + report (match, confidence, rounds)
    Q->>T: record_build (one transaction)
    loop every 600 ms while builds are active
        HUD->>API: GET /api/runs
        API-->>HUD: statuses, positions, logs
    end
    HUD->>API: GET /pdf/{id} (preview) · /download/{id} (counted)
```

The resume is chosen only from `data/profile.toml`. The JD decides which true bullets, skills and headline are shown and in which order; a JD skill the profile lacks is reported as a gap and never written. With AI on, the HUD's build asks the background model to rewrite the summary for the job (`ai::summary_fit`), sending the bullets and listed skills that fit the whole JD. `core::summary_fit::polish_problem` lets a sentence through only when all its words come from one place: the summary, one bullet, or the listed skills. A refused answer is asked for once more with the reason; then the summary with only its opening matched to the title is printed.

Every variant's PDF is also read back by `core::pdf_check`: `Ctx::printed` lists what `Ctx::latex` prints (keep the two in step), and each piece must be in the text layer after folding typography and line breaks. Lines are checked in order; dates, companies and locations are set in columns, which pdftotext may move, so they only have to be there once each. `publish` refuses a build that lost the name, phone or email, before it replaces the last PDF; the rest goes to `Report::pdf_check` (`passed`, `problems` or `not_verified`), which never holds a contact value.

## Auto-apply, end to end

Resumes → a mission's Apply menu → "Auto-apply on <ATS>" (add-auto-apply, design D5, D6, D19-D21, D32). One session at a time, on its own runner thread; the HUD follows it through the event stream (no values in events) and reads the snapshot.

```mermaid
sequenceDiagram
    participant U as You (HUD card)
    participant S as resume serve
    participant R as Runner thread
    participant B as Brave (own profile, CDP)
    U->>S: POST /api/apply/{app}/start ({} or confirm after "may have already applied")
    S->>R: detecting: launch Brave (visible), connect CDP
    R->>B: open the listing; check the ATS markers
    alt CAPTCHA, login, MFA, bot check, unknown element, other host
        R-->>U: handoff (Brave in front); Continue re-checks, or the runner carries on once a CAPTCHA or bot check is gone
    end
    R->>B: scan.js, then fill.js per field (only on the ATS host)
    R-->>U: review or needs_input (every field with its source)
    U->>S: fill-overrides (your answers, Use this answer, Decline)
    U->>S: POST submit {review_rev, confirm: true} (the one named click)
    S->>R: re-scan (form_changed?), blocking check, pending audit entry
    R->>B: click submit
    R->>B: probe once a second, up to 60 s
    alt confirmation
        R-->>U: submitted: screenshot, mission Applied, audit ok
    else site errors
        R-->>U: needs_input with the site's messages (10 s before the next Submit)
    else nothing seen
        R-->>U: failed no_confirmation (never marked Applied)
    end
```


**The form agent** (apply-agent, `src/apply/agent.rs`). After the deterministic pass, the fields it left unknown or unanswered (never a protected one: qualification, consent, background checks, legal attestations, self-identification, pay) go to the connected Claude provider once per page, with a masked profile summary (`[email-1]`, `[phone-1]`), the application defaults (never the EEO choices) and the field descriptors fenced as untrusted page data. Claude returns one decision per field in a strict schema (`map`, `file`, `draft`, `choose`, `qualify`, `needs_you`; no submit or navigate), and every decision goes through `agent::Judge::decide`: a mapped value comes from its true source, a file is this mission's PDF or an approved cover letter, a draft is restored, fact-guarded and needs review, and anything invalid needs you. Any other https listing uses the generic adapter (page markers, the largest form, a sign-up wall is a login hand-off); a multi-step form is filled page by page, Next clicked by `js/step.js` (never the final submit) for at most 8 pages. The opt-in "Let Claude fill every field" (`apply_fill_all`, Settings → Preferences, one confirm, audited, never settable by the assistant) also ticks consent boxes, picks the decline option for self-identification without a saved choice, and lets Claude answer qualification questions only with a quote the profile contains; background checks and legal attestations still need you, and every such row is marked on the card.
## Store and migrations

All application data is in one SQLite database, `data/resume.db` (or `<workspace>/resume.db`): WAL, foreign keys on, `busy_timeout`, one typed repository per aggregate (`src/store/*.rs`), and nested transactions for multi-statement writes. `profile.toml`, the lexicon and the built PDFs stay plain files.

```mermaid
erDiagram
    applications ||--o{ application_events : history
    applications ||--o{ contacts : "people to email"
    contacts ||--o{ emails : drafts_and_sends
    emails ||--o{ replies : answers
    applications ||--o{ letters : "for"
    recommenders ||--o{ letters : writes
    applications ||--o{ generated_documents : "cover letters, answers, prep"
    search_runs ||--o{ job_matches : ranks
    jobs ||--o{ job_matches : "8 feature values"
    jobs ||--o{ feedback_events : "save, dismiss, build, ..."
    saved_searches ||--o{ search_runs : runs
    search_runs ||--o{ notifications : "new matches"
```

Migrations are numbered SQL files embedded at compile time (`src/store/migrations.rs`). Each runs in its own `BEGIN IMMEDIATE` transaction with its row in `schema_migrations`; the list must be 1, 2, 3 ... with no gap, and a database written by a newer build is refused.

| Migration | Adds | Phase |
|---|---|---|
| `V1__init.sql` | `applications`, `application_events`, `account`, `settings`, `contacts`, `emails`, `replies`, `external_sends`, `recommenders`, `letters`, `chat_threads`, `overrides`, `profile_backups`, `job_shortlist`, `search_runs`, `jobs`, `job_matches`, `feedback_events` | P1 |
| `V2__rerank.sql` | `rerank_cache`, `rerank_usage` | P2 |
| `V3__learning.sql` | `learned_models` (every gate decision with both AUCs) | P3 |
| `V4__scheduler.sql` | `saved_searches`, `source_backoff`, `notifications`; run status, new count and details on `search_runs` | P3 |
| `V5__generated_documents.sql` | `generated_documents` (versioned, DRAFT until approved) | P5 (built as V50) |
| `V6__generated_documents_edited.sql` | `edited_ms` on `generated_documents` | P5 (built as V51) |
| `V7__audit_log.sql` | `audit_log` | P6 (built as V60) |
| `V8__auto_apply.sql` | `apply_attempts` (state, timings, ATS, host and a field summary, never values); rebuilds `audit_log` so its kind check allows `apply`, keeping ids | add-auto-apply |
| `V9__audit_web.sql` | rebuilds `audit_log` so its kind check allows `web` (the assistant's searches and page reads: host only), keeping ids | add-assistant |
| `V10__contacts_company.sql` | adds `contacts.company` (empty by default), set by the assistant's `contact.update`; the address column never changes | add-assistant |
| `V11__audit_auto.sql` | adds `audit_log.auto` (0 or 1, default 0): the entry of a change the assistant's Auto-accept applied | add-assistant-auto-accept |
| `V12__assistant_threads.sql` | `assistant_threads` and `assistant_messages` (one row per message, its JSON kept whole); moves the old `assistant_threads` setting into them and deletes it | harden-assistant |
| `V13__job_index.sql` | `companies` (company boards: the starter list and the user's, `watched` = the watchlist), `index_sources` (each board's fetch state, validators and backoff), `index_runs`; adds the index columns to `jobs` (`status`, `source_key`, `external_id`, `missing_runs`, `closed_ms`, `content_hash`, `title_norm`, `posted_ms`, `salary_json`, `facets_json`, `eligibility_json`); old jobs become open with a source key. Additive only | job-index (phase A) |
| `V14__apply_generic.sql` | rebuilds `apply_attempts` so its `ats` check allows `generic` (the generic adapter), keeping every row and its index | apply-agent |
| `V15__job_index_search.sql` | `jobs_fts` (FTS5, contentless: the app writes each listing's searchable words, so an index search's FTS prefilter is a superset of the query matcher), `jobs_fts_map` (FTS rowid per job, `dirty` set by triggers on insert and on a changed title, company, tags or description; a delete leaves the FTS table at once), `jobs.detail_key` (the list version a list-only board's fetched details belong to). Additive only | job-index (phase B) |
| `V16__app_mail.sql` | `app_mail` (one row per application email seen in Gmail: sender domain, subject, date, label, cue phrases, a snippet of at most 300 characters, the matched mission or the tied candidates, the state and the statuses it moved between; never a body or an address; unmatched unlabelled mail keeps only its Message-ID), the `status` audit kind (the `audit_log` table rebuilt with every row, as V9 did) | track-applications-from-gmail |
| `V17__app_mail_ai.sql` | the AI match on `app_mail`: `ai_state` (NULL until tried, then `none`, `suggested`, `attached` or `failed`; the backfill's once-only marker), `ai_app_id` (the mission Claude named, unlinked when it is deleted), `ai_confidence` (0-1) and `ai_reason` (masked, at most 200 characters) | gmail-ai-match |
| `V18__mission_company.sql` | the company behind each mission on `applications`: `company` (at most 80 characters, NULL when unknown), `company_by` (NULL until derived, the once-only marker; then `source`, `text`, `guess`, `claude`, `user` or `none`; a `user` value is never overwritten) and `company_ai` (1 once the Claude fallback was asked) | gmail-match-company |
| `V19__app_mail_ask.sql` | gmail-ack-flow on `app_mail`: `assigned` (the user's Add to mission placed it; Undo puts it back to Needs you), `ai_pending` and `ai_tries` (a skipped email waiting for Claude's read on a later check, and how many checks deferred it), `ai_company` and `ai_title` (the company and role the email names, for New mission); the `mail_alias` table (sender domain, a squashed company, the mission and the label the user chose; never an address) | gmail-ack-flow |
| `V20__ai_usage.sql` | `ai_usage` (one row per AI call: time, purpose, provider `api` or `claude-code`, the model that answered, input, output, cache-read and cache-write tokens, web searches and the Claude Code CLI's own cost; never prompt or response text), indexed by time | desktop-ai-provider |
| `V21__notifications_ai_limit.sql` | the `ai_limit` notification kind (the bell's "Monthly AI limit reached" notice; the `notifications` table rebuilt with every row kept) | desktop-ai-provider |
| `V22__mail_agent.sql` | the email agent on `app_mail`: the `waiting` state, `sentiment`, `agent_tries` and `wait_cause` (the table rebuilt with every row kept; old suggested rejections and offers become Needs you with the mission suggested); the `mail_decisions` decision log (one append-only entry per decision about an email: moved, no change, needs you, skipped, waiting or undone, by agent, guard, you or system, with the label, sentiment, confidence, mission, statuses, sender domain, masked subject and reason and phrase evidence; never an address or a body; pruned after 180 days) | gmail-agent-pipeline |
| `V23__mission_role.sql` | the mission's role on `applications`: `role` (1 to 80 characters, the next build's headline), `role_by` (`source`, `text`, `claude`, `user` or `none`; unset until derived, the once-only marker of the startup backfill) and `role_ai` (Claude was asked once) | jd-title-headline |
| `V24__app_mail_dates.sql` | `app_mail.dates_json`: the interview dates and deadlines an email names, read by rules (`mail::dates`) during the check, each with its masked sentence (at most 160 characters); NULL when never read | pipeline-card-details |

The parallel branches took their own number ranges (P4 V40+, P5 V50+, P6 V60+) so they could not collide; the final merge renumbered them to V5, V6 and V7 and restored the strict 1..n check (see [How v2 was built](#how-v2-was-built-branches-and-merges)).

**Importing the v1 JSON files.** On the first start with older JSON data (`tracker.json`, `outreach.json`, `lor.json`, `account.json`, `settings.json`, `mail.json`, `job_search.json`, `watchlist.txt`, `chats/`, `overrides/`), `store::import::open_data_dir` imports everything into `resume.db.importing` in one verified transaction (row counts and the records themselves), writes `data/import-report.json`, and only then renames the file to `resume.db`. The JSON files are left untouched as a backup and are never read again. If the import cannot be verified, the server refuses to start and names the file or type. `resume import --dry-run <dir>` reports what would be imported, skipped or fail, writing nothing.

## Matching pipeline

`jobs::jobsearch::rank` runs stages 1 to 3 on every search (HUD, saved search or MCP). Stage 4 runs only when the Claude ranking is on and only on a search you start in the HUD, before any result shows (improve-job-search D14-D20).

```mermaid
flowchart LR
    SRC["Listings from the switched-on feeds<br/>+ your company watchlist<br/>(pages: up to 3 at first, Load more after)"] --> Q["Query: phrases, -exclusions, OR,<br/>title synonyms (local)"]
    Q --> DD["De-duplicate by URL, then group<br/>company/normalised title/location<br/>('Also on')"]
    DD --> EL["Eligibility and facets (local):<br/>regions, time zones, work mode,<br/>employment type, visa, posted"]
    EL --> S1["Stage 1 · Hard filters<br/>remote, locations, seniority, exclusions,<br/>salary, eligibility ('Only US'), posted,<br/>work mode, type, visa, keywords, sources<br/>(saved or quick, refilter without fetching)"]
    S1 -->|"hidden, each with its reason"| HID["'N hidden by your preferences'"]
    S1 --> S2["Stage 2 · Semantic<br/>TF-IDF cosine to the profile (offline)"]
    S2 --> S3["Stage 3 · 8 features → 0-100<br/>hand weights, or the learned model<br/>when it passed E4"]
    S3 --> EX["Explain: features, matched skills,<br/>gaps 'not added to your resume', penalties"]
    EX --> S4{"Stage 4 rerank on?"}
    S4 -- no --> OUT["Ranked feed"]
    S4 -- yes --> RR["Before results: Claude grades the top 20<br/>(per-listing judgments, cached; only new ones sent),<br/>bounded order (≤ 5 places), guarded reasons,<br/>20 s limit then the match-score order, capped per day"]
    RR --> OUT
```

- **Preferences** (`matching::preferences`, stored in `settings`): hard filters and the eight soft weights, edited in Settings → Preferences or the Jobs drawer (`GET/PUT /api/preferences`).
- **The eight features** (`matching::features`), each in [0, 1]: skill coverage, must-have coverage, seniority fit, title similarity, location/remote fit, recency, company preference (watchlist) and source quality.
- **Score** (`matching::score`): one `Scorer` produces the 0-100 score, either the weighted mean of the features (hand weights) or the learned model's probability × 100. Ties go to the more similar text (stage 2), then the newer listing.
- **Explain** (`matching::explain`): "Why this ranks" lists each feature's value (or weight × value for a learned score), the matched skills, the gaps and the penalties; it names only facts from the profile and the listing.
- **Eligibility and filters** (`matching::eligibility`, `matching::facets`, `matching::filter`): a local gazetteer and phrase patterns find place and time-zone restrictions ("Remote (US only)", "must be authorised to work in the UK"); with your regions known (`work_regions`, or inferred from your locations) a high-confidence restriction that excludes them hides the listing as "Only US", an unclear one keeps it with "Check eligibility". The quick filters of a search (`filters` in the request) override the saved preferences for that search only; `POST /api/jobs/refilter` re-runs stages 1-3 on the search's pool without asking any portal or Claude. `GET /api/jobs/filter-options` lists the regions, sources and option values.
- **Pages** (`POST /api/jobs/search/more`, D25): a first search fetches up to 3 pages per source until 60 listings pass; "Load more results" fetches the next page of every source not exhausted and returns only new listings (409 when the search is no longer the latest, 400 naming `filters.<name>` when its quick filters no longer merge with the saved preferences).
- **Claude ranking** (`matching::rerank`, `POST /api/jobs/rerank`): on by default for a new user with Claude connected (`RESUME_RERANK_DEFAULT=off` turns that default off; an existing user with it off sees a one-time offer, `POST /api/jobs/rerank/offer`). The search response states the plan (`rank_step`); the HUD shows the ranking step before the rows and calls `mode: "before_show"`, which waits at most 20 s (`RESUME_RERANK_TIMEOUT_MS` overrides it, for tests) and otherwise returns the match-score order with a notice. It sends the top N listings' title, company, location and a 1,200-character excerpt plus a profile summary with your name, employers, contacts, links and phone-like numbers removed. Claude grades each listing; judgments are cached per listing and profile version (5,000 rows), so only unjudged listings are sent. Any guard failure or unknown id keeps the stage-3 order; no listing moves more than five places. Calls are capped per UTC day (default 20).
- **E3** (`tests/evals_matching.rs`) measures NDCG@10, P@5 and hard-filter violations on a labelled listing set, plus the `*_hard` metrics on a harder set with eligibility traps and duplicates; **E9** (`tests/evals_eligibility.rs`) checks the eligibility extractor (no false hides); **E10** (`tests/evals_mail.rs`) runs 42 fictional inbox emails with scripted agent answers through the real check (`POST /api/tracking/check`, three times) and gates on decision, label and mission accuracy, 0 false moves and a complete decision log; E8 (`tests/evals_perf.rs`) keeps ranking 300 listings under 300 ms and times eligibility, query parsing, refilter and Load more.

## Learning

```mermaid
flowchart LR
    FB["Save · Dismiss · Build · Apply · Interview · Offer<br/>(Reject stored, never trained on)"] --> EV[("feedback_events<br/>8-feature snapshot per event")]
    EV --> RT["Retrain (Retrain now, or nightly; one at a time)"]
    RT --> SP["Chronological split<br/>oldest 70% train · newest 30% held out"]
    SP --> LR["Logistic regression (L2 0.01, zero start,<br/>full-batch GD, stop at max gradient 1e-6)"]
    SP --> HA["Hand weights score the held-out events"]
    LR --> G{"≥ 30 events, both classes in each part,<br/>AUC(learned) − AUC(hand) ≥ 0.03?"}
    HA --> G
    G -- yes --> USE["Decision: used (stored in learned_models)"]
    G -- no --> KEEP["Decision: hand weights kept, with the reason"]
    USE --> SW{"'Use learned ranking' on?"}
    SW -- yes --> RANK["Jobs ranks stage-1 survivors with the model"]
    SW -- no --> HAND["Jobs ranks with the hand weights"]
    KEEP --> HAND
```

Feedback comes from the Jobs feed (Save, Dismiss, More like this, Less like this, Build), the Pipeline board and the tracker statuses (Applied, Interview, Offer, Rejected), including an interview request the inbox detects. Each event stores the listing's eight feature values as they were, so later re-scoring never changes training data. The same (job, kind) pair is recorded once and Undo removes it. The model is eight weights and a bias: it only reorders listings that passed the hard filters and never writes to the profile or a resume. With no passing decision, or with the switch off, ranking is identical to the hand-weighted pipeline. E4 (`tests/evals_learning.rs`) checks the gate on simulated feedback, including the sparse and no-gain cases.

## Scheduler

```mermaid
flowchart LR
    TICK["Tick every 60 s<br/>(resume serve; RESUME_SCHEDULER=off: none)"] --> RT{"Retrain due?<br/>03:00 local once a day,<br/>or at start-up when the last is > 24 h old"}
    RT -- yes --> LRN["learning::model::retrain<br/>(shared single-flight permit; the gate decides)"]
    TICK --> DUE["Saved searches due<br/>(enabled, last run + interval ≤ now)"]
    NOW["Run now (HUD)"] --> RUN
    DUE --> RUN["One run at a time, never two of one search<br/>sources in backoff skipped (scheduled runs)"]
    RUN --> SRC["Same sources as a manual search<br/>only the saved query is sent; no AI call<br/>no store lock while they answer"]
    SRC --> TX["One transaction (unless cancelled or timed out first):<br/>jobs + matches, seen by URL or company/title/location,<br/>backoff (fail: interval × 2^(n-1), max 24 h; success: reset),<br/>search_runs row (status, new ids, skipped, errors by source)"]
    TX --> NEW{"New matches?<br/>first seen, not dismissed, score ≥ minimum"}
    NEW -- yes --> NOTE[("notifications<br/>count, top listing, run, unread")]
    NOTE --> BELL["HUD bell"]
```

Saved searches have an interval from 1 hour to 7 days (default 24 hours), a minimum score for notifications (default 60) and an on/off switch; there are at most 20. A run is failed after 300 s; a cancel is recorded at once; runs left "running" by a stopped process are closed on start. Runs are pruned to 20 per search and notifications to 200. Inbox polling (`scheduler::inbox::spawn_poller`, every 5 minutes) shares its lock with the Check inbox button. Tests drive the scheduler with a fake clock (`scheduler::clock::FakeClock`) and fixture sources.

## Job portals

`resources/portals.toml` is the curated catalogue of 129 portals. Each portal has a region, categories and one access mode:

| Access | Portals | What happens |
|---|---|---|
| feed | Remotive, Arbeitnow, HN "Who is hiring?", Remote OK, We Work Remotely, Himalayas, Python.org | Fetched by an adapter in `jobs::portals` with only the search words, a generic User-Agent (`resume-hud/0.1 (local job search tool; feed reader)`), a 10-minute cache and per-portal rate limits; the app's own rate limit is a wait, not a portal failure. |
| search | LinkedIn, Indeed, Glassdoor, Naukri, foundit, Dice, web3.career, ... | Never fetched. Jobs → "Also search on" opens the site's search with your query and location filled in. Sites whose terms forbid automation are marked `no_automation`. |
| link | the rest | Never fetched; the home page is offered. |

Your switches (`portals.enabled`) override defaults computed from your preferences and profile: the built-in feeds and LinkedIn are on, remote portals while remote work is welcome, India or regional portals for a matching location, language boards for a skill the profile names. A Jobs search, every saved-search run and the MCP `search_jobs` tool use the same switches (`portals::selection_for`), the same pipeline and de-duplication across portals, and record each feed's last fetch (`portals.status`).

## AI providers

```mermaid
flowchart LR
    subgraph Callers
        CH["Resume chat"]
        PO["Email polish"]
        RR["Rerank (stage 4)"]
        GE["Generator polish"]
        IM["The assistant<br/>(every page)"]
    end
    CH -->|"Purpose::Chat"| P
    PO -->|"Purpose::Polish"| P
    RR -->|"Purpose::Rerank"| P
    GE -->|"Purpose::Generate"| P
    IM -->|"Purpose::Assistant"| P
    P{{"ai::Provider"}} --> API["ClaudeApi<br/>ANTHROPIC_API_KEY"]
    P --> CC["ClaudeCode<br/>your signed-in claude CLI:<br/>claude -p, no tools, no MCP,<br/>no settings, empty temp cwd"]
    P --> FK["Fake<br/>deterministic, for tests"]
    API & CC & FK --> GUARD["Fact guard on every user-facing answer<br/>(assist::text_fact_problem and friends)"]
    GUARD --> UI["Text you see"]
```

Every model call goes through `ai::Provider` with a `Purpose` that sets its effort, timeout (the assistant 240 s; Chat, Generate and Improve 180 s; Polish and Rerank 90 s) and guard. The purpose functions in `src/ai/mod.rs` return only guarded text, so no caller sees an unguarded answer. Settings → Connections chooses the provider: your Claude subscription through the local `claude` CLI (`POST /api/chat/connect`; only `loggedIn` and the plan are read from `claude auth status`, tokens never), or `ANTHROPIC_API_KEY` in the environment of `resume serve`. The CLI generators' `--polish` uses `ANTHROPIC_API_KEY`. `RESUME_FAKE_ASSISTANT=1` selects `Fake` for tests and E2E.

**The assistant** (`src/ai/assistant/`, `src/api/assistant_api.rs`; add-assistant, remove-ask-claude-entry-points) is the one way to talk to Claude in the HUD. It opens from the title bar's **Assistant** button or ⌘/Ctrl J and is sent the HUD's context with each message (`lib/assistant-context.ts`: the stage and the selected item, which the stages set as you work: a focused or clicked profile line, the open letter, the open mission, the selected job, application, contact or reply). There is no per-item "Ask Claude" entry point; the panel's suggestion chips and empty state (`assistant-model.ts`: `suggestionsFor`, `emptyHint`) teach what it can do on each page, e.g. *Improve this item* on a selected profile line and *Improve this letter* on an open letter. Changes come back as typed action cards (`profile.update`, `letter.update_draft`, `mission.edit_line`, …) that the user accepts, and each accept can be undone. Each card carries a `goto` (where Go to item leads: a profile line by section, hinted id and the text it reads once applied; a mission and line; a letter, document, application, contact, job, preferences, saved searches or the watchlist). The HUD's one helper `lib/goto.ts` routes there through the hash router and keeps the request pending until that stage has loaded and takes it (`serveGoto`), so it works from any stage and in both layouts; a profile line's id is resolved on the server on the profile as it is now after every accept and undo (`goto.resolved`, harden-assistant), a listing outside the results is loaded by id (`GET /api/jobs/listing/{id}`), and saved-search and watchlist cards focus their own row. Every card is checked by the fact guard, which reuses `src/ai/improve.rs`'s pieces (`fact_problem`, `FactSet`, `Masker`, `lor_facts`, `profile_item_facts`): a letter may only use what the recommender witnessed, a profile number only the same role or project. A letter rewrite goes through `Lor::apply_improvement`, so the letter becomes a draft again and loses its approval. Up to 60 assistant calls a UTC day (`assistant_usage`), every tool round and `pause_turn` continuation counted; the Claude Code path is killed past 3 searches or 3 page reads in one answer, as the API's `max_uses`. Threads live in `assistant_threads` and `assistant_messages` (V12). The assistant's masker numbers contacts per value (`[email-1]`, `[email-2]`) so a reordered rewrite is filled back by number, and lets the app's own ids through. Unsaved-edit marks (`lib/assistant-unsaved.ts`) are shared across tabs over the `hud-unsaved` BroadcastChannel; Auto-accept applies cards an editor could hold only after the panel confirms them (harden-assistant). `src/ai/improve.rs`'s own engine (`improve::run`) now serves only the E5/E6 evals; its HTTP routes and the `hud-improve-panel` were removed. **Everything the UI does** (assistant-full-coverage): the registry has 59 actions of three kinds (`ActionKind`). *Edits* are written by the server on accept (the cards above plus `mission.create`, `document.generate`, `recommender.add`, `contact.add`, `saved_search.pause`/`resume`, `settings.set`, `outreach.update_draft`, `inbox.draft_reply`, …; `src/api/assistant_more.rs`). *Stage actions* (`jobs.search`, `jobs.load_more`, `jobs.rerank`, `tutorial.start`, `library.copy`, `inbox.check`, `apply.start`, `missions.filter`, …) are checked and audited on accept and then run by the HUD through the stage's own code (`client` on the card; Jobs serves `jobs_run` like a Go to item). *User-gated* actions (a send, submit, approval, mark-applied or delete of ONE item; `src/api/assistant_gated.rs`) are only proposed: Claude names the item's id, the server builds the card (what happens, the intent, the full payload, its version), and only the card's own button runs it, through the UI's own route and confirmation with that version (`lib/assistant-gate.ts`; `POST /api/emails/{id}/send` takes an optional `expect` digest). Auto-accept never applies one (`Ask::UserGated`), accept refuses one (409 `user_gated`), Accept all and Undo all skip them, and no assistant source calls a mailer, a submit, an approve or a delete (a source test). Secrets and bulk deletes stay out of the registry.

Nothing calls a model unless you ask: chat when you send a message, polish when you press Polish or tick it, rerank only when switched on. The scheduler never calls a model.

## Generators

Cover letters, application answers and interview prep (`src/generate/`) are built deterministically from the profile, then optionally polished, then checked.

```mermaid
sequenceDiagram
    actor You
    participant HUD as Resumes → Generate
    participant API as generate_api
    participant G as generate
    participant P as Provider (optional)
    participant S as store

    You->>HUD: choose a kind, (questions), Polish off/on
    HUD->>API: POST /api/generate/{kind}
    API-->>HUD: 202 {job_id}
    loop every 400 ms
        HUD->>API: GET /api/generate/jobs/{id}
        API-->>HUD: step, steps passed, elapsed_ms
    end
    API->>G: Selecting evidence (JD must-haves → profile bullets, gaps listed, never written)
    opt Polish ticked
        G->>P: Polishing (draft fenced as data, email and phone masked)
    end
    G->>G: Checking facts (central document guard)
    G->>S: generated_documents row, status draft
    API-->>HUD: document + covered + gaps + notes
    You->>HUD: Approve (confirm + exact version)
    HUD->>API: POST /api/documents/{id}/approve
```

```mermaid
stateDiagram-v2
    [*] --> Draft: generate
    Draft --> Draft: edit (fact-guarded, version-checked)
    Draft --> Approved: approve (confirm + version)
    Approved --> Draft: edit (with a note)
    Draft --> Draft: regenerate
    Approved --> Draft: regenerate (only with confirm)
```

- The JD contributes only the company, the role title and the names of the must-haves the profile covers. Missing must-haves are returned as gaps; a question the profile cannot answer says so.
- The central document guard (`generate::document::check_facts`) runs `assist::text_fact_problem` (numbers, quantities, links, domains, addresses, skills, names) against the profile, plus a number-context check. A polish that fails it is discarded with a note naming what was blocked, and the deterministic draft is kept.
- `DELETE /api/generate/jobs/{id}` cancels and stores nothing. A regenerate replaces only the version it started from, so an edit or approval saved meanwhile is kept and the job fails with Retry.
- PDFs (cover letters) render through `templates/letter.tex` into `output/documents/`, are watermarked DRAFT until approved, and are served only by strict id (`GET /pdf/doc/{id}`). Approving writes an `approval` audit entry. Nothing is ever sent.
- The CLI (`resume cover-letter`, `resume answers`, `resume interview-prep`) prints the same draft; E6 (`tests/evals_generators.rs`) requires 0 invented facts.

## MCP server

`resume mcp [--workspace <dir>]` serves the Model Context Protocol on stdin/stdout. Register it with Claude Code:

```sh
claude mcp add resume -- /absolute/path/to/resume/target/release/resume mcp
```

```mermaid
sequenceDiagram
    participant C as Claude Code / Desktop
    participant M as resume mcp (agent::mcp)
    participant T as agent::tools
    participant L as library + store

    C->>M: initialize (protocol version)
    M-->>C: serverInfo, tools capability
    C->>M: tools/list
    M-->>C: search_jobs, rank_jobs, tailor_resume, list_applications, draft_cover_letter
    C->>M: tools/call {name, arguments, _meta.progressToken}
    M->>T: prepare (bad argument → -32602 naming it)
    T->>L: the HUD's own functions on the same data directory
    T-->>C: notifications/progress (each step)
    C--)M: notifications/cancelled (optional)
    T-->>C: result, or isError with what to do next
```

- **Protocol** (`src/agent/mcp.rs`): JSON-RPC 2.0, one message per line (at most 4 MB, no batches). `initialize` negotiates 2025-06-18, 2025-03-26 or 2024-11-05; `ping`, `tools/list`, `tools/call`. Errors: -32700, -32600, -32601, -32602. Tool failures are results with `isError: true`. Stdout carries protocol messages only; logs go to stderr. Each call runs on its own thread (4 at once); a cancelled call gets no response and its store write is skipped.
- **Tools** (`src/agent/tools.rs`):

| Tool | Arguments | Calls | Returns |
|---|---|---|---|
| `search_jobs` | `query`, `location?`, `remote_only?`, `limit?` | `jobsearch::search_selected` over the portals switched on in the HUD (same cache and rate limits) with your preferences, watchlist and weights in use; stored like a HUD search | `search_id`, ranked listings with fit, matched skills, why and a 300-character excerpt; hidden and dismissed counts; source errors |
| `rank_jobs` | `search_id` or `listings[]`, `limit?` | `jobsearch::rank_scored` | ranked listings and what the hard filters hid |
| `tailor_resume` | `jd` + `job`, or `url` (+ `job?`), `headline?`, `max_pages?` | the HUD's fetcher and builder; JD saved to `jobs/<slug>.txt`; `Tracker::record_build` | application id, PDF/tex/report paths, match and verified %, gaps |
| `list_applications` | `status?`, `limit?` | the tracker | applications, newest first |
| `draft_cover_letter` | `jd` or `application_id`, `job?`, `company?`, `role?`, `polish?` | `generate::draft`, the optional polish, `generate::document::check_facts` | DRAFT document id, text, covered must-haves, gaps; "approve it in the HUD" |

No tool sends, approves, edits the profile or deletes. The HUD reloads applications from the store before each use, so MCP builds appear there.

## Lit frontend

The HUD is a Lit + Shoelace + TypeScript app in `frontend/`, built by Vite into `frontend/dist/`, committed, and embedded into the binary with `include_dir!` (`src/api/ui.rs`). `cargo build` needs no Node. The v1 UI (`web/index.html` and a 2,000-line `web/app.js`) was retired in Phase 4 T1b; `/app.js` and `/vendor/motion.min.js` answer 404 and `/next/...` redirects to `/`.

```mermaid
flowchart TD
    MAIN["main.ts<br/>tokens, Shoelace theme, local assets"] --> APP["shell/hud-app<br/>sidebar · topbar stats · Activity dock<br/>bell · toasts · shortcuts · onboarding · tour"]
    APP --> ROUTER["router.ts<br/>hash routes: #jobs, #settings-privacy, #/jobs/run/42"]
    APP --> PAL["palette/hud-palette<br/>⌘K / Ctrl+K"]
    ROUTER --> REG["stages/registry<br/>one line per stage, own chunk"]
    REG --> J["jobs"] & R["resumes<br/>+ hud-generator"] & PL["pipeline"] & O["outreach"] & I["inbox"] & L["letters"] & S["settings<br/>8 tabs"]
    J & R & PL & O & I & L & S --> KIT["components/ kit<br/>hud-button · hud-busy-button · hud-error<br/>hud-state · hud-drawer · hud-confirm-delete · hud-chip<br/>hud-copy-button"]
    J & R & PL & O & I & L & S --> LIBS["lib/<br/>stores · announce · keys · bridge · toast"]
    KIT & LIBS --> APIC["api.ts<br/>one typed function per endpoint<br/>AbortSignal · typed ApiError {status, kind, retryable}"]
    APIC -->|"same-origin fetch"| SRV["resume serve"]
```

| Stage (order) | What it does |
|---|---|
| Jobs | Search, the filter bar with chips and refilter, the ranked feed with "Why this ranks", "Also on" and "Check eligibility", Save / Dismiss / More like this / Less like this with Undo, hidden by your filters, Did you mean, Load more results, Also search on, Claude ranking before results ("Show without Claude", notices) and the one-time offer, the Preferences drawer, Save this search. |
| Resumes | Two views, `Missions | Documents` (`sl-radio-group` in the heading row; `#/resumes/documents`). Missions: command bar (link, JD, brief, `.txt` batch), Missions (missions-filter: a filter bar over the list, its pure model in `stages/resumes/missions-filter.ts`: stages with faceted counts, Archived hidden by default, a debounced search over job, company and role, Newest/Oldest/Match %/Company A–Z, Past week/month by when the mission reached its stage; chips and Clear filters; kept in `#resumes?stage=…&q=…&sort=…&days=…`, which `parseRoute` ignores, and in `localStorage`, never during a tutorial; the list is its own scroll container sized to the viewport, rendered 50 at a time and filled in 4 cards a frame with `repeat`, with ↑/↓/Home/End; `POST /api/test/missions` seeds fictional missions under `RESUME_TEST_SEED=1`), ATS score, PDF preview and full screen, Edit tab, the per-resume chat docked right, Intel, and Generate (cover letter, answers, interview prep). Documents (`stages/resumes/documents/`): every generated text in one list with search, Type, Status, Sort and Group by job, and a reading pane (a drawer below 960 px) with Copy (`c`), Open in its source and Review and approve as deep links (`lib/deep-links.ts`: `#/resumes/generate/{id}[/approve]`, `#/letters/letter/{id}[/approve]`, `#/outreach/email/{id}`). |
| Pipeline | Kanban board Generated → Applied → Interview → Offer (Rejected collapsed); drag, keyboard or "Move to…"; Undo. |
| Outreach, Inbox, Letters | Gmail drafts and confirm-only sends, reply sentiment and Check inbox now, recommendation letters (DRAFT until approved). |
| Settings | Account, Profile (first: Your links and resume, the link fields and Import from resume), Connections, Job sources, Preferences, Saved searches, Learning, Privacy & data. |

**Quick Copy** (`components/hud-copy-button.ts`, `lib/clipboard.ts`; add-documents-library D10). One copy control on every Documents row, the reading pane, the generator drawer, the Letters editor and Outreach. It copies clean plain text from data (`toPlainText`, the same rule as the server's `plain_text`), never the DOM, so no DRAFT watermark, label or markup reaches the clipboard; it falls back to a hidden textarea and `execCommand('copy')`, keeps focus on itself, and toasts and announces "Copied: …" or "Copied draft (not approved yet): …".

### Tutorials

`frontend/src/tutorials/` holds the interactive tutorials (add-feature-tutorials; authoring guide in `frontend/src/tutorials/README.md`):

```mermaid
flowchart LR
    ENTRY["Help → Tutorials (hub) · ⌘K 'Tutorial: …' · Learn this · nudge · #tutorial/&lt;id&gt; · resume toast"] --> RUN["runner.ts"]
    RUN --> ENG["engine.ts<br/>steps: point · do · show-me · sandbox · checkpoint"]
    ENG --> COACH["hud-coachmark<br/>spotlight, Step n of m, Show me, Back, Skip, Restart, Exit"]
    ENG -->|"do steps wait for"| COND["conditions.ts<br/>click · input · route · appears · typed stage signals"]
    ENG --> SB["sandbox.ts<br/>api.ts interceptor: mock · server · block"]
    ENG --> PROG["progress.ts → GET/PUT /api/tutorials/progress"]
    SB -->|"X-Resume-Tutorial: 1"| SRV["server: 409 tutorial_sandbox on writes"]
```

- **Definitions are data** (`catalogue/<area>/<id>.ts`, one line each in `catalogue/index.ts`). A step points at a stable `data-tutorial="<id>"` anchor, found through open shadow roots. A hands-on step advances only on the outcome of the real action: a typed stage signal (`tutorialSignal('jobs:results')`, emitted after the results rendered) or a DOM event on the target.
- **The coach mark** is a non-modal labelled dialog placed by `placeCoach` so it never covers its control (1440 and 1024), with a backdrop that never takes a click. Focus moves to its heading at each step and back to the trigger at the end; Alt+T moves between the card and the control; Esc exits and keeps the progress; reduced motion turns the movement off. While a native modal dialog is open (the page behind it is inert) the coach mark moves inside it (`modal-host.ts`); the bell, the Jobs Preferences drawer, Save this search and the palette show the step themselves (`hud-coach-inline`) instead.
- **The sandbox** answers risky calls from fixed fictional demo data (`demo-data/`), sends reads with the tutorial header, and blocks everything else on the client (fail-closed). Stages drop demo items and put their real state back when it turns off; the shell shows a "Tutorial · demo data" banner while it is on. Stages and stores listen with `lib/sandbox-events.ts` (`onSandboxChange`): the outreach store, Inbox, Letters, the learning store and every Settings tab reload demo data when it turns on and the real data when it turns off, keeping the user's unsaved work aside meanwhile; `lib/account.ts` puts the real account back. One demo store answers each route (T3): applications come from `demo-data/resumes.ts` (two demo missions, plus the Pipeline tutorial's cards), saved searches, preferences and notifications from `jobsDemo` (`demo-data/jobs.ts`), Learning, the profile and the export from `demo-data/settings.ts`; Outreach and Letters also carry their demo applications in their own answers (`demo_apps`). The sandbox stays on behind the finished card, so the demo result can still be seen, and goes off on Done, Exit or the next tutorial. Demo items show the chip from `lib/tutorial-chip.ts`. Connect (Gmail, Claude), Rebuild all and Delete everything read "(tutorial: disabled)".
- **The catalogue has 43 tutorials** (missions-filter adds `resumes-filter` (Filter your missions: search, a stage and Clear filters on the demo missions; the learner's own filter is put aside while the sandbox is on); assistant-full-coverage adds `assistant-act` (Let the assistant act for you: a user-gated Send card in the sandbox, a demo send that goes nowhere); add-resume-build-options adds `settings-resume` (Settings → Resume defaults); remove-ask-claude-entry-points: `assistant-intro` (Meet your assistant: ⌘J, the context chip, ask, accept, Undo), `profile-assistant`, `letters-assistant` and `resumes-assistant` replace ask-claude-improve's `letters-improve` and `profile-improve` and add-assistant's `settings-assistant` and `resumes-chat`; the demo assistant (`demo-data/assistant.ts`) answers in the sandbox, so no assistant request reaches the server; add-documents-library adds `resumes-documents`; improve-job-search adds `jobs-filters`), including `resumes-auto-apply` (Auto-apply to a listing: a demo session on a fictional ATS at `demo-ats.example.com`, every auto-apply route mocked, no browser opened, a dry-run Submit), `settings-profile-sources` (Your links and resume, on the demo person and the demo resume) and `first-run-setup` (a replay of the first-run wizard); neither sends a request to the sources routes.
- **The Welcome tour** (`hud-tour`) is the catalogue's `welcome` tutorial: same modal card and keys, its steps and progress on the engine, its status following `tour_done`.

Patterns every stage follows:
- Every server action goes through `hud-busy-button` or an equivalent controller: busy state with `aria-busy`, elapsed time after a second, Cancel for long actions (server-side where the API supports it), an inline error with Retry.
- Errors use one component, `hud-error`: a block with title, cause and Retry for a failed first load, and a banner for a failed refresh over data still on screen.
- Design tokens (`frontend/src/design/tokens.css`) define spacing, the 7-step type scale, colour roles, control heights, radii, elevation and motion; a Vitest token lint fails on off-scale values, raw colours and two primary buttons in one template.
- Polite announcements go through `#sr-status` (`lib/announce.ts`). Each says who speaks (`app`, `chrome`, `tutorial`): a tutorial's lines are held for 1.5 s, the finished line is not replaced by a demo outcome, and an `app` message during a tutorial's sandbox is said as "Demo: …"; dialogs are focus-trapped and return focus; every icon-only control has a name and a 24 px target. The E2E audit probe checks names, targets, one primary per panel and type-scale sizes on every stage and Settings tab at 1440 and 1024.

## Security and privacy

```mermaid
flowchart LR
    subgraph Never["Never leaves the machine"]
        A["profile.toml, resume.db, PDFs"]
        B["contacts, emails, replies, letters"]
        C["feedback, model, notifications, audit log"]
    end
    subgraph Asked["Leaves only when you act"]
        D["Search words → public job feeds<br/>(manual search or a saved search you set up)"]
        E["Job link → that site (build from a link)"]
        F["Rerank: top N listings + a scrubbed profile summary<br/>(only when switched on)"]
        G["Chat / polish text → your Claude provider<br/>(only when you send or tick Polish)"]
        I["The assistant: your message, the page's context and the data its read tools fetch<br/>→ your Claude provider (only when you send a message)"]
        H["Email → Gmail (only after a named confirm)"]
    end
```

| Boundary | Protection |
|---|---|
| Browser → `resume serve` | Listens on 127.0.0.1 only. Every request but the embedded UI files needs the per-launch session cookie. The printed link (`/__session?t=<code>`) sets it once and never carries the session token; `kill -USR1 <pid>` prints a new link, and the desktop app makes one per open. Rejects foreign `Host` headers (DNS rebinding) and cross-origin or cross-site writes (CSRF), and the same for the GETs that act (`/download/` counts a download, `/pdf/doc/` renders LaTeX). 256 KB body limit. Strict CSP on every page: `script-src 'self'; style-src 'self'` (no `unsafe-inline`), `connect-src`/`font-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`. Only files in the embedded tree are reachable, with `no-cache` and strong ETags. |
| First run | API writes answer 428 until the welcome screen has saved a name and email. |
| Server → the internet | http(s) only; hosts must resolve to public IPs, checked at validation, at connect time, on every redirect, and against Brave's final URL. The Brave fallback is never tried after the direct fetch saw a redirect to a non-public address (Brave follows redirects itself). 20 s timeout, 4 MB cap, HTML nesting cap. |
| Fetched text → LaTeX | Everything is escaped and control characters stripped. The raw JD never enters the `.tex`; only profile content and canonical keywords do. |
| Resume upload | `POST /api/profile/imports`: one file (PDF, DOCX, TXT or MD by its bytes), at most 10 MiB, streamed to `<data dir>/sources/.incoming` and renamed into `<data dir>/sources/<import id>/` (folders 0700, files 0600, 5 kept). Text is extracted offline (`pdftotext` with a cleared environment and a 20 s kill; DOCX through `zip` and `quick-xml`, skipping deleted text). Proposals are verbatim from that text and pass the fact guard; nothing is invented. File names, contents, links, emails and phones are never logged, and the audit log records counts only. |
| Your links | Stored in `profile.toml` as text, https only, checked against the expected host and path for LinkedIn, GitHub and X. Never fetched, previewed or rendered as a link or image, so no request ever goes to those sites. |
| Files | PDFs are served only from inside `output/` (documents from `output/documents/`); ids are strict `[a-z0-9-]`. |
| Honesty | Builds choose only among profile content. All model text passes the fact guard: chat proposals, email polish, rerank reasons and generated documents are blocked when they add numbers, quantities, links, domains, emails, skills or names that are not in the profile (or, for a rewrite, not in the line being rewritten). |
| The assistant | Every card is guarded, and the guard runs again at accept; a blocked card can never be applied (422) and the HUD shows no Accept for it. Letters: numbers only from the witnessed evidence, the recommender's notes or the span itself; the job adds only its role title and company, never a skill; the salutation, sign-off and contact details are locked. Profile: entries are added, changed, removed and moved through one backed-up, undoable write; the profile's email or phone changes only to one the user typed in the thread, and never by Auto-accept. Sent to Claude: the text being improved, its evidence, the profile summary and, for Match this job or Tailor tone, the job's title, company and an excerpt; every email address and phone number is masked, and the recommender's email and your basics are never sent. |
| Claude subscription | The HUD runs your own `claude` CLI headless with no tools, MCP servers or settings, an empty temp cwd and no API-key or proxy environment. Tokens are never read. |
| Outreach | Sends need an armed, named confirm in the HUD, respect a daily cap, attach only the application's PDF, and keep the Gmail app password in the system keychain (macOS Keychain, Windows Credential Manager, Linux Secret Service). Nothing is sent from the CLI or MCP. |
| Auto-apply (Brave over CDP) | `src/apply/`: a visible Brave on its own profile, `<data dir>/apply-browser/` (0700), never the main Brave profile; driven by an in-house CDP client on `tungstenite` over `ws://127.0.0.1:<random port>` (the port is reachable by local processes while a session runs and closes with it). The launch flags are fixed and tested: no stealth flag, user-agent change, `navigator.webdriver` patch or solver. Before anything is filled the navigator may press one allowed element at a time (`navigate::may_press`, checked again in `js/act.js`; at most 6 presses and 4 questions to Claude, which get no profile data) and move the session to the employer's own domain or a known job board (`navigate::follow`). Data is filled only while the page's host equals the session's target host; CAPTCHAs, logins, MFA, bot checks, unknown elements and other hosts are handed to you. A CAPTCHA box on the form itself (`captcha_box` in `js/probe.js`) doesn't stop the filling: the snapshot's `captcha_waiting` holds Submit (and Next) until its answer is there. Nothing in the app solves, presses or fills a CAPTCHA; the runner only looks for it to be gone, and never carries on by itself after the Submit click. Nothing is submitted except by the card's named "Submit application to <Company>" click (only the submit command clicks), with a pending `apply` audit entry written first. After any click, or a form you sent in Brave, a new start needs "Apply again anyway" (`maybe_applied`). Values live only in the session's memory and the page: `apply_attempts`, events, logs and the audit log hold keys, sources, states and counts. Confirmation screenshots are `<data dir>/apply/<attempt>/confirmation.png` (0600), served by strict id with `no-store`. Delete everything cancels a session and removes both folders. |
| MCP server | A child process of your Claude client on stdio (no port). Reads and writes only the configured data directory. No send, approve, profile-edit or delete tool; JD text and listings are treated as data. |
| Copy | Copying is client-side only (`navigator.clipboard.writeText`, or the `execCommand` fallback): no server request, no audit entry, no telemetry. The library API is GET-only, logs neither the query text nor any body, and makes no outbound request. |
| Edits | Profile edits are validated, backed up (20 kept in `data/profile.backups/`), undoable, and carry `expected_old` so a moved line conflicts (409) instead of being overwritten. |

**Your data** (`store::privacy`, `src/api/privacy_api.rs`, Settings → Privacy & data):
- **Backup file** (`store::backup_zip`, `POST /api/export`): one zip with the database (without found listings and their fetch state), `profile.toml`, `lexicon.txt`, `sources/`, the built files and job descriptions the data names, and `manifest.json`.
- **Import** (`POST /api/import/check`, then `/replace`): the zip is unpacked into a private staging folder, dry-run and summarised; a replace needs that check's id. It waits for no build, send or auto-apply session to be running, writes a complete backup of the current data to `backups/<ts>/bullmastiff-before-import.zip`, points the staged file paths at this computer's folders, then swaps the files and commits the rows. Files are put back if anything before the commit fails. The first-run Restore and folder import use the same steps.
- **Readable export** (`POST /api/export?format=json`): one JSON bundle (`resume-export/1`) with every store table, `profile.toml` and each application's built PDF (base64). Secrets are never in the store, and settings or columns whose names look like secrets are left out as a second line of defence.
- **Delete everything** (`POST /api/delete-all`): only with the typed phrase `delete everything`. It first writes a verified backup to `data/backups/<ts>/` (database copy, export bundle, profile), then clears every table in one transaction, removes the uploaded resumes in `<data dir>/sources/` (not copied into the backup; if that folder cannot be removed the delete still succeeds with a warning naming it; add-onboarding-sources D26), and returns the app to the first-run wizard. If the backup fails, nothing is deleted. The profile file and built documents stay on disk.
- **Audit log** (`GET /api/audit-log`, `audit_log` table): an append-only record of sends, approvals, profile edits, imports, exports and deletes, with a kind filter and paging. It stores what happened and when, never message bodies, contact details or secrets; a summary that looks like an email address is refused. A send's entry is written as pending before the send and finished once.

## Testing and evals

| Layer | Where | Run |
|---|---|---|
| Rust unit and integration | `src/**` and `tests/*.rs` (temp dirs and `tests/fixtures`, never `data/`) | `cargo test`, `cargo clippy --all-targets` |
| Frontend unit | `frontend/test/`, `frontend/src/**/*.test.ts` (Vitest, happy-dom) | `scripts/check-frontend-dist.sh` |
| E2E | `e2e/*.spec.js` (Playwright in Brave against a throwaway workspace and a fixture job server; conventions in `e2e/README.md`) | `node scripts/e2e-shards.mjs` (8 parallel shards, verifies every test ran; `--rerun-failed` tells flakes from real failures), or one file with `cd e2e && npx playwright test <file>` |
| Evals | E1 extraction, E2 tailoring, E3 matching, E4 learning, E5 guard, E6 generators, E8 performance, E9 eligibility, E10 mail tracking, gated against `evals/baseline.json`; E7 is the written UI audit | `scripts/evals.sh` |


## How v2 was built: branches and merges

Phases 0 to 3 landed on `main` one after another. Phases 4, 5 and 6 ran in parallel, each in its own git worktree, and Phase 4 split again into three port branches. Each branch reserved its own migration numbers, so nothing collided until the final merge renumbered them.

```mermaid
gitGraph
    commit id: "P0 evals"
    commit id: "P1 store"
    commit id: "P2 matching"
    commit id: "P3 learning, scheduler"
    branch v2-p5
    branch v2-p6
    branch v2-p4
    checkout v2-p4
    commit id: "T1 scaffold, T1b retire web/"
    branch v2-p4a
    commit id: "T2a shell, Settings"
    checkout v2-p4
    branch v2-p4b
    commit id: "T2b Jobs, Resumes"
    checkout v2-p4
    branch v2-p4c
    commit id: "T2c Outreach, Inbox, Letters"
    checkout v2-p4
    merge v2-p4a
    merge v2-p4b
    merge v2-p4c
    commit id: "T3 all E2E restored"
    checkout main
    commit id: "P3 T4 portals fix"
    checkout v2-p4
    merge main
    commit id: "T4 feed, kanban, palette; T5 audits"
    checkout v2-p5
    commit id: "generators V50, V51; MCP"
    checkout v2-p6
    commit id: "export, delete, audit V60; E8"
    checkout main
    merge v2-p5
    merge v2-p6
    merge v2-p4
    commit id: "V5, V6, V7 renumbered"
    commit id: "P6 T3 UI, T4 docs"
```

| Merge | Commit | What it brought |
|---|---|---|
| v2-p4a, v2-p4b, v2-p4c → v2-p4 | `e2e47e9`, `768641b`, `dbe3b14` | The parity port; every `test.fixme` from the retirement restored |
| main → v2-p4 | `00080ec` | The final Phase 3 fixes (portal rate limit) and the P3 archive |
| v2-p4b → v2-p4 (T4) | `9e1d94d` | Pipeline and the command palette after the feed, drawer and bell |
| v2-p5 → main | `ec76d62` | Generators (V50, V51 → V5, V6) and the MCP server |
| v2-p6 → main | `1eea712` | Export, delete, audit log (V60 → V7), import dry run, E8 |
| v2-p4 → main | `3c4b3f0` | The Lit frontend |

After the merges, main added the generators and Privacy & data UI (P6 T3), made MCP `search_jobs` use the HUD's portal switches, and wrote these docs (P6 T4).
