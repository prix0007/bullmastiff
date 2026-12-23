-- V22 (gmail-agent-pipeline): one agent reads every inbox email, emails wait for it when it cannot
-- run, and every decision is logged.
--
-- `app_mail` gains the `waiting` state (the agent could not run yet; kept with its domain, masked
-- subject and date, no body), `sentiment` (the agent's positive / neutral / negative),
-- `agent_tries` (invalid answers so far; at 3 the email needs the user) and `wait_cause` (why it
-- waits: ai_off, signed_out, limit, offline, timeout, budget; NULL after an invalid answer).
-- SQLite cannot alter a CHECK, so the table is rebuilt with every row and id kept, as V16 did.
CREATE TABLE app_mail_v22 (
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
    state           TEXT NOT NULL CHECK (state IN ('moved', 'suggested', 'confirmed', 'unmatched', 'info', 'undone', 'superseded', 'dismissed', 'skipped', 'waiting')),
    from_status     TEXT,
    to_status       TEXT,
    created_ms      INTEGER NOT NULL,
    updated_ms      INTEGER NOT NULL,
    read_ms         INTEGER,
    ai_state        TEXT CHECK (ai_state IS NULL OR ai_state IN ('none', 'suggested', 'attached', 'failed')),
    ai_app_id       TEXT REFERENCES applications (id) ON DELETE SET NULL,
    ai_confidence   REAL CHECK (ai_confidence IS NULL OR (ai_confidence >= 0 AND ai_confidence <= 1)),
    ai_reason       TEXT NOT NULL DEFAULT '' CHECK (length(ai_reason) <= 200),
    assigned        INTEGER NOT NULL DEFAULT 0 CHECK (assigned IN (0, 1)),
    ai_pending      INTEGER NOT NULL DEFAULT 0 CHECK (ai_pending IN (0, 1)),
    ai_tries        INTEGER NOT NULL DEFAULT 0 CHECK (ai_tries >= 0),
    ai_company      TEXT NOT NULL DEFAULT '' CHECK (length(ai_company) <= 80),
    ai_title        TEXT NOT NULL DEFAULT '' CHECK (length(ai_title) <= 120),
    sentiment       TEXT CHECK (sentiment IS NULL OR sentiment IN ('positive', 'neutral', 'negative')),
    agent_tries     INTEGER NOT NULL DEFAULT 0 CHECK (agent_tries >= 0),
    wait_cause      TEXT CHECK (wait_cause IS NULL OR wait_cause IN ('ai_off', 'signed_out', 'limit', 'offline', 'timeout', 'budget'))
);
INSERT INTO app_mail_v22 (id, message_id, from_domain, subject, received_ms, kind, cues_json, snippet, by_claude, app_id, candidates_json, state, from_status, to_status, created_ms, updated_ms, read_ms, ai_state, ai_app_id, ai_confidence, ai_reason, assigned, ai_pending, ai_tries, ai_company, ai_title)
    SELECT id, message_id, from_domain, subject, received_ms, kind, cues_json, snippet, by_claude, app_id, candidates_json, state, from_status, to_status, created_ms, updated_ms, read_ms, ai_state, ai_app_id, ai_confidence, ai_reason, assigned, ai_pending, ai_tries, ai_company, ai_title FROM app_mail;
DROP TABLE app_mail;
ALTER TABLE app_mail_v22 RENAME TO app_mail;
CREATE INDEX app_mail_by_time ON app_mail (received_ms DESC, id DESC);
CREATE INDEX app_mail_by_app ON app_mail (app_id);
CREATE INDEX app_mail_ai_backlog ON app_mail (state, ai_state);
CREATE INDEX app_mail_pending ON app_mail (state, ai_pending);

-- Old suggestions to move to rejected or offer wait for the user instead (design D10): an
-- automatic move now could act on stale mail. Each becomes Needs you with its mission suggested.
UPDATE app_mail
   SET state = 'unmatched',
       ai_state = 'suggested',
       ai_app_id = COALESCE(ai_app_id, app_id),
       app_id = NULL,
       from_status = NULL,
       to_status = NULL,
       read_ms = NULL
 WHERE state = 'suggested' AND kind IN ('rejection', 'offer');

-- The decision log (design D7): one entry per decision about an email, append-only, pruned after
-- 180 days. Only the sender's domain, the masked subject and reason (at most 200 characters each)
-- and the phrase evidence; never an address or a body.
CREATE TABLE mail_decisions (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    at_ms         INTEGER NOT NULL,
    message_id    TEXT NOT NULL CHECK (length(message_id) BETWEEN 1 AND 998),
    app_mail_id   INTEGER REFERENCES app_mail (id) ON DELETE SET NULL,
    decision      TEXT NOT NULL CHECK (decision IN ('moved', 'no_change', 'needs_you', 'skipped', 'waiting', 'undone')),
    by            TEXT NOT NULL CHECK (by IN ('agent', 'guard', 'you', 'system')),
    label         TEXT CHECK (label IS NULL OR label IN ('ack', 'interview', 'assessment', 'rejection', 'offer', 'none')),
    sentiment     TEXT CHECK (sentiment IS NULL OR sentiment IN ('positive', 'neutral', 'negative')),
    confidence    REAL CHECK (confidence IS NULL OR (confidence >= 0 AND confidence <= 1)),
    app_id        TEXT REFERENCES applications (id) ON DELETE SET NULL,
    from_status   TEXT,
    to_status     TEXT,
    domain        TEXT NOT NULL DEFAULT '' CHECK (length(domain) <= 253),
    subject       TEXT NOT NULL DEFAULT '' CHECK (length(subject) <= 200),
    reason        TEXT NOT NULL DEFAULT '' CHECK (length(reason) <= 200),
    evidence_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(evidence_json))
);
CREATE INDEX mail_decisions_by_time ON mail_decisions (at_ms DESC);
CREATE INDEX mail_decisions_by_decision ON mail_decisions (decision, at_ms);
CREATE INDEX mail_decisions_by_message ON mail_decisions (message_id, id);

-- Inbox lists emails from the log (design D9), so every email that already waits for the user
-- (Needs you, or an old rule-made suggestion) gets one `needs_you` entry by the app, dated now so
-- the 180-day pruning leaves it. Its mission is the suggested one, else the tied one, else the
-- first candidate that still exists.
INSERT INTO mail_decisions (at_ms, message_id, app_mail_id, decision, by, label, sentiment, confidence, app_id, domain, subject, reason)
SELECT CAST(strftime('%s', 'now') AS INTEGER) * 1000,
       m.message_id,
       m.id,
       'needs_you',
       'system',
       CASE m.kind WHEN 'other' THEN 'none' ELSE m.kind END,
       m.sentiment,
       m.ai_confidence,
       COALESCE(m.ai_app_id, m.app_id, (SELECT a.id FROM applications a WHERE a.id = json_extract(m.candidates_json, '$[0]'))),
       m.from_domain,
       m.subject,
       'needs you: carried over from the old rules'
  FROM app_mail m
 WHERE m.state IN ('unmatched', 'suggested')
   AND NOT EXISTS (SELECT 1 FROM mail_decisions d WHERE d.message_id = m.message_id)
 ORDER BY m.received_ms, m.id;
