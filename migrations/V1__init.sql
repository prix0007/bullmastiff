-- V1: everything the app persists today (JSON files under data/), plus the tables the
-- matching and learning phases need. Nested structures that are only ever read and written
-- whole (reports, chat messages, overrides, listings) are JSON text columns.
-- Times are milliseconds since the Unix epoch.

-- ---------------------------------------------------------------- applications (tracker.json)

CREATE TABLE applications (
    id               TEXT PRIMARY KEY,
    job              TEXT NOT NULL,
    slug             TEXT NOT NULL,
    status           TEXT NOT NULL CHECK (status IN ('generated', 'applied', 'interview', 'offer', 'rejected', 'archived')),
    notes            TEXT NOT NULL DEFAULT '',
    created_ms       INTEGER NOT NULL,
    updated_ms       INTEGER NOT NULL,
    builds           INTEGER NOT NULL DEFAULT 0,
    downloads        INTEGER NOT NULL DEFAULT 0,
    last_download_ms INTEGER,
    jd_file          TEXT NOT NULL,
    pdf              TEXT NOT NULL,
    tex              TEXT NOT NULL,
    -- Copied out of the report so lists and stats can sort and filter without parsing JSON.
    match_pct        REAL NOT NULL DEFAULT 0,
    report_json      TEXT NOT NULL CHECK (json_valid(report_json))
);
CREATE INDEX applications_by_recency ON applications (updated_ms DESC, created_ms DESC);
CREATE INDEX applications_by_status ON applications (status);

CREATE TABLE application_events (
    app_id TEXT NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
    seq    INTEGER NOT NULL,
    at_ms  INTEGER NOT NULL,
    kind   TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (app_id, seq)
);

-- ---------------------------------------------------------------- account.json, settings.json, mail.json

-- The local user (single row).
CREATE TABLE account (
    id        INTEGER PRIMARY KEY CHECK (id = 1),
    name      TEXT NOT NULL,
    email     TEXT NOT NULL,
    tour_done INTEGER NOT NULL DEFAULT 0
);

-- Key/value settings; values are JSON (chat_provider, mail, watchlist, outreach cursor ...).
CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL CHECK (json_valid(value)),
    updated_ms INTEGER NOT NULL
);

-- ---------------------------------------------------------------- outreach.json
-- Contacts, emails and replies carry app_id/contact_id without foreign keys on purpose: today
-- they outlive the application and the contact, and the send log counts toward the daily cap.

CREATE TABLE contacts (
    id       TEXT PRIMARY KEY,
    app_id   TEXT NOT NULL,
    name     TEXT NOT NULL,
    -- NOCASE: one contact per address per application, however it is capitalised.
    email    TEXT NOT NULL COLLATE NOCASE,
    role     TEXT NOT NULL DEFAULT '',
    added_ms INTEGER NOT NULL,
    UNIQUE (app_id, email)
);
CREATE INDEX contacts_by_email ON contacts (email);

CREATE TABLE emails (
    id          TEXT PRIMARY KEY,
    app_id      TEXT NOT NULL,
    contact_id  TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('initial', 'follow_up')),
    subject     TEXT NOT NULL,
    body        TEXT NOT NULL,
    attach_pdf  INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL CHECK (status IN ('draft', 'sent', 'failed')),
    created_ms  INTEGER NOT NULL,
    sent_ms     INTEGER,
    message_id  TEXT,
    in_reply_to TEXT,
    error       TEXT,
    polished    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX emails_by_app ON emails (app_id);
CREATE INDEX emails_by_contact ON emails (contact_id);
CREATE INDEX emails_by_message_id ON emails (message_id);
CREATE INDEX emails_by_status_sent ON emails (status, sent_ms);

CREATE TABLE replies (
    id             TEXT PRIMARY KEY,
    app_id         TEXT NOT NULL,
    contact_id     TEXT NOT NULL,
    from_addr      TEXT NOT NULL,
    subject        TEXT NOT NULL,
    snippet        TEXT NOT NULL,
    message_id     TEXT NOT NULL UNIQUE,
    received_ms    INTEGER NOT NULL,
    sentiment_json TEXT NOT NULL CHECK (json_valid(sentiment_json)),
    seen           INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX replies_by_received ON replies (received_ms DESC);
CREATE INDEX replies_by_contact ON replies (contact_id);

-- Other emails sent through the same account (letters for review); they count toward the cap.
CREATE TABLE external_sends (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms INTEGER NOT NULL
);
CREATE INDEX external_sends_by_time ON external_sends (at_ms);

-- ---------------------------------------------------------------- lor.json

CREATE TABLE recommenders (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    title         TEXT NOT NULL,
    org           TEXT NOT NULL,
    email         TEXT NOT NULL,
    relationship  TEXT NOT NULL,
    known_since   TEXT NOT NULL,
    notes         TEXT NOT NULL DEFAULT '',
    evidence_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence_json))
);

