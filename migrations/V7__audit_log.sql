-- Phase 6 T1: an append-only audit log of consequential actions (sends, letter approvals, profile
-- edits, imports, exports, deletes). It records what happened and when, never message bodies,
-- contact details, secrets or profile text: summary is one short line, target an id.
-- The API only appends; a send's entry is written as 'pending' before the send and finished once
-- ('ok' or 'failed'). Entries leave only with a full data delete.
CREATE TABLE audit_log (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms   INTEGER NOT NULL,
    kind    TEXT NOT NULL CHECK (kind IN ('send', 'approval', 'profile_edit', 'import', 'export', 'delete')),
    summary TEXT NOT NULL CHECK (length(summary) BETWEEN 1 AND 200),
    target  TEXT CHECK (target IS NULL OR length(target) BETWEEN 1 AND 200),
    outcome TEXT NOT NULL CHECK (outcome IN ('ok', 'pending', 'failed'))
);
CREATE INDEX audit_log_by_kind ON audit_log (kind, id DESC);
