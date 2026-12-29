CREATE TABLE history_reaction_view (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    team_id TEXT NOT NULL,
    compact_tab TEXT NOT NULL DEFAULT 'mentions' CHECK (compact_tab IN ('mentions','reactions')),
    PRIMARY KEY (owner,team_id)
) STRICT, WITHOUT ROWID;
