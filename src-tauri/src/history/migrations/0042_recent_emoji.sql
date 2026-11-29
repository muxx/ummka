CREATE TABLE recent_emoji (
    position INTEGER PRIMARY KEY,
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    emoji_id TEXT CHECK (length(emoji_id) = 26),
    name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 128 AND (emoji_id IS NULL OR length(name) <= 64))
) STRICT;
