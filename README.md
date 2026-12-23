# Bullmastiff

<img src="frontend/public/logo.svg" width="96" alt="Bullmastiff logo: a bullmastiff head on a dark tile">

**[Website](https://prix0007.github.io/bullmastiff/)** · **[Download for Mac](https://github.com/prix0007/bullmastiff/releases/latest)** · **[User guide](docs/user-guide.md)**

Bullmastiff is a desktop app for your job search. It finds jobs, ranks them against your profile, tailors your resume to each one (and checks the keywords in the real PDF), drafts cover letters, application answers and interview prep, and tracks every application through outreach, replies and offers.

It runs only on your computer. There is no Bullmastiff server and no account with us: your data stays in a folder on your Mac, and the app talks only to the services you connect (Claude for writing help, your Gmail for email, and job boards). It never invents experience: everything it writes comes from your own profile, and what a job asks for that your profile lacks is shown as a gap.

## Requirements

| To | You need |
|---|---|
| Use the app | macOS 12 or later (Apple silicon or Intel), and internet on the first resume build (it downloads the LaTeX files once) |
| Run it from source | The above, plus [Homebrew](https://brew.sh), Rust (stable), `tectonic` and `poppler` |
| Use the AI features (optional) | An Anthropic API key, or [Claude Code](https://claude.com/claude-code) installed and signed in |
| Send and read email (optional) | A Gmail account with 2-Step Verification, for an app password |

## Install

1. Download the latest DMG from [Releases](https://github.com/prix0007/bullmastiff/releases/latest). One universal build runs on Apple silicon and Intel Macs (macOS 12 or later).
2. Open the DMG and drag **Bullmastiff** to **Applications**.
3. Open it from Applications. Releases are signed and notarized by Apple, so Gatekeeper opens them without a warning. If macOS still says it can't check the app, you downloaded it from somewhere else: delete it and download it again from the Releases page.

**Updating.** The app updates itself. Every few hours it asks GitHub whether there is a newer version, downloads it, and says "ready" when you can use it: press **Restart to update**, or just quit, and the next launch is the new version. Only a version signed by the developer is installed. **Settings → This Mac → Updates** shows your version, checks now, and turns this off. Your data stays where it is.

Version 0.1.0 can't do this yet. To leave it: quit Bullmastiff, open the newest DMG from [Releases](https://github.com/prix0007/bullmastiff/releases) and drag the app into **Applications**, choosing **Replace**.

## Run it locally from source

The steps, with the exact commands, are in [CONTRIBUTING.md](CONTRIBUTING.md#quick-start-run-it-on-your-computer): install the requirements above, build it, and start it. It takes a few commands, and the app opens in your browser.

## First run

A short setup (about three minutes) walks you through:

1. **About you:** your name and email, used on your resume and in emails you approve.
2. **Your resume:** import a PDF or Word file, or start from a blank profile. You check every imported line before it is saved.
3. **AI** (optional): add an Anthropic API key or use your own Claude Code (see [Your keys](#your-keys)).
4. **Gmail** (optional): connect with an app password to send outreach and see replies.
5. **Browser:** pick the browser used to open job pages and for auto-apply (Brave, Chrome or Edge).

Everything optional can be skipped and set up later in **Settings**. A short tour then shows the stages: Jobs, Resumes, Pipeline, Outreach, Inbox, Letters and Settings. The [user guide](docs/user-guide.md) covers each one.

## Using it

1. **Jobs:** search, or paste a job's link or its text.
2. **Resumes:** press **Process** to build a resume for that job. The ATS score shows what matched and what your profile lacks, and every finished PDF is read back to check that nothing was lost. Click a line to edit it for that job only.
3. **Letters and Generate:** draft a cover letter, answers and interview prep, then approve them.
4. **Pipeline:** track each application. With Gmail connected, replies move the cards.

## Telling the agent what to do

**In the app.** Press `⌘J` to open the assistant. It knows which page and item you are on, so short requests work:

- "Improve this match" (with a resume open)
- "Add a role: Senior Engineer at Example Co, March 2024 to now" (on your profile)
- "My new number is +1 555 0100"
- "Make this letter shorter"

Say what to change and give the facts yourself: it won't claim anything your profile or your message doesn't say. Each change comes back as a card. Nothing is saved until you **Accept** it, and you can **Undo** it. It never sends email, submits an application or approves a document. **Auto-accept** applies safe changes without asking.

**From Claude Code.** [Register the app's tools once](CONTRIBUTING.md#use-it-from-claude-code-mcp), then ask, for example:

- "Search jobs for senior frontend react and rank them."
- "Tailor my resume to this job: <link>. Tell me the match and the gaps."
- "Draft a cover letter for that one."

It can search, rank, tailor, list applications and draft letters. It can't send email, approve, delete or edit your profile. It can also [set the project up for you](CONTRIBUTING.md#let-a-coding-agent-set-it-up).

## Your keys

You bring your own accounts. The app stores keys and passwords in the macOS Keychain, never in its database or in an export.

- **Anthropic API key (the default):** paste a key from the Anthropic Console in Settings → Connections. The app checks it and shows an estimate of what you spent, with an optional monthly cap. You pay Anthropic directly for what you use.
- **Claude Code (alternative):** if you already use Claude Code, the app can run your own installed `claude` command instead. Your plan's terms apply.
- **AI off:** everything that does not need AI still works: search, ranking, resume tailoring, the ATS report and tracking.
- **Gmail app password:** create one in your Google Account (Security → 2-Step Verification → App passwords). The app uses it to send only the emails you approve (within a daily cap you set) and to read new messages from your contacts, to match replies to your applications. It never deletes or moves mail.
- **Job aggregator keys (optional):** some job sources need a free key from their provider. Add them in Settings → Job sources.

## Privacy

- **No telemetry.** The app sends no usage data and no analytics anywhere. Crash reports stay on your computer unless you choose to send one.
- **Your data is local.** Everything lives in a SQLite database and files in the app's data folder on your Mac. It is not encrypted by the app: turn on **FileVault** (System Settings → Privacy & Security) to encrypt your disk.
- **What goes to Claude:** when you use an AI feature, the text it needs (parts of your profile, the job description, a draft) is sent to Anthropic, through your key or your Claude Code. Nothing is sent when AI is off.
- **What goes to Gmail:** the emails you approve, through your own account.
- **The audit log:** Settings → Privacy & data lists what the app sent or changed for you. The same page exports all your data as one file, and deletes everything (after a backup).
- The app's local server listens on `127.0.0.1` only, and only this app's window can call it.

## Platforms

| Platform | Status |
|---|---|
| macOS 12 or later (Apple silicon and Intel) | Supported |
| Windows | Planned |
| Linux | Planned |

## Limitations

- Bullmastiff does not solve CAPTCHAs. When a site asks for one, you do it.
- Auto-apply fills in forms, but **you click Submit**. Nothing is submitted for you.
- Drafts can be wrong: resumes, letters, emails and answers are suggestions. Read them before you send anything.
- Job boards change their pages. When a fetch fails, paste the job description yourself.

## Responsible use

- Job sites whose terms forbid automation are shown as links only, and auto-apply refuses them.
- Fetching and searching use polite rate limits.
- You are responsible for what you send. Email goes out only after you confirm it, from your own account, and within your daily cap.

## Security

Please report a vulnerability privately, as described in [SECURITY.md](SECURITY.md). Do not open a public issue for it. When you open any issue, never paste emails, resumes, API keys or app passwords.

## Contributing

Developer setup, tests, the command line, the MCP server for Claude Code and how changes are tracked are in [CONTRIBUTING.md](CONTRIBUTING.md). Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). Changes per release are in the [changelog](CHANGELOG.md), and what comes next is in the [roadmap](ROADMAP.md).

## License

Bullmastiff is licensed under the Apache License 2.0; see [LICENSE](LICENSE) and [NOTICE](NOTICE). Third-party software and data it includes are listed with their licenses in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), also shown in the app (Settings → Privacy & data → About → Third-party notices).
