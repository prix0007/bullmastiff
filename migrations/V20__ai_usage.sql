-- V20 (desktop-ai-provider D5): one row per AI call, for the cost estimate and the monthly cap.
-- Token counts only, summed across a call's continuation rounds: never prompt or response text.
-- `model` is the model that answered (it can differ from the requested one after a server-side
-- fallback). `cli_cost_usd` is the Claude Code CLI's own `total_cost_usd`, when it reports one.
CREATE TABLE ai_usage (
    id                 INTEGER PRIMARY KEY,
    ts_ms              INTEGER NOT NULL,
    purpose            TEXT NOT NULL CHECK (length(purpose) BETWEEN 1 AND 40),
    provider           TEXT NOT NULL CHECK (provider IN ('api', 'claude-code')),
    model              TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
    input_tokens       INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
    output_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
    cache_read_tokens  INTEGER NOT NULL DEFAULT 0 CHECK (cache_read_tokens >= 0),
    cache_write_tokens INTEGER NOT NULL DEFAULT 0 CHECK (cache_write_tokens >= 0),
    web_searches       INTEGER NOT NULL DEFAULT 0 CHECK (web_searches >= 0),
    cli_cost_usd       REAL CHECK (cli_cost_usd IS NULL OR cli_cost_usd >= 0)
);
CREATE INDEX ai_usage_ts ON ai_usage (ts_ms);
