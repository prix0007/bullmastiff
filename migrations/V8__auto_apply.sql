-- add-auto-apply: allow the 'apply' audit kind (SQLite cannot alter a CHECK: rebuild the table).
CREATE TABLE audit_log_v8 (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms   INTEGER NOT NULL,
    kind    TEXT NOT NULL CHECK (kind IN ('send', 'approval', 'profile_edit', 'import', 'export', 'delete', 'apply')),
    summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 200),
    target  TEXT CHECK (target IS NULL OR length(target) BETWEEN 1 AND 200),
    outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'pending', 'failed'))
);
INSERT INTO audit_log_v8 (id, at_ms, kind, summary, target, outcome) SELECT id, at_ms, kind, summary, target, outcome FROM audit_log;
DROP TABLE audit_log;
ALTER TABLE audit_log_v8 RENAME TO audit_log;
CREATE INDEX audit_log_by_kind ON audit_log (kind, id DESC);

-- One row per auto-apply session. Never field values: field_summary holds keys, sources and statuses.
CREATE TABLE apply_attempts (
    id            TEXT PRIMARY KEY CHECK (id GLOB 'ap-[0-9]*-[0-9a-f]*'),
    app_id        TEXT NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
    ats           TEXT NOT NULL CHECK (ats IN ('greenhouse', 'lever', 'ashby', 'workable')),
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
CREATE INDEX apply_attempts_by_app ON apply_attempts (app_id, started_ms DESC);
