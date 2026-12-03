CREATE TABLE permalink_team_departure (
    owner INTEGER NOT NULL DEFAULT 1 CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    team_id TEXT PRIMARY KEY,
    observation INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
