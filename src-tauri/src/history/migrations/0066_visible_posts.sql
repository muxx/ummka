CREATE VIEW history_visible_post AS
SELECT p.* FROM history_post p
WHERE NOT EXISTS (
    SELECT 1 FROM history_access a
    WHERE a.channel_id = p.channel_id AND a.thread_id = '' AND p.create_at <= a.cutoff AND a.cutoff > 0
) AND NOT EXISTS (
    SELECT 1 FROM history_access a
    WHERE a.channel_id = p.channel_id AND a.thread_id = coalesce(p.root_id, p.id) AND a.cutoff > 0
      AND (p.create_at <= a.cutoff OR (p.root_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM history_post root WHERE root.id = p.root_id AND root.create_at > a.cutoff
      )))
);
