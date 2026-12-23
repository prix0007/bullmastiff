# Security policy

## Reporting a vulnerability

Please report security issues privately through **GitHub private vulnerability reporting**: on the project's repository, open the **Security** tab and choose **Report a vulnerability**. Do not open a public issue, and do not include real emails, resumes, API keys or app passwords in a report. Fictional data is enough to show a problem.

There is no security email address: private vulnerability reporting is the only channel, so a report stays between you and the maintainers until a fix is out.

## What to expect

- We acknowledge a report within **7 days**.
- For a HIGH or CRITICAL issue, we aim to release a fix within **30 days**, and we tell you if it takes longer.
- We credit you in the release notes and the advisory, unless you ask us not to.

## Supported versions

Only the latest minor release gets security fixes. Before 1.0, that is the latest `0.x` release. The Mac app updates itself from 0.2.0 on; from 0.1.0, install the newest version by hand once.

| Version | Supported |
|---|---|
| Latest 0.x minor | Yes |
| Older releases | No |

## In scope

- The local server: the per-launch session cookie and token, the `127.0.0.1` binding, Host and cross-site checks.
- SSRF through job links, company pages or job sources the app fetches.
- LaTeX: anything in a profile or a job description that makes the LaTeX build read or write files or run commands.
- Text in a job posting or an email that makes the assistant act against you, such as sending email, changing your profile or leaking data (prompt injection).
- Anything in auto-apply that submits a form without your click, or acts on a site whose terms forbid automation.
- The updater and the release signatures.
- Secrets: API keys, app passwords or tokens written anywhere outside the system keychain, or leaving the computer.

## Out of scope

- Attacks that need someone already in control of your user account or your unlocked Mac.
- Other servers running on your own `127.0.0.1`: browsers share cookies between its ports, so a hostile one you open in the same browser could read this app's session cookie. The desktop app's own window is not affected.
- Problems in the services you connect (Anthropic, Gmail, job boards); report those to their owners.
- Denial of service against your own local app.

## Secrets and personal data in the repository

Every push runs the personal-data guard on the tracked files, a check of the Rust dependencies for known vulnerabilities and an audit of the frontend packages. The full Git history is checked by hand before a release.

Last full history check: **2026-12-23**, every commit on every branch.

- **Keys and passwords:** none. gitleaks reported four strings, all made-up test values.
- **Personal details:** the public repository starts from a checked snapshot, not from this history.
- **Limits:** the guard looks for a fixed list of details in text files, and does not read images.
