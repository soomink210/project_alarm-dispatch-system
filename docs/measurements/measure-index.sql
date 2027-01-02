-- 별도 schema에 같은 테이블을 만들어 측정하고 삭제, 실제 데이터는 바뀌지 않음
SET client_min_messages = warning;
DROP SCHEMA IF EXISTS measure CASCADE;
CREATE SCHEMA measure;
SET search_path = measure;

CREATE TABLE alarms (LIKE public.alarms INCLUDING ALL);
CREATE TABLE alarm_recipients (LIKE public.alarm_recipients INCLUDING ALL);
CREATE TABLE results (step text, ms float8);

INSERT INTO alarms (type, title, body, status, started_at)
SELECT 'URGENT', 'done', repeat('x', 200), 'COMPLETED', now()
FROM generate_series(1, 50000);
INSERT INTO alarms (type, title, body, status, started_at)
VALUES ('BULK', 'sending', 'x', 'SENDING', now());
INSERT INTO alarm_recipients (alarm_id, user_id)
SELECT alarms.id, 'u_' || n
FROM alarms, generate_series(1, 100000) n
WHERE status = 'SENDING';

-- 워커의 점유 쿼리(src/dispatch/message-sender.ts)를 한 번씩 커밋하며 실행
CREATE PROCEDURE claim(step text, times int) LANGUAGE plpgsql AS $$
DECLARE
  started timestamptz;
BEGIN
  FOR i IN 1..times LOOP
    started := clock_timestamp();
    -- 워커처럼 실행할 때마다 계획을 새로 세우도록 EXECUTE 사용
    EXECUTE $query$
      WITH target AS MATERIALIZED (
        SELECT recipient.alarm_id, recipient.user_id, alarm.body
        FROM (
          SELECT id, body FROM measure.alarms
          WHERE status = 'SENDING'
          ORDER BY type = 'URGENT' DESC, started_at, id
        ) alarm
        CROSS JOIN LATERAL (
          SELECT alarm_id, user_id FROM measure.alarm_recipients
          WHERE alarm_id = alarm.id
            AND status = 'PENDING' AND next_attempt_at <= now()
          ORDER BY next_attempt_at
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        ) recipient
        LIMIT 1
      )
      UPDATE measure.alarm_recipients r
      SET status = 'SENDING', locked_by = $1,
        locked_until = now() + make_interval(secs => $2)
      FROM target
      WHERE r.alarm_id = target.alarm_id AND r.user_id = target.user_id
    $query$ USING 'measure', 30;
    COMMIT;
    INSERT INTO measure.results
    VALUES (step, extract(epoch FROM clock_timestamp() - started) * 1000);
  END LOOP;
END $$;

-- 50회는 준비 실행으로 결과에서 제외
DROP INDEX alarms_started_at_idx;
VACUUM ANALYZE alarms, alarm_recipients;
CALL claim('warmup', 50);
CALL claim('1. without index', 500);
\echo '== without index'
EXPLAIN (COSTS OFF) SELECT id FROM alarms WHERE status = 'SENDING';

CREATE INDEX alarms_started_at_idx ON alarms (started_at)
  WHERE status IN ('PREPARING', 'SENDING', 'CANCELING');
VACUUM ANALYZE alarms, alarm_recipients;
CALL claim('warmup', 50);
CALL claim('2. with index', 500);
\echo '== with index'
EXPLAIN (COSTS OFF) SELECT id FROM alarms WHERE status = 'SENDING';

SELECT step, count(*),
  round(percentile_cont(0.5) WITHIN GROUP (ORDER BY ms)::numeric, 1) AS median_ms,
  round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ms)::numeric, 1) AS p95_ms
FROM results WHERE step <> 'warmup' GROUP BY step ORDER BY step;

DROP SCHEMA measure CASCADE;
