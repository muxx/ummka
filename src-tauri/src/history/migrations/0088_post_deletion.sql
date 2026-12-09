CREATE TABLE history_post_deletion (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    is_root INTEGER NOT NULL CHECK (is_root IN (0,1)),
    created INTEGER CHECK (created > 0),
    observation INTEGER NOT NULL CHECK (observation > 0),
    confirmed_at INTEGER NOT NULL CHECK (confirmed_at >= observation),
    PRIMARY KEY (channel_id,post_id)
) STRICT, WITHOUT ROWID;
