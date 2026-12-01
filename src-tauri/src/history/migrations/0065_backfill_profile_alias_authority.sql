UPDATE history_owner
SET profile_alias_floor = COALESCE((SELECT max(denied_observation) FROM channel_profile_visibility), 0);

UPDATE channel_profile AS profile
SET alias_allowed = 1
WHERE COALESCE(profile.delete_at, 0) = 0
  -- v63 replaced the username on rename. Only the last signed batch has no
  -- subsequent grant that could have withdrawn its claim without a trace.
  AND (
      (profile.name_observation = (SELECT max(name_observation) FROM channel_profile)
       AND profile.name_observation >= (SELECT COALESCE(max(granted_observation), 0) FROM channel_profile_visibility)
       AND profile.name_observation > (SELECT profile_alias_floor FROM history_owner))
      -- Earlier schemas had no observation stamps. A lone surviving ID with
      -- no recorded withdrawal has no competing owner in the saved history.
      OR ((SELECT count(*) FROM channel_profile) = 1
          AND (SELECT profile_alias_floor FROM history_owner) = 0
          AND NOT EXISTS (SELECT 1 FROM channel_profile_visibility WHERE id <> profile.id))
  )
  AND NOT EXISTS (
      SELECT 1 FROM channel_profile AS other
      WHERE other.username = profile.username AND other.id <> profile.id
        AND COALESCE(other.name_observation, 0) >= COALESCE(profile.name_observation, 0)
  );
