CREATE TABLE history_hidden_body (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    post_id TEXT PRIMARY KEY,
    channel_id TEXT,
    observation INTEGER NOT NULL CHECK (observation >= 0),
    min_version INTEGER NOT NULL CHECK (min_version >= 0)
) STRICT, WITHOUT ROWID;
