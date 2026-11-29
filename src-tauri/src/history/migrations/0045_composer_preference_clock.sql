CREATE TABLE composer_preference_clock (
    owner INTEGER PRIMARY KEY CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    revision INTEGER NOT NULL CHECK (revision > 0)
) STRICT;
