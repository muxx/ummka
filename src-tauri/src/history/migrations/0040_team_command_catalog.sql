CREATE TABLE team_command_catalog (
    team_id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL DEFAULT 1 CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    generation BLOB NOT NULL CHECK (length(generation) = 16),
    issued INTEGER NOT NULL CHECK (issued > 0),
    snapshot TEXT CHECK (snapshot IS NULL OR json_type(snapshot) = 'array')
) STRICT, WITHOUT ROWID;
