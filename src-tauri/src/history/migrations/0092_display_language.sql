CREATE TABLE account_display_language (
    owner INTEGER PRIMARY KEY CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    locale TEXT NOT NULL CHECK (length(locale) BETWEEN 1 AND 35),
    profile_updated_at INTEGER NOT NULL CHECK (profile_updated_at > 0)
) STRICT;
