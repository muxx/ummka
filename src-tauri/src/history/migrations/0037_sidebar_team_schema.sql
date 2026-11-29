CREATE TABLE sidebar_team (
    team_id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0, 1)),
    pending BLOB CHECK (pending IS NULL OR length(pending) = 16),
    selected_channel TEXT
, explicit_list INTEGER NOT NULL DEFAULT 0 CHECK (explicit_list IN (0, 1) AND (explicit_list = 0 OR selected_channel IS NULL)), selection_version TEXT CHECK (length(selection_version) = 32 AND selection_version NOT GLOB '*[^0-9a-f]*')) STRICT, WITHOUT ROWID;
