INSERT INTO history_access (channel_id, thread_id, cutoff, observation)
SELECT channel_id, '', max(inaccessible), 0
FROM history_window WHERE inaccessible > 0 GROUP BY channel_id;
