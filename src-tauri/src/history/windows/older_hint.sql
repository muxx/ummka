CASE WHEN a.cutoff > 0 AND (
    o.covered_from BETWEEN 1 AND a.cutoff
    OR EXISTS (SELECT 1 FROM history_window_post m WHERE m.window_id = o.id AND m.created <= a.cutoff)
    OR (o.older_pending = 0 AND EXISTS (SELECT 1 FROM history_post p WHERE p.id = o.older AND p.create_at <= a.cutoff))
) THEN '' WHEN o.older_pending <> 0 AND o.older = '' THEN NULL ELSE o.older END
