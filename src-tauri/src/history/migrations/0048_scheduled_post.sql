CREATE TABLE scheduled_post (
    scope TEXT NOT NULL REFERENCES schedule_scope(scope) ON DELETE CASCADE,
    id TEXT NOT NULL,
    scheduled_at INTEGER NOT NULL CHECK (scheduled_at > 0),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    payload TEXT NOT NULL CHECK (json_valid(payload)),
    PRIMARY KEY (scope, id)
) STRICT, WITHOUT ROWID;
