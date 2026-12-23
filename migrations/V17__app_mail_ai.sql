-- V17 (gmail-ai-match): what the AI match decided for an application email the rules left
-- Unmatched or tied.
--
-- `ai_state` is NULL until the AI match ran for the row (the backfill's marker: each email is tried
-- once), then `none` (no usable mission, or not sent), `suggested` (a mission below the threshold,
-- pre-selected in Assign), `attached` (at or above the threshold, acted on like a rule match) or
-- `failed` (Claude failed, timed out or answered out of shape; never retried). `ai_app_id` is the
-- mission Claude named, `ai_confidence` its confidence (0-1) and `ai_reason` its masked reason.
-- Nothing else from the email is added.
ALTER TABLE app_mail ADD COLUMN ai_state TEXT CHECK (ai_state IS NULL OR ai_state IN ('none', 'suggested', 'attached', 'failed'));
ALTER TABLE app_mail ADD COLUMN ai_app_id TEXT REFERENCES applications (id) ON DELETE SET NULL;
ALTER TABLE app_mail ADD COLUMN ai_confidence REAL CHECK (ai_confidence IS NULL OR (ai_confidence >= 0 AND ai_confidence <= 1));
ALTER TABLE app_mail ADD COLUMN ai_reason TEXT NOT NULL DEFAULT '' CHECK (length(ai_reason) <= 200);
CREATE INDEX app_mail_ai_backlog ON app_mail (state, ai_state);
