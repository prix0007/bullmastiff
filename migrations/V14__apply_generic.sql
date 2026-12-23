-- apply-agent (A1), V14 after job-index V13: allow the 'generic' adapter in apply_attempts.ats (SQLite cannot alter a CHECK:
-- rebuild the table, same columns and index). Never field values: field_summary holds keys only.
CREATE TABLE apply_attempts_v14 (
    id            TEXT PRIMARY KEY CHECK (id GLOB 'ap-[0-9]*-[0-9a-f]*'),
    app_id        TEXT NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
    ats           TEXT NOT NULL CHECK (ats IN ('greenhouse', 'lever', 'ashby', 'workable', 'generic')),
    listing_url   TEXT NOT NULL,
    target_host   TEXT NOT NULL,
    state         TEXT NOT NULL CHECK (state IN ('detecting', 'opening', 'filling', 'review', 'needs_input', 'handoff', 'submitting', 'submitted', 'failed', 'cancelled')),
    started_ms    INTEGER NOT NULL,
    finished_ms   INTEGER,
    submitted_ms  INTEGER,
    submitted_by  TEXT CHECK (submitted_by IS NULL OR submitted_by IN ('app', 'you_in_brave')),
    error_code    TEXT,
    field_summary TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(field_summary)),
    screenshot    TEXT
);
INSERT INTO apply_attempts_v14 SELECT id, app_id, ats, listing_url, target_host, state, started_ms, finished_ms, submitted_ms, submitted_by, error_code, field_summary, screenshot FROM apply_attempts;
DROP TABLE apply_attempts;
ALTER TABLE apply_attempts_v14 RENAME TO apply_attempts;
CREATE INDEX apply_attempts_by_app ON apply_attempts (app_id, started_ms DESC);
