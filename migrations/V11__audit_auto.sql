-- add-assistant-auto-accept (AA5): mark the entries of changes the assistant's Auto-accept applied.
ALTER TABLE audit_log ADD COLUMN auto INTEGER NOT NULL DEFAULT 0 CHECK (auto IN (0, 1));
