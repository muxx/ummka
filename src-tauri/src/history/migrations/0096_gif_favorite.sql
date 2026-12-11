CREATE TABLE gif_favorite (
    position INTEGER PRIMARY KEY,
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    gif_id TEXT NOT NULL UNIQUE CHECK (length(gif_id) BETWEEN 1 AND 64 AND gif_id NOT GLOB '*[^0-9A-Za-z]*'),
    added_at INTEGER NOT NULL CHECK (added_at > 0)
) STRICT;
