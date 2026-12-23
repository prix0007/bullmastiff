-- V15 (job-index phase B): instant local search over the index, and the description policy for
-- list-only boards. Additive only: a new FTS5 table, a map table, triggers and one nullable column.
--
-- The FTS document of a listing is the app's own searchable words (title with its abbreviations
-- written out, company, tags, description), written by the app (`index::sync_fts`), so an FTS
-- match is always a superset of the query matcher. Triggers keep it in step: a new listing or a
-- changed title, company, tags or description marks its row dirty; a deleted listing leaves the
-- FTS table at once. The map's INTEGER PRIMARY KEY is the FTS rowid (stable across VACUUM).

CREATE TABLE jobs_fts_map (
    rowid   INTEGER PRIMARY KEY,
    job_id  TEXT NOT NULL UNIQUE,
    dirty   INTEGER NOT NULL DEFAULT 1 CHECK (dirty IN (0, 1))
);
CREATE INDEX jobs_fts_map_dirty ON jobs_fts_map (dirty) WHERE dirty = 1;

CREATE VIRTUAL TABLE jobs_fts USING fts5 (
    words,
    content = '',
    contentless_delete = 1,
    tokenize = 'unicode61 remove_diacritics 2 categories ''L* N* Co M*'' tokenchars ''+#'''
);

CREATE TRIGGER jobs_fts_ai AFTER INSERT ON jobs BEGIN
    INSERT INTO jobs_fts_map (job_id, dirty) VALUES (new.id, 1) ON CONFLICT (job_id) DO UPDATE SET dirty = 1;
END;

CREATE TRIGGER jobs_fts_au AFTER UPDATE OF title, company, tags_json, description ON jobs
WHEN old.title IS NOT new.title OR old.company IS NOT new.company OR old.tags_json IS NOT new.tags_json OR old.description IS NOT new.description
BEGIN
    INSERT INTO jobs_fts_map (job_id, dirty) VALUES (new.id, 1) ON CONFLICT (job_id) DO UPDATE SET dirty = 1;
END;

CREATE TRIGGER jobs_fts_ad AFTER DELETE ON jobs BEGIN
    DELETE FROM jobs_fts WHERE rowid = (SELECT rowid FROM jobs_fts_map WHERE job_id = old.id);
    DELETE FROM jobs_fts_map WHERE job_id = old.id;
END;

-- Every stored listing is indexed on first use.
INSERT INTO jobs_fts_map (job_id, dirty) SELECT id, 1 FROM jobs;

-- Greenhouse boards over 150 jobs and SmartRecruiters boards are read as lists without
-- descriptions; their details are fetched per job (D3). `detail_key` is the list version
-- (`content_hash`) the stored details belong to: a changed listing gets its details again.
ALTER TABLE jobs ADD COLUMN detail_key TEXT;

