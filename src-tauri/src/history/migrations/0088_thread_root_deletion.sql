CREATE TABLE thread_root_deletion (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    root_id TEXT NOT NULL,
    created INTEGER CHECK (created > 0),
    observation INTEGER NOT NULL CHECK (observation > 0),
    PRIMARY KEY (channel_id,root_id)
) STRICT, WITHOUT ROWID;
