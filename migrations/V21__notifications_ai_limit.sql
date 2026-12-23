-- V21 (desktop-ai-provider D6): the bell can also hold the monthly AI limit notice
-- (kind 'ai_limit': its text in query_text, count 1, no top listing). SQLite cannot change a CHECK
-- in place, so the table is rebuilt with every row and id kept. Nothing references notifications.
CREATE TABLE notifications_v21 (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    kind            TEXT NOT NULL CHECK (kind IN ('new_matches', 'ai_limit')),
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
INSERT INTO notifications_v21 (id, kind, saved_search_id, search_run_id, query_text, count, top_job_id, top_title, top_company, top_score, created_ms, read_ms)
    SELECT id, kind, saved_search_id, search_run_id, query_text, count, top_job_id, top_title, top_company, top_score, created_ms, read_ms FROM notifications;
DROP TABLE notifications;
ALTER TABLE notifications_v21 RENAME TO notifications;
CREATE INDEX notifications_by_time ON notifications (created_ms DESC, id DESC);
