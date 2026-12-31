import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Alarm } from '../alarms/entities/alarm.entity';
import {
  MessagingClient,
  type UserIdPage,
} from '../messaging/messaging-client';

const LEASE_SECONDS = 30;

interface ClaimedAlarm {
  id: string;
  userCursor: string | null;
}

@Injectable()
export class RecipientLoader {
  private readonly workerId = `${hostname()}:${randomUUID()}`;

  constructor(
    private readonly db: DataSource,
    private readonly messaging: MessagingClient,
  ) {}

  async claim(): Promise<ClaimedAlarm | undefined> {
    const [claimed] = await this.db.query<[ClaimedAlarm[], number]>(
      `
      UPDATE alarms
      SET locked_by = $1, locked_until = now() + make_interval(secs => $2)
      WHERE id = (
        SELECT id FROM alarms
        WHERE status = 'PREPARING'
          AND (locked_until IS NULL OR locked_until < now())
        ORDER BY started_at, id
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING id, user_cursor AS "userCursor"
      `,
      [this.workerId, LEASE_SECONDS],
    );
    return claimed[0];
  }

  async load({ id, userCursor }: ClaimedAlarm): Promise<void> {
    let cursor = userCursor;
    do {
      const page = await this.messaging.findUsers(cursor);
      if (!(await this.savePage(id, page))) return;
      cursor = page.nextCursor;
    } while (cursor);
  }

  private savePage(
    alarmId: string,
    { userIds, nextCursor }: UserIdPage,
  ): Promise<boolean> {
    return this.db.transaction(async (manager) => {
      // 사용자를 받아오는 동안 취소되거나 다른 워커가 이어받았으면 저장하지 않음
      const alarm = await manager.findOne(Alarm, {
        where: { id: alarmId, status: 'PREPARING', lockedBy: this.workerId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!alarm) return false;

      const saved = await manager.query<unknown[]>(
        `
        INSERT INTO alarm_recipients (alarm_id, user_id)
        SELECT $1, unnest($2::text[])
        ON CONFLICT DO NOTHING
        RETURNING user_id
        `,
        [alarmId, userIds],
      );
      await manager.update(Alarm, alarmId, {
        totalCount: alarm.totalCount + saved.length,
        userCursor: nextCursor,
        ...(nextCursor
          ? { lockedUntil: () => `now() + interval '${LEASE_SECONDS} seconds'` }
          : { status: 'SENDING', lockedBy: null, lockedUntil: null }),
      });
      return true;
    });
  }
}
