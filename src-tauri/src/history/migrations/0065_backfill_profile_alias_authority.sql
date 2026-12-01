UPDATE history_owner
SET profile_alias_floor = COALESCE((SELECT max(denied_observation) FROM channel_profile_visibility), 0);

UPDATE channel_profile AS profile
SET alias_allowed = 1
WHERE COALESCE(profile.delete_at, 0) = 0
  AND ((SELECT profile_alias_floor FROM history_owner) = 0
       OR profile.name_observation > (SELECT profile_alias_floor FROM history_owner))
  AND NOT EXISTS (
      SELECT 1 FROM channel_profile AS other
      WHERE other.username = profile.username AND other.id <> profile.id
        AND COALESCE(other.name_observation, 0) >= COALESCE(profile.name_observation, 0)
  );
