CREATE TABLE schedule_attempt (
    channel_id TEXT NOT NULL CHECK (length(channel_id) = 26),
    root_id TEXT NOT NULL CHECK (length(root_id) IN (0, 26)),
    id TEXT NOT NULL UNIQUE CHECK (length(id) = 26),
    owner INTEGER NOT NULL DEFAULT 1 CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    team_id TEXT NOT NULL CHECK (length(team_id) = 26),
    direct INTEGER NOT NULL CHECK (direct IN (0, 1)),
    scheduled_at INTEGER NOT NULL CHECK (scheduled_at BETWEEN 1 AND 9007199254740991),
    draft_revision TEXT CHECK (draft_revision IS NULL OR length(draft_revision) = 32),
    selected TEXT NOT NULL CHECK (json_type(selected) = 'array'),
    file_ids TEXT NOT NULL CHECK (json_type(file_ids) = 'array'),
    checked_missing INTEGER NOT NULL DEFAULT 0 CHECK (checked_missing IN (0, 1)), manual_selected_at INTEGER CHECK (manual_selected_at BETWEEN 1 AND 9007199254740991),
    PRIMARY KEY (channel_id, root_id)
) STRICT, WITHOUT ROWID;
