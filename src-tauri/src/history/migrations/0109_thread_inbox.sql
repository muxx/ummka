CREATE TABLE history_thread_inbox (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    team_id TEXT NOT NULL,
    unread INTEGER NOT NULL CHECK (unread IN (0,1)),
    pending TEXT CHECK (pending IS NULL OR length(pending)=32),
    rows_json TEXT,
    PRIMARY KEY (owner,team_id,unread)
) STRICT, WITHOUT ROWID;
