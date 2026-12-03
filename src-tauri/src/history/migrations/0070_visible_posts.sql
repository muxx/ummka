CREATE VIEW history_visible_post AS
SELECT p.* FROM history_post p
WHERE NOT EXISTS (SELECT 1 FROM history_hidden_body hidden WHERE hidden.post_id = p.id)
AND NOT EXISTS (
    SELECT 1 FROM history_access a
    WHERE a.channel_id = p.channel_id AND a.thread_id IN ('', p.id, p.root_id) AND a.cutoff > 0
      AND (p.create_at <= a.cutoff OR (a.thread_id = p.root_id AND NOT EXISTS (
          SELECT 1 FROM history_post root WHERE root.id = p.root_id AND root.create_at > a.cutoff
      )))
);
