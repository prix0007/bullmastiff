-- V16 (track-applications-from-gmail): application emails seen in Gmail, and the `status` audit
-- kind for mission moves made from them.
--
-- One row per Message-ID, and only what the evidence needs: the sender's domain (never the
-- address), the subject, the date, the label, the cue phrases and at most 300 characters of
-- snippet. Bodies are never stored. Mail that is neither matched nor labelled is a `skipped` row
-- with an empty domain, subject and snippet: only its Message-ID, so it is never fetched again.
-- A deleted mission leaves its rows unlinked.
CREATE TABLE app_mail (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id      TEXT NOT NULL UNIQUE CHECK (length(message_id) BETWEEN 1 AND 998),
    from_domain     TEXT NOT NULL DEFAULT '' CHECK (length(from_domain) <= 253),
    subject         TEXT NOT NULL DEFAULT '' CHECK (length(subject) <= 200),
    received_ms     INTEGER NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('ack', 'interview', 'assessment', 'rejection', 'offer', 'other')),
    cues_json       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cues_json)),
    snippet         TEXT NOT NULL DEFAULT '' CHECK (length(snippet) <= 300),
    by_claude       INTEGER NOT NULL DEFAULT 0 CHECK (by_claude IN (0, 1)),
    app_id          TEXT REFERENCES applications (id) ON DELETE SET NULL,
    candidates_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(candidates_json)),
    state           TEXT NOT NULL CHECK (state IN ('moved', 'suggested', 'confirmed', 'unmatched', 'info', 'undone', 'superseded', 'dismissed', 'skipped')),
    from_status     TEXT,
    to_status       TEXT,
    created_ms      INTEGER NOT NULL,
    updated_ms      INTEGER NOT NULL,
    read_ms         INTEGER
);
CREATE INDEX app_mail_by_time ON app_mail (received_ms DESC, id DESC);
CREATE INDEX app_mail_by_app ON app_mail (app_id);

-- The `status` audit kind. SQLite cannot alter a CHECK: the table is rebuilt with every row, its
-- ids and the `auto` column (V11) kept, as V9 did.
CREATE TABLE audit_log_v16 (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms   INTEGER NOT NULL,
    kind    TEXT NOT NULL CHECK (kind IN ('send', 'approval', 'profile_edit', 'import', 'export', 'delete', 'apply', 'web', 'status')),
    summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 200),
    target  TEXT CHECK (target IS NULL OR length(target) BETWEEN 1 AND 200),
    outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'pending', 'failed')),
    auto    INTEGER NOT NULL DEFAULT 0 CHECK (auto IN (0, 1))
);
INSERT INTO audit_log_v16 (id, at_ms, kind, summary, target, outcome, auto) SELECT id, at_ms, kind, summary, target, outcome, auto FROM audit_log;
DROP TABLE audit_log;
ALTER TABLE audit_log_v16 RENAME TO audit_log;
CREATE INDEX audit_log_by_kind ON audit_log (kind, id DESC);
