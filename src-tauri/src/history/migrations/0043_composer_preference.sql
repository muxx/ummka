CREATE TABLE composer_preference (
    preference INTEGER PRIMARY KEY CHECK (preference BETWEEN 1 AND 4),
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    value INTEGER NOT NULL CHECK ((preference < 4 AND value IN (0, 1)) OR (preference = 4 AND value BETWEEN 0 AND 6)),
    write_revision INTEGER NOT NULL DEFAULT 0 CHECK (write_revision >= 0)
) STRICT;
