# Changelog

All notable changes to Bullmastiff are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). The project stays below 1.0 until the
data folder and the config are stable. Tags are `v0.x.y`. Database migrations are forward-only and
additive: an update never needs you to export and re-import your data.

The version lives in `Cargo.toml`; `desktop/Cargo.toml`, `frontend/package.json` and
`desktop/tauri.conf.json` must match it (`tests/oss_release.rs` checks this).

## [Unreleased]

## [0.2.3] - 2026-12-29

### Fixed

- Links open in the Mac app: job listings and other sites in your browser, and PDFs and screenshots in
  their own window. Before, clicking one did nothing.

## [0.2.2] - 2026-12-29

### Fixed

- Dragging works in the Mac app: pipeline cards move between columns, and a resume can be dropped on the
  upload area. Before, the app's window swallowed every drop.

## [0.2.1] - 2026-12-27

### Changed

- A CAPTCHA on an application form no longer stops the filling: auto-apply fills in everything else, and
  Submit unlocks once you have completed the CAPTCHA.
- After a CAPTCHA or bot check in front of a page, auto-apply carries on by itself. You no longer press
  Continue. Bullmastiff still never solves a CAPTCHA.
- The Mac app sends a notification when a CAPTCHA is waiting for you.

## [0.2.0] - 2026-12-24

### Added

- The Mac app updates itself: it checks every few hours, downloads a signed update in the background,
  and installs it when you restart or quit. Settings → This Mac → Updates shows the version, checks
  now, and turns it off. Version 0.1.0 needs one last update by hand.
- Auto-apply finds its way from a job listing to the form: it presses Apply, chooses "Apply manually",
  continues as a guest, or opens the job board's form a company page embeds. Claude picks when the way
  isn't obvious. It never presses anything that sends, signs in or agrees.
- Auto-apply opens closed sections and fills custom dropdowns, radio buttons, switches, rich-text boxes
  and forms built without a form element.

### Fixed

- Downloads in the Mac app now say so: a message names the file and offers Show in Finder, and a failed
  download is reported. Before, nothing showed.

## [0.1.0] - 2026-12-23

The first public release (macOS).

### Added

- A local desktop app for job searching: find jobs, rank them against your profile, tailor your
  LaTeX resume to each one with an ATS report read from the real PDF text, draft cover letters,
  application answers and interview prep, and track every application.
- Outreach email through your own Gmail account (an app password), with replies matched to your
  applications.
- Auto-apply on supported job boards in your own browser. Nothing is submitted until you click
  Submit.
- An MCP server (`resume mcp`) so Claude Code can search, rank and tailor for you.
- Settings → Privacy & data: export everything, delete everything after a backup, and an audit log
  of what the app sent or changed.
- Third-party notices in the app (Settings → Privacy & data → About → Third-party notices).
- Export my data now makes one file that Import data reads back, on this or another computer. Importing
  shows what is in the file, saves your current data first, then replaces it.
- Every finished resume is read back from its PDF: contact details, headline, summary, skills, roles,
  dates and every bullet. A resume that lost your name, phone or email is not saved; anything else
  missing is listed above the preview, and a PDF that couldn't be read says "Not verified".
- Steps for macOS when it stops Bullmastiff from opening the auto-apply browser, in setup and in Settings,
  with a button that opens the right System Settings page.

### Security

- The local server listens on 127.0.0.1 only, needs a per-launch session cookie for every API call,
  and rejects foreign hosts and cross-site writes.
- Your API keys and app password are kept in the system keychain, never in the database or an
  export.
- No telemetry. Crash reports stay on your computer unless you choose to send one.
- A link in an imported resume or a restored backup could use TeX character codes to print a local
  file's text into the PDF. Link targets are now fully escaped.

### Known limitations

- macOS only. Windows and Linux are planned.
- No CAPTCHA solving, and auto-apply never presses Submit for you.
- Drafts (resumes, letters, emails, answers) can be wrong: read them before you send anything.
- Your data is stored in plain SQLite on your computer; turn on FileVault to encrypt the disk.
