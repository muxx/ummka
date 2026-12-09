CREATE TABLE thread_window (
    id INTEGER PRIMARY KEY,
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    root_id TEXT NOT NULL REFERENCES history_post(id) ON DELETE CASCADE,
    collapsed INTEGER NOT NULL CHECK (collapsed IN (0,1)),
    lower_time INTEGER NOT NULL,
    lower_id TEXT NOT NULL,
    upper_time INTEGER NOT NULL,
    upper_id TEXT NOT NULL,
    observation INTEGER NOT NULL CHECK (observation > 0),
    end_observation INTEGER NOT NULL DEFAULT 0 CHECK (end_observation >= 0),
    CHECK ((lower_time,lower_id) <= (upper_time,upper_id))
) STRICT;
