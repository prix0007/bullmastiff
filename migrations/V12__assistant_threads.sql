-- harden-assistant (H1): assistant threads in their own tables instead of one settings value (the
-- `assistant_threads` key held every thread, up to 20 x 200 messages, rewritten on every turn).
-- Each message keeps the JSON the API returns; role and session are columns for lookups.
CREATE TABLE assistant_threads (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    updated_ms INTEGER NOT NULL
);
CREATE INDEX assistant_threads_updated ON assistant_threads (updated_ms);

CREATE TABLE assistant_messages (
    thread_id    TEXT NOT NULL REFERENCES assistant_threads (id) ON DELETE CASCADE,
    seq          INTEGER NOT NULL,
    role         TEXT NOT NULL,
    session      TEXT,
    message_json TEXT NOT NULL,
    PRIMARY KEY (thread_id, seq)
);
CREATE INDEX assistant_messages_session ON assistant_messages (thread_id, session);

-- Move what was saved. Damaged entries (no messages array, a message that isn't an object) are
-- skipped, never a reason to fail the migration.
INSERT INTO assistant_threads (id, title, updated_ms)
SELECT t.key,
       COALESCE(CAST(json_extract(t.value, '$.title') AS TEXT), ''),
       MAX(0, COALESCE(CAST(json_extract(t.value, '$.updated_ms') AS INTEGER), 0))
FROM settings s, json_each(s.value) t
WHERE s.key = 'assistant_threads' AND json_valid(s.value) AND json_type(s.value) = 'object'
  AND json_type(t.value) = 'object';

INSERT INTO assistant_messages (thread_id, seq, role, session, message_json)
SELECT t.key,
       m.key,
       CASE WHEN json_extract(m.value, '$.role') = 'assistant' THEN 'assistant' ELSE 'user' END,
       CAST(json_extract(m.value, '$.session') AS TEXT),
       m.value
FROM settings s, json_each(s.value) t, json_each(t.value, '$.messages') m
WHERE s.key = 'assistant_threads' AND json_valid(s.value) AND json_type(s.value) = 'object'
  AND json_type(t.value) = 'object' AND json_type(t.value, '$.messages') = 'array'
  AND json_type(m.value) = 'object';

DELETE FROM settings WHERE key = 'assistant_threads';
