CREATE TABLE sidebar_channel (
    team_id TEXT NOT NULL REFERENCES sidebar_team(team_id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    channel_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('O','P','D','G')),
    name TEXT NOT NULL,
    display_name TEXT NOT NULL,
    header TEXT NOT NULL,
    purpose TEXT NOT NULL,
    delete_at INTEGER NOT NULL,
    last_post_at INTEGER,
    last_root_post_at INTEGER,
    muted INTEGER NOT NULL CHECK (muted IN (0,1)), create_at INTEGER, roles TEXT, shared INTEGER CHECK (shared IN (0,1)), group_constrained INTEGER CHECK (group_constrained IN (0,1)),
    PRIMARY KEY (team_id, position),
    UNIQUE (team_id, channel_id)
) STRICT, WITHOUT ROWID;
