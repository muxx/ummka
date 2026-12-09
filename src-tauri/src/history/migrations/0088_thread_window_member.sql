CREATE TABLE thread_window_member (
    window_id INTEGER NOT NULL REFERENCES thread_window(id) ON DELETE CASCADE,
    post_id TEXT NOT NULL REFERENCES history_post(id) ON DELETE CASCADE,
    created INTEGER NOT NULL CHECK (created > 0),
    PRIMARY KEY (window_id,post_id)
) STRICT, WITHOUT ROWID;
