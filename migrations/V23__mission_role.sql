-- V23 (jd-title-headline): the clean role title behind each mission, used as the resume headline
-- and by every generator.
--
-- `role` is the job's own role words (NULL when unknown or cleared by the user, at most 80
-- characters). `role_by` is where it came from: NULL until derived (the once-only marker of the
-- derivation), then `source` (the fetched listing's title), `text` (the JD's title line), `claude`
-- (Claude's answer, found word for word in the text), `user` (typed by the user; never overwritten)
-- or `none`. `role_ai` is 1 once Claude was asked for this mission's role (it is asked at most once).
ALTER TABLE applications ADD COLUMN role TEXT CHECK (role IS NULL OR length(role) BETWEEN 1 AND 80);
ALTER TABLE applications ADD COLUMN role_by TEXT CHECK (role_by IS NULL OR role_by IN ('source', 'text', 'claude', 'user', 'none'));
ALTER TABLE applications ADD COLUMN role_ai INTEGER NOT NULL DEFAULT 0 CHECK (role_ai IN (0, 1));
