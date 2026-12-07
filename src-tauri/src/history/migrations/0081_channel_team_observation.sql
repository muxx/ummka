CREATE TABLE channel_team_observation (
    channel_id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL DEFAULT 1 CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    team_id TEXT,
    observation INTEGER NOT NULL CHECK (observation >= 0)
) STRICT, WITHOUT ROWID;
