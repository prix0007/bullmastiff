-- Phase 3 T3: saved searches run by the scheduler, per-source backoff, and in-app notifications.

-- query_json: {"q", "location", "remote_only"}; query_key: the normalised query, one saved search
-- per query. last_run_ms is when the last run started (a restart never re-runs it early).
CREATE TABLE saved_searches (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    query_json     TEXT NOT NULL CHECK (json_valid(query_json)),
    query_key      TEXT NOT NULL UNIQUE,
    interval_hours INTEGER NOT NULL CHECK (interval_hours BETWEEN 1 AND 168),
    min_score      INTEGER NOT NULL CHECK (min_score BETWEEN 0 AND 100),
    enabled        INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    created_ms     INTEGER NOT NULL,
    updated_ms     INTEGER NOT NULL,
    last_run_ms    INTEGER,
    last_run_id    INTEGER REFERENCES search_runs (id) ON DELETE SET NULL
);

-- A run of a saved search: which search, how it ended, how many listings were new, and the
-- details (new listing ids, sources skipped in backoff, errors by source, a note).
-- Manual Jobs searches leave these NULL / 0 / '{}'.
ALTER TABLE search_runs ADD COLUMN saved_search_id INTEGER REFERENCES saved_searches (id) ON DELETE SET NULL;
ALTER TABLE search_runs ADD COLUMN status TEXT CHECK (status IS NULL OR status IN ('running', 'ok', 'cancelled', 'failed'));
ALTER TABLE search_runs ADD COLUMN new_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE search_runs ADD COLUMN detail_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(detail_json));
CREATE INDEX search_runs_by_saved ON search_runs (saved_search_id, started_ms DESC);

-- A source that failed for a saved search is skipped until retry_at_ms (interval x 2^(failures-1),
-- at most 24 hours); one success deletes the row.
CREATE TABLE source_backoff (
    saved_search_id INTEGER NOT NULL REFERENCES saved_searches (id) ON DELETE CASCADE,
    source          TEXT NOT NULL,
    failures        INTEGER NOT NULL CHECK (failures >= 1),
    retry_at_ms     INTEGER NOT NULL,
    last_error      TEXT NOT NULL,
    PRIMARY KEY (saved_search_id, source)
);

-- In-app only: nothing here is ever sent anywhere. One per run that found new matches.
CREATE TABLE notifications (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    kind            TEXT NOT NULL CHECK (kind IN ('new_matches')),
    saved_search_id INTEGER REFERENCES saved_searches (id) ON DELETE SET NULL,
    search_run_id   INTEGER REFERENCES search_runs (id) ON DELETE SET NULL,
    query_text      TEXT NOT NULL,
    count           INTEGER NOT NULL CHECK (count > 0),
    top_job_id      TEXT REFERENCES jobs (id) ON DELETE SET NULL,
    top_title       TEXT NOT NULL,
    top_company     TEXT NOT NULL,
    top_score       REAL NOT NULL,
    created_ms      INTEGER NOT NULL,
    read_ms         INTEGER
);
CREATE INDEX notifications_by_time ON notifications (created_ms DESC, id DESC);
