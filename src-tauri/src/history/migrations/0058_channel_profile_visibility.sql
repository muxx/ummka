CREATE TABLE channel_profile_visibility (
    id TEXT PRIMARY KEY CHECK (length(id) = 26),
    owner INTEGER NOT NULL DEFAULT 1 CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    granted_observation INTEGER NOT NULL DEFAULT 0 CHECK (granted_observation >= 0),
    denied_observation INTEGER NOT NULL DEFAULT 0 CHECK (denied_observation >= 0)
) STRICT, WITHOUT ROWID;
