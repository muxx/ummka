CREATE TABLE history_body_access (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    post_id TEXT PRIMARY KEY,
    channel_id TEXT,
    denied_at INTEGER CHECK (denied_at >= 0),
    known_version INTEGER NOT NULL DEFAULT 0 CHECK (known_version >= 0),
    body_version INTEGER NOT NULL DEFAULT 0 CHECK (body_version >= 0),
    confirmed_at INTEGER NOT NULL DEFAULT 0 CHECK (confirmed_at >= 0)
, point_user_id TEXT, point_root_id TEXT, point_created INTEGER CHECK (point_created > 0), point_at INTEGER CHECK (point_at > 0)) STRICT, WITHOUT ROWID;
