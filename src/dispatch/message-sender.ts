import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { AlarmRecipient } from '../alarms/entities/alarm-recipient.entity';
import {
  type Message,
  MessagingClient,
  TIMEOUT_MS,
} from '../messaging/messaging-client';
import type { SendResult } from '../messaging/send-result';
import { RateLimiter } from './rate-limiter';

// HTTP 타임아웃보다 길어야 응답을 기다리는 건을 다른 워커가 가져가지 않음
const LEASE_SECONDS = 30;
// 점유가 끝나기 전에 응답까지 받을 수 있는 시간
const SEND_WITHIN_MS = LEASE_SECONDS * 1000 - TIMEOUT_MS;
export const MAX_ATTEMPTS = 10;
const MAX_RETRY_SECONDS = 60;
const RECONNECT_SECONDS = 1;
const LOOKUP_DELAY_SECONDS = 5;

type ClaimedRecipient = Message &
  Pick<AlarmRecipient, 'attemptCount' | 'duplicateStatus'> & {
    claimedAt: number;
  };

@Injectable()
export class MessageSender {
  private readonly logger = new Logger(MessageSender.name);
  private readonly workerId = `${hostname()}:${randomUUID()}`;
  private readonly deliveries = new Set<Promise<void>>();
  private disconnected = false;

  constructor(
    private readonly db: DataSource,
    private readonly messaging: MessagingClient,
    private readonly rateLimiter: RateLimiter,
  ) {}

  async sendNext(signal: AbortSignal): Promise<boolean> {
    // 연결되지 않는 워커가 다른 워커의 차례까지 쓰지 않도록 잠시 쉼
    if (this.disconnected) {
      this.disconnected = false;
      return false;
    }
    await this.rateLimiter.waitForTurn(signal);
    if (signal.aborted) return false;

    const recipient = await this.claim();
    if (!recipient) return false;

    // 응답을 기다리면 초당 발송량을 채울 수 없어 await하지 않음
    const delivery = this.deliver(recipient)
      .catch((error) => this.logger.error(error))
      .finally(() => this.deliveries.delete(delivery));
    this.deliveries.add(delivery);
    return true;
  }

  async waitForDeliveries(): Promise<void> {
    await Promise.all(this.deliveries);
  }

  async claim(): Promise<ClaimedRecipient | undefined> {
    // DB 응답이 늦으면 그만큼 점유 시간이 줄어들어, 요청하기 전 시각을 기록
    const claimedAt = Date.now();
    const [[claimed]] = await this.db.query<
      [Omit<ClaimedRecipient, 'claimedAt'>[], number]
    >(
      `
      WITH target AS MATERIALIZED (
        SELECT recipient.alarm_id, recipient.user_id, alarm.body
        FROM (
          SELECT id, body FROM alarms
          WHERE status = 'SENDING'
          ORDER BY type = 'URGENT' DESC, started_at, id
        ) alarm
        CROSS JOIN LATERAL (
          SELECT alarm_id, user_id FROM alarm_recipients
          WHERE alarm_id = alarm.id
            AND status = 'PENDING' AND next_attempt_at <= now()
          ORDER BY next_attempt_at
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        ) recipient
        LIMIT 1
      )
      UPDATE alarm_recipients r
      SET status = 'SENDING', locked_by = $1,
        locked_until = now() + make_interval(secs => $2)
      FROM target
      WHERE r.alarm_id = target.alarm_id AND r.user_id = target.user_id
      RETURNING r.alarm_id AS "alarmId", r.user_id AS "userId", target.body,
        r.attempt_count AS "attemptCount",
        r.duplicate_status AS "duplicateStatus"
      `,
      [this.workerId, LEASE_SECONDS],
    );
    return claimed && { ...claimed, claimedAt };
  }

