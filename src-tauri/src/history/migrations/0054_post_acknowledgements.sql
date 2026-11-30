ALTER TABLE history_post ADD COLUMN acknowledgement_observation INTEGER CHECK (acknowledgement_observation > 0);
ALTER TABLE history_post ADD COLUMN acknowledgement_update_at INTEGER CHECK (acknowledgement_update_at > 0);
ALTER TABLE history_post ADD COLUMN acknowledgements TEXT CHECK (acknowledgements IS NULL OR (acknowledgement_observation IS NOT NULL AND acknowledgement_update_at IS NOT NULL AND json_type(acknowledgements) = 'array'));
