CREATE TABLE team_command_catalog (
    team_id TEXT PRIMARY KEY,
    generation BLOB NOT NULL CHECK (length(generation) = 16),
    issued INTEGER NOT NULL CHECK (issued > 0),
    snapshot TEXT CHECK (snapshot IS NULL OR json_type(snapshot) = 'array')
) STRICT, WITHOUT ROWID;
