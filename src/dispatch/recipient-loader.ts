import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Alarm } from '../alarms/entities/alarm.entity';
import {
  MessagingClient,
  type UserIdPage,
} from '../messaging/messaging-client';

const LEASE_SECONDS = 30;
const MAX_RETRY_SECONDS = 60;

interface ClaimedAlarm {
  id: string;
  userCursor: string | null;
}

@Injectable()
export class RecipientLoader {
  private readonly logger = new Logger(RecipientLoader.name);
  private readonly workerId = `${hostname()}:${randomUUID()}`;
  private failures = 0;

  constructor(
    private readonly db: DataSource,
    private readonly messaging: MessagingClient,
  ) {}

  async prepareNext(signal: AbortSignal): Promise<boolean> {
    const alarm = await this.claim();
    if (!alarm) return false;

    try {
      await this.load(alarm, signal);
      this.failures = 0;
    } catch (error) {
      this.failures += 1;
      const delay = Math.min(2 ** (this.failures - 1), MAX_RETRY_SECONDS);
      this.logger.warn(
        `수신자 저장 실패, ${delay}초 뒤 재시도 (알림 ${alarm.id}, 연속 ${this.failures}회): ${reasonOf(error)}`,
      );
      await this.release(alarm.id, delay);
    }
    return true;
  }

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

  async load(
    { id, userCursor }: ClaimedAlarm,
    signal: AbortSignal,
  ): Promise<void> {
    this.logger.log(
      `수신자 저장 ${userCursor ? '이어서 ' : ''}시작 (알림 ${id})`,
    );
    let cursor = userCursor;
    do {
      const page = await this.messaging.findUsers(cursor);
      if (!(await this.savePage(id, page))) {
        this.logger.log(
          `수신자 저장 중단, 취소됐거나 다른 워커가 담당 (알림 ${id})`,
        );
        return;
      }
      cursor = page.nextCursor;
    } while (cursor && !signal.aborted);

    if (cursor) {
      await this.release(id, 0);
      this.logger.log(`종료 요청으로 수신자 저장 중단 (알림 ${id})`);
    } else {
      this.logger.log(`수신자 저장 완료 (알림 ${id})`);
    }
  }

  // 점유 만료 시각을 다음 시도 시각으로 사용, 그때부터 아무 워커나 이어서 처리
  private async release(alarmId: string, delaySeconds: number) {
    await this.db.query(
      `
      UPDATE alarms SET locked_until = now() + make_interval(secs => $3)
      WHERE id = $1 AND locked_by = $2
      `,
      [alarmId, this.workerId, delaySeconds],
    );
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

function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  // fetch는 연결 실패의 실제 원인을 cause에 담음
  return error.cause
    ? `${error.message} (${reasonOf(error.cause)})`
    : error.message;
}
