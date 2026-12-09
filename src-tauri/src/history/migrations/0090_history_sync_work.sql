CREATE TABLE history_sync_work (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    root_id TEXT,
    operation TEXT NOT NULL CHECK(operation IN ('created','edited','deleted')),
    revision INTEGER NOT NULL CHECK(revision > 0),
    PRIMARY KEY (channel_id,post_id)
) WITHOUT ROWID, STRICT;
