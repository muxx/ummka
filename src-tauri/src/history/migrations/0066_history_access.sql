CREATE TABLE history_access (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    cutoff INTEGER NOT NULL CHECK (cutoff >= 0),
    observation INTEGER NOT NULL CHECK (observation >= 0),
    PRIMARY KEY (channel_id, thread_id)
) STRICT, WITHOUT ROWID;
