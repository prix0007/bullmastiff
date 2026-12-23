-- add-assistant (D9): allow the 'web' audit kind for the assistant's searches and page reads
-- (host only, never page text). SQLite cannot alter a CHECK: rebuild the table.
CREATE TABLE audit_log_v9 (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms   INTEGER NOT NULL,
    kind    TEXT NOT NULL CHECK (kind IN ('send', 'approval', 'profile_edit', 'import', 'export', 'delete', 'apply', 'web')),
    summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 200),
    target  TEXT CHECK (target IS NULL OR length(target) BETWEEN 1 AND 200),
    outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'pending', 'failed'))
);
INSERT INTO audit_log_v9 (id, at_ms, kind, summary, target, outcome) SELECT id, at_ms, kind, summary, target, outcome FROM audit_log;
DROP TABLE audit_log;
ALTER TABLE audit_log_v9 RENAME TO audit_log;
CREATE INDEX audit_log_by_kind ON audit_log (kind, id DESC);