-- app_id has no foreign key: a letter outlives the application it was written for (as today).
CREATE TABLE letters (
    id                 TEXT PRIMARY KEY,
    recommender_id     TEXT NOT NULL REFERENCES recommenders (id) ON DELETE CASCADE,
    app_id             TEXT,
    addressee          TEXT NOT NULL,
    body               TEXT NOT NULL,
    status             TEXT NOT NULL CHECK (status IN ('draft', 'sent_for_review', 'approved')),
    created_ms         INTEGER NOT NULL,
    updated_ms         INTEGER NOT NULL,
    sent_for_review_ms INTEGER,
    approved_ms        INTEGER,
    polished           INTEGER NOT NULL DEFAULT 0,
    pdf                TEXT
);
CREATE INDEX letters_by_recommender ON letters (recommender_id);
CREATE INDEX letters_by_app ON letters (app_id);

-- ---------------------------------------------------------------- data/chats/<app>.json

CREATE TABLE chat_threads (
    app_id        TEXT PRIMARY KEY REFERENCES applications (id) ON DELETE CASCADE,
    message_count INTEGER NOT NULL,
    messages_json TEXT NOT NULL CHECK (json_valid(messages_json)),
    updated_ms    INTEGER NOT NULL
);

-- ---------------------------------------------------------------- data/overrides/<slug>.json, profile.backups/

-- Keyed by the job slug (not an application id): overrides follow the job name, as today.
CREATE TABLE overrides (
    job_slug   TEXT PRIMARY KEY,
    data_json  TEXT NOT NULL CHECK (json_valid(data_json)),
    updated_ms INTEGER NOT NULL
);

-- Metadata for profile.toml backups (the backup files stay on disk); the overrides snapshot
-- lets Undo restore per-resume overrides together with the profile.
CREATE TABLE profile_backups (
    name                    TEXT PRIMARY KEY,
    created_ms              INTEGER NOT NULL,
    overrides_snapshot_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(overrides_snapshot_json))
);
CREATE INDEX profile_backups_by_time ON profile_backups (created_ms DESC);

-- ---------------------------------------------------------------- job_search.json (watchlist lives in settings)

CREATE TABLE job_shortlist (
    seq          INTEGER PRIMARY KEY AUTOINCREMENT,
    id           TEXT NOT NULL UNIQUE,
    url          TEXT NOT NULL,
    listing_json TEXT NOT NULL CHECK (json_valid(listing_json)),
    added_ms     INTEGER NOT NULL
);

-- ---------------------------------------------------------------- later phases: matching and learning

CREATE TABLE search_runs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    query_json   TEXT NOT NULL CHECK (json_valid(query_json)),
    started_ms   INTEGER NOT NULL,
    finished_ms  INTEGER,
    result_count INTEGER NOT NULL DEFAULT 0,
    errors_json  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(errors_json))
);
CREATE INDEX search_runs_by_time ON search_runs (started_ms DESC);

CREATE TABLE jobs (
    id            TEXT PRIMARY KEY,
    url           TEXT NOT NULL UNIQUE,
    title         TEXT NOT NULL,
    company       TEXT NOT NULL,
    location      TEXT NOT NULL DEFAULT '',
    remote        INTEGER NOT NULL DEFAULT 0,
    source        TEXT NOT NULL,
    posted        TEXT,
    description   TEXT NOT NULL DEFAULT '',
    tags_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(tags_json)),
    -- company/title/location, normalised: the second dedup key after the URL.
    dedup_key     TEXT NOT NULL,
    first_seen_ms INTEGER NOT NULL,
    last_seen_ms  INTEGER NOT NULL
);
CREATE INDEX jobs_by_dedup_key ON jobs (dedup_key);
CREATE INDEX jobs_by_last_seen ON jobs (last_seen_ms DESC);

CREATE TABLE job_matches (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id           TEXT NOT NULL REFERENCES jobs (id) ON DELETE CASCADE,
    search_run_id    INTEGER REFERENCES search_runs (id) ON DELETE SET NULL,
    score            REAL NOT NULL,
    features_json    TEXT NOT NULL CHECK (json_valid(features_json)),
    explanation_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(explanation_json)),
    scored_ms        INTEGER NOT NULL
);
CREATE INDEX job_matches_by_job ON job_matches (job_id, scored_ms DESC);
CREATE INDEX job_matches_by_run ON job_matches (search_run_id);

-- Training data for the learned ranker: kept when the job goes (job_id is unlinked).
CREATE TABLE feedback_events (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id        TEXT REFERENCES jobs (id) ON DELETE SET NULL,
    app_id        TEXT,
    kind          TEXT NOT NULL CHECK (kind IN ('save', 'dismiss', 'build', 'apply', 'interview', 'offer', 'reject')),
    features_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(features_json)),
    at_ms         INTEGER NOT NULL
);
CREATE INDEX feedback_events_by_job ON feedback_events (job_id);
CREATE INDEX feedback_events_by_time ON feedback_events (at_ms);
