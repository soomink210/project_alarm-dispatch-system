import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { Alarm } from '../alarms/entities/alarm.entity';

type ActiveAlarm = Pick<Alarm, 'id' | 'status'>;
type CountedAlarm = Pick<
  Alarm,
  'status' | 'sentCount' | 'failedCount' | 'canceledCount'
>;

@Injectable()
export class AlarmFinisher {
  private readonly logger = new Logger(AlarmFinisher.name);

  constructor(private readonly db: DataSource) {}

  async updateAlarms(): Promise<void> {
    const alarms = await this.db.query<ActiveAlarm[]>(
      `SELECT id, status FROM alarms WHERE status IN ('SENDING', 'CANCELING')`,
    );
    for (const { id, status } of alarms) {
      if (status === 'CANCELING') await this.cancelPending(id);
      await this.updateCounts(id);
    }
  }

  // 발송 중이거나 결과를 모르는 수신자는 이미 받았을 수 있어, 결과가 확정될 때까지 취소하지 않음
  private async cancelPending(alarmId: string): Promise<void> {
    await this.db.query(
      `
      WITH pending AS MATERIALIZED (
        SELECT user_id FROM alarm_recipients
        WHERE alarm_id = $1 AND status = 'PENDING'
        FOR UPDATE SKIP LOCKED
      )
      UPDATE alarm_recipients r SET status = 'CANCELED'
      FROM pending
      WHERE r.alarm_id = $1 AND r.user_id = pending.user_id
      `,
      [alarmId],
    );
  }

  private async updateCounts(alarmId: string): Promise<void> {
    // 건수와 남은 인원을 따로 조회하면 그 사이 결과가 바뀔 수 있어 한 번에 집계
    const [[alarm]] = await this.db.query<[CountedAlarm[], number]>(
      `
      WITH counted AS MATERIALIZED (
        SELECT
          count(*) FILTER (WHERE status = 'SENT') AS sent,
          count(*) FILTER (WHERE status = 'FAILED') AS failed,
          count(*) FILTER (WHERE status = 'CANCELED') AS canceled,
          count(*) FILTER (WHERE duplicate_status = 'CONFIRMED') AS duplicated,
          count(*) FILTER (
            WHERE status IN ('PENDING', 'SENDING', 'UNKNOWN')
          ) AS remaining
        FROM alarm_recipients WHERE alarm_id = $1
      )
      UPDATE alarms
      SET sent_count = sent, failed_count = failed,
        canceled_count = canceled, duplicate_count = duplicated,
        status = CASE
          WHEN remaining > 0 THEN status
          WHEN status = 'SENDING' THEN 'COMPLETED'
          ELSE 'CANCELED'
        END,
        finished_at = CASE WHEN remaining = 0 THEN now() END
      FROM counted
      WHERE id = $1 AND status IN ('SENDING', 'CANCELING')
      RETURNING status, sent_count AS "sentCount",
        failed_count AS "failedCount", canceled_count AS "canceledCount"
      `,
      [alarmId],
    );
    if (alarm?.status === 'COMPLETED' || alarm?.status === 'CANCELED') {
      this.logger.log(
        `알림 ${alarm.status} (알림 ${alarmId}): 성공 ${alarm.sentCount}, 실패 ${alarm.failedCount}, 취소 ${alarm.canceledCount}`,
      );
    }
  }
}
