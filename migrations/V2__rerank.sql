-- Stage 4 (optional Claude rerank): answers cached by input, and calls counted per day.

-- key: hash of (top-N listing ids and texts, profile summary, ranking preferences).
-- picks: the guarded answer, [{"id": ..., "reason": ...}] best first.
CREATE TABLE rerank_cache (
    key        TEXT PRIMARY KEY,
    picks      TEXT NOT NULL CHECK (json_valid(picks)),
    created_ms INTEGER NOT NULL
);

-- day: UTC date (YYYY-MM-DD); calls: provider calls made that day (cache hits are not counted).
CREATE TABLE rerank_usage (
    day   TEXT PRIMARY KEY,
    calls INTEGER NOT NULL CHECK (calls >= 0)
);
