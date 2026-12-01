CREATE TABLE composer_recent_schedule (
    owner INTEGER PRIMARY KEY CHECK (owner = 1) REFERENCES history_owner(slot) ON DELETE CASCADE,
    scheduled_at INTEGER CHECK (scheduled_at BETWEEN 1 AND 9007199254740991),
    updated_at INTEGER CHECK (updated_at BETWEEN 1 AND 9007199254740991),
    write_revision INTEGER NOT NULL CHECK (write_revision > 0), latest_selection_at INTEGER CHECK (latest_selection_at BETWEEN 1 AND 9007199254740991),
    CHECK ((scheduled_at IS NULL) = (updated_at IS NULL))
) STRICT;
