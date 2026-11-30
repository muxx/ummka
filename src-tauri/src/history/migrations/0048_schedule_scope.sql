CREATE TABLE schedule_scope (
    scope TEXT PRIMARY KEY NOT NULL,
    owner INTEGER NOT NULL DEFAULT 1 CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    observation INTEGER NOT NULL CHECK (observation > 0)
) STRICT, WITHOUT ROWID;
