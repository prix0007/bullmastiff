-- V18 (gmail-match-company): the company behind each mission, for Gmail tracking.
--
-- `company` is the hiring company (NULL when unknown or cleared by the user, at most 80
-- characters). `company_by` is where it came from: NULL until derived (the once-only marker of the
-- derivation), then `source` (the fetched listing), `text` (the mission name and the JD agree, or the
-- JD's cues repeat it), `guess` (one weak signal), `claude` (Claude's answer, found in the text),
-- `user` (typed by the user; never overwritten) or `none`. `company_ai` is 1 once the Claude fallback
-- was asked for this mission (it is asked at most once).
ALTER TABLE applications ADD COLUMN company TEXT CHECK (company IS NULL OR length(company) BETWEEN 1 AND 80);
ALTER TABLE applications ADD COLUMN company_by TEXT CHECK (company_by IS NULL OR company_by IN ('source', 'text', 'guess', 'claude', 'user', 'none'));
ALTER TABLE applications ADD COLUMN company_ai INTEGER NOT NULL DEFAULT 0 CHECK (company_ai IN (0, 1));
