CREATE TABLE server_draft_state (
    owner INTEGER PRIMARY KEY CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    latest INTEGER NOT NULL CHECK (latest > 0),
    shared INTEGER NOT NULL DEFAULT 0 CHECK (shared >= 0 AND shared <= latest),
    disabled TEXT CHECK (disabled IN ('installation', 'user'))
) STRICT;
