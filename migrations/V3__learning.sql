-- Phase 3 T2: every retrain's E4 gate decision, with the model it measured.
-- decision: the full decision as JSON (reason, refusal, both AUCs, event counts, the model's 8
-- weights and bias); the columns repeat what the HUD and queries need without parsing it.
CREATE TABLE learned_models (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    trained_ms  INTEGER NOT NULL,
    used        INTEGER NOT NULL CHECK (used IN (0, 1)),
    auc_learned REAL,
    auc_hand    REAL,
    n_events    INTEGER NOT NULL CHECK (n_events >= 0),
    decision    TEXT NOT NULL CHECK (json_valid(decision))
);
CREATE INDEX learned_models_by_time ON learned_models (trained_ms DESC, id DESC);
