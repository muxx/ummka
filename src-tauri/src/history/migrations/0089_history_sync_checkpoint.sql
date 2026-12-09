CREATE TABLE history_sync_checkpoint (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    collapsed INTEGER NOT NULL CHECK(collapsed IN (0,1)),
    updated INTEGER NOT NULL CHECK(updated >= 0),
    boundary_ids TEXT NOT NULL CHECK(json_valid(boundary_ids)),
    thread_marks TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(thread_marks)),
    incomplete INTEGER NOT NULL DEFAULT 0 CHECK(incomplete IN (0,1)),
    PRIMARY KEY (channel_id,collapsed)
) WITHOUT ROWID, STRICT;
