-- A v82 observer did not record the order or team of a channel-wide refusal.
-- A pending request from before the upgrade cannot establish a rejoin.
INSERT INTO channel_membership_change(channel_id,team_id,departed_team,departed_order)
SELECT r.channel_id,coalesce(o.team_id,m.team_id),
       CASE WHEN coalesce(m.departed,0)=0 OR m.departed_team=o.team_id THEN o.team_id END,
       max(coalesce(m.departed_order,0),
           coalesce((SELECT priority FROM history_post_observation WHERE owner=1),0))
FROM permalink_restriction r
LEFT JOIN channel_team_observation o USING(channel_id)
LEFT JOIN channel_membership_change m USING(channel_id)
WHERE r.post_id='' AND coalesce(o.team_id,m.team_id) IS NOT NULL
ON CONFLICT(channel_id) DO UPDATE SET departed_team=excluded.departed_team,
                                      departed_order=excluded.departed_order;
