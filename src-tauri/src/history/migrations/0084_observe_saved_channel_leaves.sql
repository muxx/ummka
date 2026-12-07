-- The old observer recorded channel-wide refusals without their request order.
-- A request reserved before this upgrade cannot establish a later rejoin.
INSERT INTO channel_membership_change(channel_id,team_id,departed_team,departed_order)
SELECT r.channel_id,o.team_id,o.team_id,
       coalesce((SELECT priority FROM history_post_observation WHERE owner=1),0)
FROM permalink_restriction r JOIN channel_team_observation o USING(channel_id)
WHERE r.post_id='' AND o.team_id IS NOT NULL
ON CONFLICT(channel_id) DO UPDATE SET departed_team=excluded.departed_team,
                                      departed_order=excluded.departed_order
WHERE channel_membership_change.departed_order IS NULL;
