CREATE TABLE signed_post_access (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    created INTEGER NOT NULL CHECK (created > 0),
    observation INTEGER NOT NULL CHECK (observation > 0),
    PRIMARY KEY (channel_id, post_id)
) STRICT, WITHOUT ROWID;
