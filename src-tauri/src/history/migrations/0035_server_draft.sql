CREATE TABLE server_draft (
    channel_id TEXT NOT NULL,
    root_id TEXT NOT NULL,
    team_id TEXT NOT NULL,
    owner INTEGER NOT NULL DEFAULT 1 CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    updated INTEGER NOT NULL CHECK (updated > 0),
    payload TEXT NOT NULL CHECK (json_valid(payload)),
    PRIMARY KEY (channel_id, root_id)
) STRICT, WITHOUT ROWID;
