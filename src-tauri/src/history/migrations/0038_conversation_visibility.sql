CREATE TABLE conversation_visibility (
    kind TEXT NOT NULL CHECK (kind IN ('direct', 'group')),
    name TEXT NOT NULL,
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    version INTEGER NOT NULL CHECK (version >= 0),
    shown INTEGER CHECK (shown IN (0, 1)),
    uncertain TEXT CHECK (length(uncertain) = 32),
    opened_channel TEXT,
    opened_at INTEGER,
    opened_version INTEGER,
    CHECK ((opened_channel IS NULL AND opened_at IS NULL AND opened_version IS NULL) OR
           (opened_channel IS NOT NULL AND opened_at IS NOT NULL AND opened_version IS NOT NULL AND opened_at BETWEEN 0 AND 9007199254740991 AND opened_version BETWEEN 1 AND version)),
    PRIMARY KEY (kind, name)
) STRICT, WITHOUT ROWID;
