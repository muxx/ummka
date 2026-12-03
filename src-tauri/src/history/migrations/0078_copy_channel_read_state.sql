-- Older catalogs have no observation order. Keep the active team's entire row;
-- for a conversation outside that team use its first catalog in directory order.
INSERT INTO channel_read_state (
    channel_id, total_msg_count, total_msg_count_root, last_viewed_at, msg_count,
    msg_count_root, mention_count, mention_count_root, urgent_mention_count
)
SELECT channel_id, total_msg_count, total_msg_count_root, last_viewed_at, msg_count,
       msg_count_root, mention_count, mention_count_root, urgent_mention_count
FROM (
    SELECT c.*, ROW_NUMBER() OVER (
        PARTITION BY c.channel_id ORDER BY t.selected DESC, t.position, c.team_id
    ) AS choice
    FROM sidebar_channel c LEFT JOIN joined_team t USING (team_id)
) WHERE choice = 1;
