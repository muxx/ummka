UPDATE channel_membership_change SET departed_team=team_id,
    departed_order=coalesce((SELECT observation FROM history_channel_deletion d
                             WHERE d.channel_id=channel_membership_change.channel_id),0)
WHERE departed=1;

-- Old sidebars have no request order. Keep only a single consistent scope.
WITH saved AS (
    SELECT c.channel_id, CASE WHEN c.kind IN ('O','P') THEN c.team_id ELSE '' END AS scope
    FROM sidebar_channel c JOIN sidebar_team t USING (team_id)
    WHERE t.published=1
)
INSERT INTO channel_team_observation(channel_id, team_id, observation)
SELECT channel_id, nullif(min(scope), ''), 0 FROM saved
GROUP BY channel_id
HAVING min(scope)=max(scope)
   AND NOT EXISTS (SELECT 1 FROM channel_membership_change m
                   WHERE m.channel_id=saved.channel_id AND m.team_id<>saved.scope);
