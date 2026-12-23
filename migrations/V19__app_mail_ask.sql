-- V19 (gmail-ack-flow): Claude reads what the rules cannot place, the user answers what nothing
-- settles, and the app learns from those answers.
--
-- `assigned` is 1 when the user's Add to mission placed the email (Undo then puts it back to Needs
-- you). `ai_pending` is 1 while a skipped email waits for Claude's read on a later check (the budget
-- ran out, or the one-time read of old skipped rows); `ai_tries` counts the checks that deferred it
-- (after 3 it is put to the user). `ai_company` and `ai_title` are the company and role the email
-- names, from Claude's answer and only when the email's own text names them (New mission's
-- prefill); masked, at most 80 and 120 characters.
ALTER TABLE app_mail ADD COLUMN assigned INTEGER NOT NULL DEFAULT 0 CHECK (assigned IN (0, 1));
ALTER TABLE app_mail ADD COLUMN ai_pending INTEGER NOT NULL DEFAULT 0 CHECK (ai_pending IN (0, 1));
ALTER TABLE app_mail ADD COLUMN ai_tries INTEGER NOT NULL DEFAULT 0 CHECK (ai_tries >= 0);
ALTER TABLE app_mail ADD COLUMN ai_company TEXT NOT NULL DEFAULT '' CHECK (length(ai_company) <= 80);
ALTER TABLE app_mail ADD COLUMN ai_title TEXT NOT NULL DEFAULT '' CHECK (length(ai_title) <= 120);
CREATE INDEX app_mail_pending ON app_mail (state, ai_pending);

-- The user's past choices (design D8): mail from this sender domain was about this mission. Only
-- domains and a squashed company name, never an address.
CREATE TABLE mail_alias (
    from_domain TEXT NOT NULL CHECK (length(from_domain) BETWEEN 1 AND 255),
    company_key TEXT NOT NULL CHECK (length(company_key) BETWEEN 1 AND 120),
    app_id TEXT NOT NULL REFERENCES applications (id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('ack', 'interview', 'assessment', 'rejection', 'offer', 'other')),
    created_ms INTEGER NOT NULL,
    PRIMARY KEY (from_domain, company_key)
);
