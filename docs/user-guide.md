# User guide

Bullmastiff finds roles, ranks them against your profile, builds a tailored resume for each one, drafts the documents an application needs, and tracks everything through to an offer. It runs on your computer; nothing is sent anywhere unless you act and, for email, confirm.

This guide walks through every stage of the HUD, then the CLI and the MCP server. For installation see the [README](../README.md); for how it works inside see [docs/architecture.md](architecture.md).

**The one rule:** the tool never invents experience. Every resume, letter and answer is built from `data/profile.toml`. When a job asks for something your profile does not have, it is shown as a gap and left out. To close a gap, add experience you really have to your profile.

## Install and update the Mac app

1. Download the latest DMG from [Releases](https://github.com/prix0007/bullmastiff/releases/latest), open it, and drag **Bullmastiff** to **Applications**.
2. Open it. Setup takes about three minutes; [First run](#first-run) describes it.
3. Moving from another computer? Choose **Restore a backup** on the first screen and pick the file made with **Export my data**. Then reconnect Gmail and Claude: passwords and keys are never in an export.

**Updating.** The app updates itself. Every few hours it asks GitHub whether there is a newer version, downloads it, and says "ready" when you can use it: press **Restart to update**, or just quit, and the next launch is the new version. Only a version signed by the developer is installed. **Settings → This Mac → Updates** shows your version, checks now, and turns this off. Your data stays where it is.

Version 0.1.0 can't do this yet. To leave it: quit Bullmastiff, open the newest DMG from [Releases](https://github.com/prix0007/bullmastiff/releases) and drag the app into **Applications**, choosing **Replace**.

The installed app keeps its data in `~/Library/Application Support/app.bullmastiff.desktop`. Closing the window leaves it in the menu bar; quit it with `⌘Q`.

## Start it from source

```sh
./target/release/resume serve --open      # http://127.0.0.1:7878, opens in Brave when installed
```

The printed link works once. To open the HUD in another browser, or after quitting the browser, run the `kill -USR1 <pid>` command printed below the link: the server prints a new one.

Leave the terminal open while you use the HUD; `Ctrl+C` stops it. Your data is in `data/` (the database `data/resume.db`, your profile, backups) and `output/` (PDFs). `resume serve --workspace <dir>` keeps a separate set of data in another folder, which is useful for trying things out.

## First run

1. **First-run setup.** A three-step wizard:
   - **About you:** your name and email (required; nothing else works until they are saved), and optionally phone, location and a headline. They stay on this computer and are your identity in letters and emails.
   - **Your sources** (all optional, or **Skip for now**): LinkedIn, GitHub, X, your portfolio and up to 10 other labelled links (https only; they are stored, never opened or fetched), and your resume (PDF, DOCX, TXT or MD, up to 10 MB) by drag and drop or Choose file, with progress, Cancel and Retry.
   - **Review:** the entries found in your resume, each with the line it came from. Only text that is in the file is offered, word for word. Tick what you want, then **Save to profile**: one backed-up write that **Undo** reverses. If you reload, the wizard comes back at the same step.
2. **Guided tour.** A short tour points out each stage. Use `→` and `←` to move through it and `Esc` to leave. You can start it again from the topbar (Tour).
3. **Check your profile.** Open Settings → Profile and read through your headlines, summaries, skills and bullets. Everything you build comes from here.
4. **Connect what you want to use** (all optional): Settings → Connections for Claude (the assistant, polish, rerank) and Gmail (outreach and inbox).

If you start with data from the older version (JSON files in `data/`), the first start imports it into the database, writes `data/import-report.json`, and leaves the JSON files as a backup.

## Getting around

- **Sidebar:** the stages in the order the work flows: Jobs, Resumes, Pipeline, Outreach, Inbox, Letters, and Settings at the bottom. Each stage has its own address (`#jobs`, `#settings-privacy`), so reloads and bookmarks land in the same place.
- **Topbar:** your mission statistics, Search or jump (the command palette), Activity, the **Assistant**, the notifications bell, Tour and Help.
- **Activity:** the status button opens the Activity dock with every build in progress, queued, done or failed, and the live log of the build you follow.
- **Every wait is visible:** an action you start shows progress and elapsed time; a long one has Cancel; a failure says what went wrong with a Retry button and keeps what you typed.

### The assistant

The assistant is the one place to talk to Claude. Open it with **Assistant** in the title bar (on narrow windows it is the stars icon; its tooltip says "Assistant (⌘J)") or press `⌘J` (`Ctrl+J` on other systems) from anywhere. From 1024px wide it opens beside the page; on a phone it is a drawer.

- **It knows where you are.** The chip at its top names the page and the item you picked: the profile line you clicked or tabbed to, the open letter, the open resume, the job, application, contact or reply you selected. Clear it with ×.
- **Its suggestions change with the page.** On Profile: *Tighten my summary*, *Review my whole profile*, *Add a role*; with a line picked, *Improve this item*. With a letter open: *Improve this letter* and *Make it shorter*. With a resume open: *Review against the JD*, *Improve this match*, *Weakest bullets?*, *Punchier top bullet*, *Mark as applied*. *Improve this match* compares the resume's gaps with your profile, proposes profile edits only for skills you can prove (your profile, your own words, or your own pages under your profile's links), names the real gaps plainly and offers a rebuild; Auto-accept never applies its profile edits. Jobs, Pipeline, Outreach and Inbox have their own. Or type anything.
- **Changes come back as cards.** Nothing is saved until you **Accept** a card, and every accept can be **Undone** on the card. A card that would add a fact that is not in your profile (or, in a letter, that the recommender did not witness) is **Blocked** with the reason and cannot be accepted. The assistant never sends email, submits an application or approves a document.
- **Auto-accept.** The **Auto-accept** switch at the top of the assistant (off until you turn it on; it is saved, so it stays on after a reload) lets Claude apply its safe changes without asking, like accept-edits in Claude Code. The badge "Auto-accept on" shows while it is on. Auto-accepted cards say **Auto-accepted** and keep their **Undo**; each answer shows "Applied N changes · **Undo all**". Removals and replaced lines, rebuilds, every card of an answer in which Claude read the web, blocked cards, listings and companies (one at a time), a second preferences change, cards that changed since, changes to a letter, document, profile line or notes you have unsaved edits to (in any open tab, checked when the change would apply), and anything past 20 changes in one answer or 100 in a day still ask, with "Needs your OK" and the reason. A rewrite of an approved letter or document can be auto-accepted: it becomes a draft again and the card says so. It never sends, submits or approves anything, and every auto-accepted change is in the audit log marked **Auto-accepted**.
- **Go to item** on a card opens what it is about, from any page: a profile line (Settings → Profile, outlined, its Edit focused), a resume and its line (Resumes, Edit text), a letter, a document, an application (Pipeline), a contact (Outreach), a job (Jobs, with Why this ranks open), your preferences, saved searches or the watchlist. After you accept an added line it goes to the new one; an accepted remove says **Removed**. If the item is gone, a note says so.
- Threads keep their history; start a new one with **+**. Up to 60 requests a day.

### Command palette

Press `⌘K` (`Ctrl+K` on other systems), or click "Search or jump…" in the topbar, from anywhere. Type to find:
- **Go to:** any stage, a Pipeline column, a Settings tab.
- **Actions:** start a search, open a generator, and so on. Actions press the same button you would press yourself, so "Send email…" and "Approve a letter…" only get the confirm ready; they never send or approve on their own.
- **Resumes, saved jobs and saved searches** by name.
- **"Search jobs for '<text>'"** runs a Jobs search for what you typed.

Use `↑` `↓` to move, `Enter` to open and `Esc` to close.

### Keyboard shortcuts

| Key | Action |
|---|---|
| `⌘K` / `Ctrl+K` | Command palette |
| `⌘J` / `Ctrl+J` | Open or close the assistant |
| `?` | Show the shortcuts |
| `/` | Focus the job-link field (Resumes) |
| `f` | Open the resume full screen; `←` `→` switch resumes, `Esc` closes |
| `c` | Copy the open document (Resumes → Documents) |
| `j` / `k` | Move between job cards (Jobs); `Enter` opens "Why this ranks" |
| `Space`, `←` `→`, `Enter`, `Esc` | Pick up, move, drop or cancel a card on the Pipeline board |
| `Esc` | Close the viewer, a dialog, a drawer, the tour or Activity |

Every control can be reached with `Tab`, has a name for screen readers, and announces its result. Animations switch off when your system asks for reduced motion.

### Tutorials

Help (title bar) → **Tutorials** lists hands-on tutorials by area, with how long each takes and whether it is new, in progress or done. In a tutorial you do each step yourself on the real screen: a card next to the control says what to do ("Click Search") and moves on when it has happened.

- **Show me** does the step for you. **Back**, **Skip step** and **Restart** are on the card; **×** or Esc closes it and keeps your place.
- **Alt+T** moves between the card and the control it points at.
- Steps that would send, approve, delete, build or ask Claude run on **demo data** (a "Tutorial · demo data" banner shows while they do, and demo items carry a Tutorial chip). Nothing from a tutorial is saved, sent or trained on, and the demo items disappear when it ends.
- Your progress is kept: after a reload the app offers to **Resume** an unfinished tutorial (close the offer to keep it for later). Every stage and Settings tab has **Learn this** for its own tutorial, and the first visit to a stage may suggest it once.
- ⌘K finds them too: type "tutorial".

Today every stage and Settings tab has its tutorials:
- **Getting started:** the Welcome tour, Meet your assistant (open it with ⌘J, read its context chip, ask, accept a card, undo it and turn on Auto-accept in the demo), the Command palette and Replay first-run setup.
- **Jobs & discovery:** Search and rank jobs; Save, dismiss and teach the ranking; Preferences from Jobs; Rank with Claude before results; Filter your results; Job portals and Also search on; From a job to a resume (Build resume and Build selected); Save this search; the Notifications bell.
- **Resumes & documents:** Tailor your first resume (Learn this on Resumes), Build from a job link, Describe the resume you want, Batch builds from a file, Missions, Activity and the result, The ATS score and gaps, Edit the resume text, The PDF viewer, Ask the assistant about a resume, Cover letter, answers and interview prep, Filter your missions, Auto-apply to a listing (a demo form on a fictional job site: no browser opens and Submit is a dry run), and Track applications on the board (Learn this on Pipeline).
- **Outreach, Inbox & Letters:** Outreach, Inbox, Recommendation letters and Improve a letter with the assistant.
- **Settings:** one per tab (Account, Profile, Connections, Job sources, Preferences, Saved searches, Learning, Privacy & data), plus Your links and resume (on a demo person and a demo resume; nothing is uploaded or saved) and Improve your profile with the assistant.

In them the risky steps are dry runs on demo data: builds, edits, assistant replies and drafts are demo ones (a demo assistant answers) (nothing is built, Claude is not called, an approval is only a demo), a confirmed send shows "Sent (tutorial: nothing was sent)", the Profile tutorial shows a demo profile instead of yours, Export gives a demo bundle that is not saved, and Connect, Rebuild all and Delete everything stay "(tutorial: disabled)". Anything you had typed but not saved (a draft, a form) is put back when the tutorial ends. When a tutorial finishes, its demo result stays on screen until you press **Done**.

### Notifications

The bell shows new matches from your saved searches ("Notifications, 2 unread"). It opens a panel grouped Today, Yesterday and Earlier with the top listing of each run. **Open in Jobs** shows that run's results with the new listings marked "New"; **Mark read** and **Mark all read** clear them. With no notifications, the panel's **Save a search** button takes you to Jobs ready to save one. Notifications never take focus and are never sent outside the app.

## Jobs

Find roles and rank them against your profile.

1. **Search.** Type what you are looking for ("senior frontend react") and, optionally, a location, then press Search. The tool asks the portals switched on in Settings → Job sources plus the company boards on your watchlist. Only your search words are sent.
2. **Read the feed.** Each card shows a 0-100 match score, the title, company and portal ("via Remote OK"), the skills you match, and a one-line reason. **Why this ranks** opens the full explanation: each of the eight factors (skill coverage, must-haves, seniority, title, location, recency, company preference, source), the skills matched, the gaps (named as "not added to your resume") and any penalty.
3. **Give feedback.** **Save** keeps a listing in Saved; **Dismiss** hides it from later searches (Undo brings it back; "Show dismissed" lists them). **More like this** and **Less like this** do the same as Save and Dismiss. All of it teaches the learning loop (see [Learning](#learning)).
4. **Build.** **Build** on a card makes a tailored resume from that listing; tick several cards to build them together. Builds appear in Resumes and in Activity.
5. **Filter the results.** Under the search bar: **Posted**, **Work mode**, **Salary at least** with **Only with salary**, and **More filters** (employment type, seniority, visa sponsorship, words a listing must mention or must not mention, sources, and **Save as my preferences**). A change re-filters the listings already found at once, without searching the portals again. Each active filter is a chip with how many listings it hides ("Posted: past week · 3 hidden"); × turns it off for this search (a saved one stays saved), **Clear all** turns them all off.
6. **Hidden by your filters.** Listings that break a filter are hidden behind "N hidden", each with its reason. With **Where you can work** set (or inferred from your locations), a listing that clearly hires only elsewhere is hidden as "Only US"; an unclear one stays with a **Check eligibility** chip that quotes the listing's words.
7. **Preferences in place.** **Preferences** opens your filters and weights in a drawer. Save re-runs the same search and says what changed ("3 now hidden, 2 moved up"). Unsaved edits are kept if you close the drawer ("Preferences · unsaved changes").
8. **Claude ranking before results.** When it is on (the default once you connect Claude; Preferences → "Rank results with Claude before showing them"), a search first shows "Ranking with Claude…" with what it ranks and a bar up to 20 s, then the results in Claude's order, each with "Reranked by Claude" and a reason. **Show without Claude** shows the match-score order at once; **Use match-score order** switches back and forth. If Claude takes longer than 20 s, its answer can't be used, or the daily limit is reached, the match-score order shows at once with a note saying why. Only the listings' text and a profile summary without your name or contacts are sent; saved rankings are reused for free.
9. **Search words.** "quotes" match an exact phrase, -word leaves listings with that word out, and OR between words matches either. Title words are matched with their usual variants ("front-end", "UI engineer"). When nothing matches, **Did you mean** offers a corrected search or a filter to clear.
10. **Load more results** at the end of the list fetches the next page from the portals that have more; the line beside it counts "N shown · M hidden by your filters" across every page.
11. **Also search on.** Below the search bar, links to portals that are not fetched (LinkedIn, Indeed and others) open their own search with your query filled in.
12. **Save this search** keeps the query and runs it on a schedule (see [Saved searches](#saved-searches)).

Above 100 results, the feed shows 50 at a time with Show more.

## Resumes

Turn a job into a tailored PDF and everything that goes with it.

### Build a resume

The command bar at the top takes any of these:
- **A job link** (Greenhouse, Lever, Ashby or any careers page): paste it and press `Enter`. The page is fetched and checked; if it can't be read, the link stays in the field with the error and **Paste JD instead**.
- **Paste JD:** paste the job description text and name the job.
- **Describe resume:** no job description? Describe what you want ("platform roles, emphasize Rust, Go and Docker, 1 page"). It only picks and orders what is in your profile; the mission is tagged "from brief".
- **Attach .txt:** a file of job links separated by commas or new lines (`#` lines are comments, up to 100 links). You get a checklist with **Process all** or **Process selected**.

Two builds run at once and the rest wait their turn. Each build tries several headline and summary combinations, compiles them, verifies the keyword match from the PDF text itself, and keeps the best. With Claude connected, the summary is also rewritten for the job: it opens with the job's title, then uses what fits the description from your summary, your bullets and your listed skills. Each sentence must come from one of those places as you wrote it, so nothing new is claimed; otherwise your own summary is printed. A summary you fixed or edited for a resume is never rewritten. Then the finished PDF is read back and everything that should be on it is looked for: if your name, phone or email is missing or garbled the build fails and your last PDF is kept; anything else missing or out of order is listed above the preview; and a PDF that couldn't be read shows **Not verified**. You can follow every step in Activity.

### Missions

Each built resume is a mission card with its ATS score.

**Find a mission.** Above the list: a search over the company, role and job title; the stages with their counts (**All**, Generated, Applied, Interview, Offer, Rejected; press one to show only it, more to add them) and **Show archived (N)** (archived missions are hidden until you ask); and, under the count, the sort menu (**Newest**, Oldest, Match %, Company A–Z), a date filter (**Past week** or **Past month**: when the mission reached its stage) and **Compact list** (one short card per mission; the open one keeps its notes and actions). Active filters show as chips you can remove, with **Clear filters**. The filter is kept in the address (`#resumes?stage=interview`) and in this browser, so a reload or a bookmark keeps it. Intel's stage rows are quick filters too. The list scrolls on its own (50 cards at a time, **Show 50 more**); ↑ and ↓ on a card's title move through it. On a phone the stages are behind **Filters (N)**. Ask the assistant "Show my interviews" or "Show applied this week" to set it for you.

Open one to see:
- **ATS score:** the job's full name under the heading, keyword match against the job, coverage of what your profile can claim, the PDF-verified match, matched keywords and gaps.
- **Skill confidence:** how strongly each job skill is shown (a bullet with a result is strong, a project line is medium, the skills list alone is weak) and the re-eval rounds that improved it.
- **Preview:** the PDF, with Download, New tab and full screen (`f`).
- **Edit:** click a line of the resume to change it **for this resume only** or **everywhere** (your profile), or hide a bullet on this resume. It rebuilds automatically.
- **Ask the assistant:** the open resume is the assistant's context. Open it (**Assistant** or `⌘J`) to ask about this resume or request changes; line edits come back as cards that change this resume only (it rebuilds). Cards that would add links, skills, names or numbers that are not in your profile are shown as blocked.
- **Intel:** pipeline counts and the skills most often missing across your job descriptions.
- **Rebuild:** in the preview header (in **More** on a narrow screen) builds the open resume again from your current profile; your edits on that resume, its status and notes are kept. After a profile change (a re-import, a new role) or a change of your Resume defaults, out-of-date resumes show **Profile changed**, the open one a notice with **Rebuild**, and **Rebuild all stale (N)** above Missions rebuilds them one at a time (with **Cancel**); it rebuilds every stale resume, and says how many of them the filters hide (**Rebuild all stale (3 · 1 hidden)**).
- **Build options:** the sliders button next to Rebuild sets this resume's own page limit (1 page, 2 pages or **Fit content**), headline and sections; saving rebuilds it. The header says **Uses your defaults** or, for example, **Custom: 1 page**. A page limit only leaves out whole lower-relevance bullets and projects, never shortened text: the preview says what was left out (**Fit to 1 page: 4 lower-relevance bullets left out**) and lists them. The new-resume form has the same sections under **Options**.

### Generate a cover letter, answers or interview prep

On an open mission, **Generate** offers:
- **Cover letter**
- **Application answers:** paste the application's questions, one per line.
- **Interview prep:** likely questions for each must-have, with your evidence, and the gaps to prepare for.

Press **Generate draft**. The panel shows each step (Selecting evidence, Polishing, Checking facts) and the elapsed time, with Cancel; closing the panel does not cancel it. The draft lists what it covers and what it left out because your profile does not have it.
- **Polish with Claude** is off by default and says what it would send (the draft and the job description, never your contact details). With it off, nothing leaves your computer.
- The document is a **DRAFT** until you press **Approve**, which approves exactly the version on screen. The cover letter's PDF is watermarked DRAFT until then.
- **Edit** the text freely; an edit that adds facts not in your profile is refused and the stored text stays as it was.
- **Regenerate** asks first if the text was approved or edited by hand ("Keep this text" or "Replace with a new draft").
- Nothing is ever sent from here.
- **Copy** in the panel's footer copies the text as plain text (it says "not approved yet" for a draft). It is hidden while you edit.

### Find and copy your documents

Everything Bullmastiff wrote for you is in one place: **Resumes → Documents** (the `Missions | Documents` switch next to the heading, or `#/resumes/documents`). It lists cover letters, application answers and interview prep, recommendation letters, and outreach emails (drafts and sent ones), each with its type, job and company, status (Draft, In review, Approved, Sent or Not sent) and when it last changed.
- **Search** looks in the title, the job, the company, the person and the text. **Type**, **Status** and **Sort** narrow and order the list; **Group by job** puts each job's documents together.
- **Open** a document to read it in full. Below 960 px wide it opens in a panel; `Esc` closes it.
- **Copy** (or `c`) puts clean plain text on your clipboard: no DRAFT mark, no labels. A draft still says so: "Copied draft (not approved yet)", or "not sent yet" for an email. Emails have a separate **Copy subject**. **Copy as rich text** keeps paragraphs and bullet lists for an email or a document, where your browser supports it.
- **Open in Generator, Letters or Outreach** takes you to the exact item. **Review and approve** opens it where you approve it and puts focus on Approve: nothing is approved until you confirm there.
- **Download PDF** (cover letters, letters with a PDF) and **Save as .txt** save a file on this computer.
- Copy is also in the generator panel, the Letters editor and Outreach (body and subject). Copying never sends anything and nothing leaves your computer.
- The tutorial **Find and copy your documents** (Help → Tutorials) walks through it on demo documents.

### Auto-apply to a listing

Each mission card and the open mission's header have an **Apply** menu:
- **Auto-apply on Greenhouse / Lever / Ashby / Workable**, or **on this site** for another company's careers page. When it can't, the item says why ("needs a job link", "not available for this site", "Brave isn't installed", "already sent on <date>", "another application is in progress").
- **Open listing** opens the job page in your usual browser.
- **Copy application details** works for any site: your name, email, phone, location, links, current role, the resume, an approved cover letter and approved answers, each with **Copy**, plus **Copy all**. Drafts are not offered ("approve it in Generate first"). Below them, the mission's auto-apply history with its confirmation screenshots.

**What happens.** Auto-apply opens the listing in a visible Brave window with its own profile (never your main Brave profile) and fills the form while the card shows each step, the elapsed time and **Cancel**. Then the card lists every field with its value and where it came from:
- **Profile** (name, email, phone, location, links, current role), **Resume** (the mission's tailored PDF), **Approved cover letter**, **Approved answer**, **Preferences** (Settings → Preferences → Application answers: work authorisation, sponsorship, notice period, salary expectation, and your self-identification choices).
- **Draft answer: review it:** a draft from your profile, filled so you can see it; press **Use this answer** or **Edit** it.
- **Needs you:** a question only you can answer (notice period, "Do you have 5+ years of …?", a consent box). **Edit** it right in the card; for the eligibility and pay questions, tick **Save for next time in Preferences**. Self-identification questions get one click: **Decline to self-identify**.

**Finding the form.** When the link opens a job description instead of a form, auto-apply looks for the way there, as you would: it presses **Apply**, picks **Apply manually** over importing a profile, continues as a guest, or opens the job board's form that the page embeds or links to. When it isn't obvious which button leads on, the connected Claude picks one and says why; it sees the page's text and buttons, nothing about you. The card then says "Found the form in 2 steps", with the steps in its tip. It never presses anything that sends, signs in, agrees, pays or applies with another service, and it follows links only to the employer's own site or one of the four job boards. It does this only before anything is filled in.

On the form it also opens closed sections, reads the choices of custom dropdowns, and fills text boxes, radio buttons and switches that a site built itself.

**Submit.** The footer asks "Submit this application to <Company> on <ATS>?" with **Cancel** and **Submit application to <Company>**. Nothing is sent until you press it, and it stays unavailable while a field still needs you (pressing it takes you to that field). Before it clicks, the app checks the form again: if you changed a value in Brave, the card shows it and asks you to press Submit again. If the site asks for changes (an invalid phone, say), they show on their fields; fix them and Submit again (at least 10 seconds later). On success the card shows "Application sent to <Company>", a screenshot of the confirmation page, and the mission is marked **Applied**.

**CAPTCHAs are yours to complete.** Bullmastiff never solves them. When the form has a CAPTCHA box, auto-apply fills in everything else first; the card says **This form has a CAPTCHA**, and Submit unlocks when you have completed it. When a check covers the page, the browser comes to the front and auto-apply carries on by itself once you're done. If a check waits more than a few seconds, the Mac app sends a notification.

**Handed to you.** CAPTCHAs in front of the page, sign-ins, verification codes, bot checks, a part of the form the app doesn't recognise, or a page outside the job site stop the filling: Brave comes to the front with a message, and **Continue** re-checks when you are done (after a CAPTCHA or bot check you rarely need it). If you send the form yourself in Brave, the card says "You sent it in Brave" and asks **Mark as Applied?** (**Not now** leaves the status as it is).

**Never twice by accident.** After the app pressed Submit for a mission (even when no confirmation came back), or after you sent it in Brave, starting auto-apply again first warns "You may have already applied to <Company> on <date>." and starts only on **Apply again anyway**.

**What it never does:** submit without your click, solve or get around a CAPTCHA or bot check, sign in for you, pick an answer to a qualification or yes/no question for you, guess self-identification, invent anything (every free-text answer is checked against your profile), send data to any site but the one with the form, or apply to more than one listing at a time. Closing the card (× or Esc) doesn't stop it: the **Activity** dock shows an Auto-apply row with its state, elapsed time and Cancel, and reopens the card.

## Pipeline

A board of every application that isn't archived: **Generated → Applied → Interview → Offer → Rejected**. Each card shows the title, company, ATS score and age, how many emails belong to it, and the next interview date or last date found in those emails.

**Open a card** by clicking it, with `Enter` when it is focused, or with its **Details** button. The dialog shows its facts, the dates from emails (each with the sentence it came from), every email with **Open in Gmail**, contacts, documents, notes and history. The emails button on a card goes straight to its emails.

Dates are read by rules when Gmail is checked, and shown in the email's own time zone. A date that could be read two ways (03/04) is left out, so check the email before you rely on one.

Move a card by dragging it, with the keyboard (focus it, `Space` to pick up, `←` `→` to move, `Enter` to drop, `Esc` to cancel), or with its **Move to…** menu. The move is announced and can be undone from the toast. Moving to Applied, Interview, Offer or Rejected also records feedback for the learning loop; Undo withdraws it.

## Outreach

Email the people connected to an application, with your tailored resume attached.

1. **Connect Gmail** in Settings → Connections with an app password (it is stored in your system keychain, never in the database).
2. **Add contacts** to an application.
3. **Draft.** The draft is built from evidence in your profile that matches the job. **Polish** (optional, needs `ANTHROPIC_API_KEY`) rewords it; a polish that adds facts is rejected.
4. **Send.** Press Send, then confirm on the named confirm row that appears ("Send to <name>"). The tailored PDF is attached. There is no one-click resend, and a daily cap (20 by default) limits sends.
5. **Follow-ups due** lists sent emails with no reply after the follow-up delay (5 days by default), each with **Draft follow-up**.

Every send is written to the audit log (what and when, never the message or the address).

## Inbox

The inbox checks Gmail every 5 minutes for replies from your contacts only, or now with **Check inbox now**. Each reply gets a sentiment label with the words that decided it. An interview request moves the application to Interview; a rejection is only flagged, so you decide. The sidebar badge counts unread replies.

## Letters

Letters of recommendation, drafted for your recommender to review and sign.

1. **Add a recommender:** name, email, title, organisation, how they know you and since when.
2. **Pick the evidence:** tick the profile bullets they actually witnessed and add your own notes.
3. **Generate** the letter. It uses only what you ticked and wrote.
4. The PDF says **DRAFT** until you confirm the recommender approved the exact text.
5. **Send for review** emails the draft to them through Gmail, after a confirm.
6. **Improve it with the assistant:** with a letter open, open the assistant (**Assistant** or `⌘J`) and press **Improve this letter** (or **Make it shorter**, or ask in your own words). The rewrite comes back as a card showing what is removed (struck through) and added (underlined). A rewrite that adds something the recommender did not witness (a new number, skill, employer or title) is **Blocked**, with the reason, and cannot be accepted. Accepting makes the letter a draft again: mark it approved once your recommender has seen the new version. **Undo** on the card puts the text back. While the letter has unsaved edits the card waits: save them first.

## Settings

### Account

Your name and email, kept on this computer and used as your default identity in emails and letters.

### Profile

**Your links and resume** comes first: the same link fields as the first run with **Save links**, and **Import from resume** (upload, review the entries with their source lines, **Add to profile** with Undo). Your stored resumes are listed with **Review again** and **Remove**.

Edit your master profile (`data/profile.toml`) in place: headlines, summaries, skills and every bullet. **Add headline**, **Add summary** and **Add skills group** (a category and its skills, separated by commas) sit under their sections, and every headline, summary and skills group has **Delete** (press it, then confirm); your profile keeps at least one headline (every resume prints one under your name), so the last headline can only be edited. The last summary can be deleted: your resumes are then built without a Summary section until you add one. **Add role**, **Add project** and **Add education entry** open a form (title, company, location, start and end, or tick **Present**; an optional first bullet); each role, project and education entry has **Edit**, **Move up**, **Move down** and **Delete**, and a project has **Add bullet**. Deleting a role or a project moves the per-resume edits of the ones after it along, and the last one may go (resumes still build). Pin a bullet, raise its priority, reorder, add, delete, and **Undo last change**. Comments and formatting in the file are kept; every change is backed up in `data/profile.backups/` and written to the audit log. Resumes built before an edit show as stale in Resumes: **Rebuild stale resumes in Resumes** opens it, where **Rebuild all stale** rebuilds them.

**With the assistant:** click or tab to any headline, summary, skill group or bullet (it gets an accent bar) and open the assistant: **Improve this item** rewrites that line using only facts already in your profile. **Tighten my summary**, **Review my whole profile** (what to improve first, by priority, each with **Go to item**) and **Add a role** work from anywhere on the tab. It can also change your name, location, email and phone: write the new address or number in your message ("my new number is …"). An email or phone you did not type is blocked, and such a change always waits for your **Accept**, even with Auto-accept on. Accepted changes are one backed-up edit: **Undo** on the card or **Undo last change** reverts them. Suggestions that add facts not in your profile are blocked.

### Resume defaults

How every resume without its own build options is built: the **page limit** (your profile's, 1 page, 2 pages or **Fit content**), the **headline** and **summary** (picked for each job, or a fixed one of yours), the **sections** to include (only the ones your profile has; at least one of Experience, Projects, Skills or Education stays on, so the last one's switch is disabled), and which **contact links** print. **Save defaults** marks the resumes built before as out of date (Rebuild them in Resumes); **Reset to defaults** makes everything automatic again. There is no keyword-target setting: the engine has none.

### Connections

- **Claude:** connect your Claude subscription (it uses your signed-in Claude Code CLI; if it isn't signed in, run `claude auth login` and press Check again), or set `ANTHROPIC_API_KEY` before `resume serve`. Disconnect at any time.
- **Gmail:** the one place to connect or remove Gmail, set the daily cap and follow-up days.

### Job sources

The catalogue of 129 job portals, grouped by category, with search and filters. Each portal shows how it is used:
- **Feed:** fetched with your search words (Remotive, Arbeitnow, HN "Who is hiring?", Remote OK, We Work Remotely, Himalayas, Python.org), with each feed's last fetch.
- **Search link:** never fetched; appears under "Also search on" in Jobs.
- **Link only:** the home page.

Switch portals on or off; the defaults follow your preferences and profile. Below the catalogue, the **company watchlist** lists Greenhouse, Lever or Ashby boards to search directly.

### Preferences

- **Hard filters:** remote or on-site, locations, **Where you can work** (countries or regions; empty shows "Inferred from your locations: …") with **Hide jobs I can't apply to**, date posted, work mode, employment type, seniority, excluded title words and companies, words a listing must or must not mention, salary floor and **Only listings that state a salary**, visa sponsorship, and sources. A listing that breaks one is hidden with its reason; one that does not say (no date, no salary, no work mode) is never hidden for it, except for visa sponsorship, which asks for a mention.
- **Ranking weights:** how much each of the eight factors counts.
- **Claude ranking:** on by default for a new user once Claude is connected; an existing user with it off is offered it once in Jobs. The panel says what is sent (the top listings and a profile summary with your name, employers, contacts and links removed), how many listings (top N), the daily limit and today's usage.

### Saved searches

Each saved search shows its schedule (every 1 hour to 7 days), next run, last result, any failing source with its backoff, and the minimum score that triggers a notification. **Run now** runs it with elapsed time and Cancel; **Runs on its own** pauses or resumes the schedule; **Edit** and **Delete** (with an inline confirm). Runs happen while `resume serve` is running.

### Learning

"Learning from your feedback" shows your labelled events towards the 30 needed, the last decision (the learned model's and your weights' accuracy on recent feedback, and when), and:
- **Use learned ranking:** on by default. The learned model is used only when it beats your own weights by a clear margin; otherwise your weights stay in use. Results say "Learned ranking" or "Your weights".
- **Retrain now** with elapsed time, Cancel and Retry. It also retrains every night at 03:00.

### Privacy & data

- **Export my data** downloads one `.zip` with your profile, applications, letters, chats, settings, uploaded resumes, saved job descriptions and PDFs. Found jobs are left out (the app finds them again), and so are secrets (API keys, passwords). It shows progress and has Cancel and Retry.
- **Import data** reads that file, here or on another computer. You first see what is in it next to what you have now. **Replace my data** then replaces everything; nothing is merged. What you had is saved first in `backups/` in your data folder as `bullmastiff-before-import.zip`: import that file to go back. If anything fails, nothing changes. On another computer, connect Gmail and AI again.
- **Delete everything** opens a dialog: type `delete everything` to enable the button. A backup is made first (in `data/backups/<time>/`) and its folder is shown; if the backup fails, nothing is deleted. Then every table is cleared, the resumes you uploaded, the auto-apply Brave profile and the confirmation screenshots are removed (they are not kept in the backup; a running auto-apply is cancelled first), and **Set up again** returns you to first-run setup. Your profile file and built PDFs stay on disk.
- **System check:** the same report as `resume doctor`: folders, database, tools, PDF text, keychain, browser, AI provider and Gmail, each with a text status (OK, Warning, Problem) and a fix. **Copy report** copies it with no addresses, keys or tokens. **Run deep check** also builds a sample PDF.
- **Audit log:** what the app did on your behalf (sends, approvals, auto-apply submissions, profile edits, imports, exports, deletes), newest first, with a Show filter and Load more.

## From the terminal (CLI)

Every command accepts `--profile <file>` and `--lexicon <file>`.

```sh
resume tailor --jd jobs/stripe.txt --job "Stripe Senior Frontend Engineer"   # build a tailored PDF
resume analyze --jd jobs/stripe.txt                                           # keywords and coverage only
resume brief --job "Platform Engineer" --text "platform roles, emphasize Rust, Go and Docker"
resume from-url --url https://boards.greenhouse.io/acme/jobs/123              # fetch, evaluate, build
resume batch --file links.txt --dry-run                                       # what would be built
resume batch --file links.txt --parallel 2                                    # build all, summary table
resume clean-jd --jd jobs/stripe.txt                                          # what cleaning would change (dry run)
resume clean-jd --jd jobs/stripe.txt --write                                  # clean it; the original goes to jobs/.raw/
resume cover-letter --jd jobs/stripe.txt --job "Stripe Senior Frontend Engineer" --company Stripe
resume answers --jd jobs/stripe.txt --job "Stripe Senior Frontend Engineer" --questions questions.txt
resume interview-prep --jd jobs/stripe.txt --job "Stripe Senior Frontend Engineer" --json
resume import data --dry-run                                                  # what an import would do
resume doctor --json                                                          # check this install (exits 1 on a problem)
resume migrate-data --from ~/old-checkout --to ~/new-data --dry-run           # what a copy would do
resume serve --port 7878 --open
resume mcp
```

Every intake (a link, a pasted JD, `from-url`, `batch`, the MCP tool) cleans the JD first: page chrome ("Share on:", "Apply now", cookie banners), repeats and a trailing location block go, bullets become "- ", and the original is kept in `jobs/.raw/`. The keyword analysis reads the role, responsibilities and requirements in full and the company's own introduction at half weight, and leaves out benefits, pay, location and EEO/privacy text. Saved JDs are never rewritten on their own; `clean-jd --write` does it on request.

`tailor`, `brief`, `from-url` and `batch` take `--headline`, `--max-pages` and `--out`; `tailor` also takes `--engine pdflatex|xelatex`. The generators print the DRAFT to stdout and the gaps to stderr; `--polish` rewords with `ANTHROPIC_API_KEY` and is fact-guarded. `RESUME_DEBUG=1` prints every bullet's relevance score.

## With Claude Code (MCP)

`resume mcp` lets Claude Code or Claude Desktop use the tool. Register it once (with the absolute path of your build):

```sh
claude mcp add resume -- /absolute/path/to/resume/target/release/resume mcp
claude mcp list        # "resume" should be listed as connected
```

Then ask Claude, for example, "search jobs for senior frontend react and rank them" or "tailor my resume to this JD and draft a cover letter". The tools:

| Tool | What it does |
|---|---|
| `search_jobs` | Searches the portals switched on in the HUD and your watchlist, ranks against your profile and preferences, and saves the search like the HUD. |
| `rank_jobs` | Ranks a saved search or listings you pass in, with the 0-100 fit and why. |
| `tailor_resume` | Builds the tailored PDF from a JD or a link, exactly like the HUD, and records the application. |
| `list_applications` | Lists your applications, optionally by status. |
| `draft_cover_letter` | Drafts a cover letter as a DRAFT; review and approve it in the HUD. |

Nothing over MCP can send email, approve a document, edit your profile or delete anything. Its builds and drafts use the same data and show up in the HUD.

## Privacy at a glance

- Everything is stored on your computer: `data/`, `output/`, `jobs/`.
- Job searches send only your search words; a build from a link fetches that page.
- Claude is used only when you connect it and then only when you ask (the assistant, polish) or switch it on (rerank). The scheduler never calls Claude.
- Email is sent only through your Gmail, only after a named confirm, and within the daily cap.
- Auto-apply sends your details only to the listing's own job site, through the visible Brave window, and only when you press Submit.
- You can export everything, delete everything (with a backup first), and see what was done in the audit log.

## Troubleshooting

| Problem | What to do |
|---|---|
| "Enter your name and email first" | Finish the welcome screen or Settings → Account. |
| A job link fails | Use **Paste JD instead** and paste the description text. |
| The PDF won't build | Install `tectonic` and `poppler` (`brew install tectonic poppler`). |
| Claude won't connect | Install Claude Code, run `claude auth login`, then press Check again in Settings → Connections. If you keep several Claude Code profiles with `CLAUDE_CONFIG_DIR`, the Mac app uses the default one: run `env -u CLAUDE_CONFIG_DIR claude auth login`. |
| macOS says Bullmastiff "was prevented from modifying apps" | The auto-apply browser was updating itself. If its window opened, you can ignore this. If not, open System Settings → Privacy & Security → **App Management**, turn on **Bullmastiff** (or your terminal app, if you started it there), then quit and reopen Bullmastiff. The same steps are under **Test: open a window**. |
| A portal shows an error | It is retried later with a growing delay; the other portals still answer. |
| After going back to an older version, nothing is filtered | Going back resets your preferences: the newer version saved fields (where you can work, date posted, keywords and others) that an older one cannot read, so it uses its defaults and Settings → Preferences says "Defaults: nothing is filtered yet". Set your filters again there and press Save; that replaces the newer values. |
| Something doesn't work and you don't know why | Run `resume doctor` (or Settings → Privacy & data → System check). Each problem has a fix line. |
| The server refuses to start after an upgrade | Read the message: it names the file or type that could not be imported. `resume import data --dry-run` shows the full report without writing anything. |
