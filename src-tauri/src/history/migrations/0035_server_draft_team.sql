CREATE TABLE server_draft_team (
    team_id TEXT PRIMARY KEY NOT NULL,
    owner INTEGER NOT NULL DEFAULT 1 CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    issued INTEGER NOT NULL CHECK (issued > 0),
    available INTEGER CHECK (available IN (0,1))
) STRICT, WITHOUT ROWID;
