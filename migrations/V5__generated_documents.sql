-- Phase 5 T1: cover letters, application answers and interview prep, DRAFT until approved.
-- Numbered from V50: Phase 5 is built on its own branch while main adds V4 onward; the merge
-- renumbers it if needed.
-- inputs: the JD, company, role and questions it was generated from (JSON); inputs_hash covers
-- them and the profile. guard: the fact guard's result and how the polish went (JSON).
-- covered / missing: must-haves the text addresses and the ones the profile lacks (JSON arrays).
-- app_id is a plain link: a document outlives the application it names.
CREATE TABLE generated_documents (
    id          TEXT PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('cover_letter', 'answers', 'interview_prep')),
    app_id      TEXT,
    job         TEXT NOT NULL,
    inputs_hash TEXT NOT NULL,
    inputs      TEXT NOT NULL CHECK (json_valid(inputs)),
    body        TEXT NOT NULL,
    status      TEXT NOT NULL CHECK (status IN ('draft', 'approved')),
    guard       TEXT NOT NULL CHECK (json_valid(guard)),
    covered     TEXT NOT NULL CHECK (json_valid(covered)),
    missing     TEXT NOT NULL CHECK (json_valid(missing)),
    notes       TEXT NOT NULL CHECK (json_valid(notes)),
    items       TEXT NOT NULL CHECK (json_valid(items)),
    polished    INTEGER NOT NULL CHECK (polished IN (0, 1)),
    created_ms  INTEGER NOT NULL,
    updated_ms  INTEGER NOT NULL,
    approved_ms INTEGER,
    CHECK ((status = 'approved') = (approved_ms IS NOT NULL))
);
CREATE INDEX generated_documents_by_time ON generated_documents (updated_ms DESC, id);
CREATE INDEX generated_documents_by_app ON generated_documents (app_id, updated_ms DESC);
