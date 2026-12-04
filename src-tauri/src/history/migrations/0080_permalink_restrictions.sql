CREATE TABLE permalink_restriction (
    owner INTEGER NOT NULL DEFAULT 1 CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    PRIMARY KEY (channel_id, post_id)
) STRICT, WITHOUT ROWID;
