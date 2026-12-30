CREATE TABLE thread_time_cut (
    window_id INTEGER PRIMARY KEY REFERENCES thread_window(id) ON DELETE CASCADE,
    cut INTEGER NOT NULL CHECK (cut >= 0),
    upward INTEGER NOT NULL CHECK (upward IN (0,1)),
    previous INTEGER NOT NULL CHECK (previous >= 0)
, cursor_id TEXT CHECK (cursor_id IS NULL OR length(cursor_id) = 26)) STRICT;
