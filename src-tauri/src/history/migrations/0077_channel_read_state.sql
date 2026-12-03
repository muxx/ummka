CREATE TABLE channel_read_state (
    channel_id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    total_order INTEGER NOT NULL DEFAULT 0 CHECK (total_order >= 0),
    member_order INTEGER NOT NULL DEFAULT 0 CHECK (member_order >= 0),
    total_msg_count INTEGER,
    total_msg_count_root INTEGER,
    last_viewed_at INTEGER,
    msg_count INTEGER,
    msg_count_root INTEGER,
    mention_count INTEGER,
    mention_count_root INTEGER,
    urgent_mention_count INTEGER
) STRICT, WITHOUT ROWID;
