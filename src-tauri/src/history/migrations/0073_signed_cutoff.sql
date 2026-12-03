CREATE TABLE history_signed_cutoff (
    channel_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    observation INTEGER NOT NULL CHECK (observation >= 0),
    cutoff INTEGER NOT NULL CHECK (cutoff > 0),
    PRIMARY KEY (channel_id, thread_id, observation),
    FOREIGN KEY (channel_id, thread_id) REFERENCES history_access(channel_id, thread_id)
        ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED
) STRICT, WITHOUT ROWID;
