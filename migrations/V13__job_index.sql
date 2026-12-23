-- V13 (job-index phase A): company job boards, their fetch state, refresh runs, and the local
-- index columns on `jobs`. Additive only: new tables, new nullable or defaulted columns, new
-- indexes; existing rows are kept and become open listings with a source key.

-- Company boards: the starter list (origin 'seed', merged at start; a removed one stays removed)
-- and the user's own. The watchlist is `watched = 1` (its text stays in settings).
CREATE TABLE companies (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    ats       TEXT NOT NULL CHECK (ats IN ('greenhouse', 'greenhouse-eu', 'lever', 'lever-eu', 'ashby', 'workable', 'smartrecruiters')),
    slug      TEXT NOT NULL,
    name      TEXT NOT NULL,
    category  TEXT NOT NULL DEFAULT 'other',
    region    TEXT NOT NULL DEFAULT '',
    origin    TEXT NOT NULL CHECK (origin IN ('seed', 'user')),
    enabled   INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    removed   INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0, 1)),
    watched   INTEGER NOT NULL DEFAULT 0 CHECK (watched IN (0, 1)),
    added_ms  INTEGER NOT NULL,
    UNIQUE (ats, slug COLLATE NOCASE)
);

-- Fetch state per index source: a company board ("lever:cred") or a board feed ("board:remotive").
CREATE TABLE index_sources (
    source_key      TEXT PRIMARY KEY,
    etag            TEXT,
    last_modified   TEXT,
    last_attempt_ms INTEGER,
    last_ok_ms      INTEGER,
    last_status     TEXT,          -- '200', '304', 'error', 'gone', 'suspect'
    last_error      TEXT,
    failures        INTEGER NOT NULL DEFAULT 0,
    not_found_runs  INTEGER NOT NULL DEFAULT 0,
    retry_at_ms     INTEGER,
    open_count      INTEGER NOT NULL DEFAULT 0,
    list_size       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE index_runs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    trigger       TEXT NOT NULL CHECK (trigger IN ('scheduled', 'manual', 'first')),
    started_ms    INTEGER NOT NULL,
    finished_ms   INTEGER,
    status        TEXT NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'cancelled', 'failed')),
    boards        INTEGER NOT NULL DEFAULT 0,
    requests      INTEGER NOT NULL DEFAULT 0,
    not_modified  INTEGER NOT NULL DEFAULT 0,
    new_count     INTEGER NOT NULL DEFAULT 0,
    closed_count  INTEGER NOT NULL DEFAULT 0,
    errors_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(errors_json))
);

ALTER TABLE jobs ADD COLUMN status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed'));
ALTER TABLE jobs ADD COLUMN source_key TEXT;
ALTER TABLE jobs ADD COLUMN external_id TEXT;
ALTER TABLE jobs ADD COLUMN missing_runs INTEGER NOT NULL DEFAULT 0;
ALTER TABLE jobs ADD COLUMN closed_ms INTEGER;
ALTER TABLE jobs ADD COLUMN content_hash TEXT;
ALTER TABLE jobs ADD COLUMN title_norm TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN posted_ms INTEGER;
ALTER TABLE jobs ADD COLUMN salary_json TEXT CHECK (salary_json IS NULL OR json_valid(salary_json));
ALTER TABLE jobs ADD COLUMN facets_json TEXT CHECK (facets_json IS NULL OR json_valid(facets_json));
ALTER TABLE jobs ADD COLUMN eligibility_json TEXT CHECK (eligibility_json IS NULL OR json_valid(eligibility_json));

-- Existing rows: a company board's source ("greenhouse:acme") is its key; a portal is "board:<id>".
UPDATE jobs SET source_key = CASE WHEN instr(source, ':') > 0 THEN source ELSE 'board:' || source END;

CREATE INDEX jobs_open_by_source ON jobs (source_key, status);
CREATE INDEX jobs_open_by_first_seen ON jobs (status, first_seen_ms DESC);
