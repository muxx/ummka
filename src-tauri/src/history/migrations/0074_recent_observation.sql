CREATE TABLE history_recent_observation (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    collapsed INTEGER NOT NULL CHECK (collapsed IN (0, 1)),
    observation INTEGER NOT NULL CHECK (observation > 0),
    PRIMARY KEY (channel_id, collapsed)
) STRICT, WITHOUT ROWID;
