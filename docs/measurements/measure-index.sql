-- 임시 테이블만 사용, 실제 데이터는 바뀌지 않음
CREATE TEMP TABLE alarms (LIKE public.alarms INCLUDING DEFAULTS);
INSERT INTO alarms (type, title, body, status, started_at)
SELECT 'URGENT', 'done', repeat('x', 200), 'COMPLETED', now()
FROM generate_series(1, 50000);
INSERT INTO alarms (type, title, body, status, started_at)
VALUES ('BULK', 'sending', 'x', 'SENDING', now());
ANALYZE alarms;

\echo '== without index'
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF)
SELECT id FROM alarms WHERE status = 'SENDING'
ORDER BY type = 'URGENT' DESC, started_at, id;

CREATE INDEX ON alarms (started_at)
  WHERE status IN ('PREPARING', 'SENDING', 'CANCELING');
ANALYZE alarms;

\echo '== with index'
EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF)
SELECT id FROM alarms WHERE status = 'SENDING'
ORDER BY type = 'URGENT' DESC, started_at, id;