  async deliver(recipient: ClaimedRecipient): Promise<void> {
    // 워커가 멈췄다 돌아온 사이 다른 워커가 재발송했을 수 있음
    if (Date.now() - recipient.claimedAt >= SEND_WITHIN_MS) {
      const { alarmId, userId } = recipient;
      this.logger.warn(
        `발송 안 함, 점유한 뒤 ${SEND_WITHIN_MS / 1000}초가 지남 (알림 ${alarmId}, 수신자 ${userId})`,
      );
      return;
    }

    const result = await this.messaging.send(recipient);
    if (result.type === 'RATE_LIMITED') {
      await this.rateLimiter.pause(result.retryAfterSeconds);
      this.logger.warn(
        `429 응답, 모든 워커의 발송을 ${result.retryAfterSeconds}초 중지`,
      );
    }
    if (result.type === 'NOT_CONNECTED') {
      this.disconnected = true;
      this.logger.warn(`발송 API 연결 실패 (${result.errorCode})`);
    }
    await this.saveResult(recipient, result);
  }

  private async saveResult(
    recipient: ClaimedRecipient,
    result: SendResult,
  ): Promise<void> {
    const { alarmId, userId, attemptCount } = recipient;
    await this.db.transaction(async (manager) => {
      // 점유 시간이 지나 다시 점유된 건은 늦게 온 결과로 덮어쓰지 않음
      // 같은 워커가 다시 점유할 수도 있어 시도 횟수까지 확인
      const { affected } = await manager.update(
        AlarmRecipient,
        {
          alarmId,
          userId,
          attemptCount,
          status: 'SENDING',
          lockedBy: this.workerId,
        },
        {
          ...changesOf(result, recipient),
          lockedBy: null,
          lockedUntil: null,
        },
      );
      if (!affected) {
        this.logger.warn(
          `발송 결과(${result.type}) 저장 안 함, 점유 시간이 지남 (알림 ${alarmId}, 수신자 ${userId})`,
        );
        return;
      }

      if (
        result.type === 'REJECTED' ||
        result.type === 'SERVER_ERROR' ||
        result.type === 'UNKNOWN'
      ) {
        await manager.query(
          `
          INSERT INTO delivery_events (alarm_id, user_id, type, error_code)
          VALUES ($1, $2, $3, $4)
          `,
          [alarmId, userId, result.type, result.errorCode],
        );
      }
    });
  }
}

function changesOf(
  result: SendResult,
  recipient: ClaimedRecipient,
): QueryDeepPartialEntity<AlarmRecipient> {
  const attemptCount = recipient.attemptCount + 1;
  switch (result.type) {
    case 'SENT':
      return {
        // 재발송한 건은 두 번 받았을 수 있어, 내역을 조회한 뒤 확정
        ...(recipient.duplicateStatus === 'SUSPECTED'
          ? NEEDS_CHECK
          : { status: 'SENT' }),
        attemptCount,
        messageId: result.messageId,
        errorCode: null,
        sentAt: () => 'now()',
      };
    case 'REJECTED':
      return { status: 'FAILED', attemptCount, errorCode: result.errorCode };
    case 'SERVER_ERROR': {
      const { errorCode } = result;
      if (attemptCount >= MAX_ATTEMPTS) {
        return { status: 'FAILED', attemptCount, errorCode };
      }
      const delay = Math.min(2 ** (attemptCount - 1), MAX_RETRY_SECONDS);
      return {
        status: 'PENDING',
        attemptCount,
        errorCode,
        nextAttemptAt: secondsLater(delay),
      };
    }
    case 'UNKNOWN':
      return {
        ...NEEDS_CHECK,
        attemptCount,
        errorCode: result.errorCode,
      };
    // 발송을 시도하지 못한 것이므로 횟수에 포함하지 않음
    case 'RATE_LIMITED':
      return {
        status: 'PENDING',
        errorCode: 'RATE_LIMITED',
        nextAttemptAt: secondsLater(result.retryAfterSeconds),
      };
    case 'NOT_CONNECTED':
      return {
        status: 'PENDING',
        errorCode: result.errorCode,
        nextAttemptAt: secondsLater(RECONNECT_SECONDS),
      };
  }
}

const secondsLater = (seconds: number) => () =>
  `now() + interval '${seconds} seconds'`;

const NEEDS_CHECK = {
  status: 'UNKNOWN' as const,
  unknownSince: () => 'now()',
  nextAttemptAt: secondsLater(LOOKUP_DELAY_SECONDS),
};
