import { Injectable, Logger } from '@nestjs/common';
import { DataSource, FindOptionsWhere, Raw } from 'typeorm';
import { AlarmRecipient } from '../alarms/entities/alarm-recipient.entity';
import { MessagingClient } from '../messaging/messaging-client';
import type { SentMessage } from '../messaging/sent-message-list';
import { MAX_ATTEMPTS } from './message-sender';

const BATCH_SIZE = 10;
// 조회 타임아웃(10초)보다 길어야 조회 중인 건을 다른 워커가 가져가지 않음
const LEASE_SECONDS = 30;

type UnknownRecipient = Pick<
  AlarmRecipient,
  'alarmId' | 'userId' | 'attemptCount' | 'messageId'
>;

@Injectable()
export class ResultChecker {
  private readonly logger = new Logger(ResultChecker.name);

  constructor(
    private readonly db: DataSource,
    private readonly messaging: MessagingClient,
  ) {}

  // 요청을 보낸 직후 종료됐을 수 있어 재발송하지 않고 결과 확인 대상으로 변경
  async recoverStopped(): Promise<boolean> {
    const recovered = await this.db.query<unknown[]>(
      `
      WITH stopped AS MATERIALIZED (
        SELECT alarm_id, user_id FROM alarm_recipients
        WHERE status = 'SENDING' AND locked_until < now()
        FOR UPDATE SKIP LOCKED
      ), recovered AS (
        UPDATE alarm_recipients r
        SET status = 'UNKNOWN', error_code = 'WORKER_STOPPED',
          attempt_count = attempt_count + 1,
          unknown_since = now(), next_attempt_at = now(),
          locked_by = NULL, locked_until = NULL
        FROM stopped
        WHERE r.alarm_id = stopped.alarm_id AND r.user_id = stopped.user_id
        RETURNING r.alarm_id, r.user_id, r.error_code
      )
      INSERT INTO delivery_events (alarm_id, user_id, type, error_code)
      SELECT alarm_id, user_id, 'UNKNOWN', error_code FROM recovered
      RETURNING id
      `,
    );
    if (recovered.length === 0) return false;
    this.logger.warn(`멈춘 발송 ${recovered.length}건, 결과 확인 필요`);
    return true;
  }

  async checkNext(): Promise<boolean> {
    const recipients = await this.claim();
    if (recipients.length === 0) return false;

    const results = await Promise.all(
      recipients.map((recipient) => this.check(recipient)),
    );
    const errors = results.filter((error) => error !== undefined);
    if (errors.length > 0) {
      this.logger.warn(
        `발송 내역 조회 실패 ${errors.length}/${recipients.length}건 (${errors[0]})`,
      );
    }
    // 일부라도 조회되면 외부 API가 동작하는 것이므로 계속 확인
    if (errors.length < recipients.length) return true;

    // 다른 워커가 조회 중인 건은 다음 조회 시각이 미뤄져 있어 제외됨
    await this.giveUp({ nextAttemptAt: Raw((column) => `${column} <= now()`) });
    return false;
  }

  private async claim(): Promise<UnknownRecipient[]> {
    const [claimed] = await this.db.query<[UnknownRecipient[], number]>(
      `
      WITH target AS MATERIALIZED (
        SELECT alarm_id, user_id FROM alarm_recipients
        WHERE status = 'UNKNOWN' AND next_attempt_at <= now()
        ORDER BY next_attempt_at
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      )
      UPDATE alarm_recipients r
      SET next_attempt_at = now() + make_interval(secs => $2)
      FROM target
      WHERE r.alarm_id = target.alarm_id AND r.user_id = target.user_id
      RETURNING r.alarm_id AS "alarmId", r.user_id AS "userId",
        r.attempt_count AS "attemptCount", r.message_id AS "messageId"
      `,
      [BATCH_SIZE, LEASE_SECONDS],
    );
    return claimed;
  }

  // 조회에 실패하면 이유를 돌려줌
  private async check(
    recipient: UnknownRecipient,
  ): Promise<string | undefined> {
    const { alarmId, userId } = recipient;
    let messages: SentMessage[];
    try {
      messages = await this.messaging.findSentMessages(alarmId, userId);
    } catch (error) {
      await this.checkLater(recipient);
      return reasonOf(error as Error);
    }

    if (messages.length > 0) await this.markSent(recipient, messages);
    else if (recipient.messageId) await this.keepSent(recipient);
    else await this.resend(recipient);
  }

  private async markSent(
    recipient: UnknownRecipient,
    messages: SentMessage[],
  ): Promise<void> {
    const { alarmId, userId } = recipient;
    const [{ messageId, sentAt }] = messages;
    const duplicated = messages.length > 1;

    await this.db.transaction(async (manager) => {
      const { affected } = await manager.update(
        AlarmRecipient,
        stillUnknown(recipient),
        {
          status: 'SENT',
          messageId,
          sentAt,
          errorCode: null,
          // 이전 내역이 사라져도 1건으로 보이므로, 1건이라고 중복 가능성을 지우지 않음
          ...(duplicated && { duplicateStatus: 'CONFIRMED' }),
          unknownSince: null,
        },
      );
      if (!affected || !duplicated) return;
      await manager.query(
        `INSERT INTO delivery_events (alarm_id, user_id, type)
        VALUES ($1, $2, 'DUPLICATED')`,
        [alarmId, userId],
      );
      this.logger.warn(
        `중복 발송 ${messages.length}건 (알림 ${alarmId}, 수신자 ${userId})`,
      );
    });
  }

  // 발송 성공 응답을 받은 건은 내역이 사라졌어도 재발송하지 않음
  private async keepSent(recipient: UnknownRecipient): Promise<void> {
    await this.db.manager.update(AlarmRecipient, stillUnknown(recipient), {
      status: 'SENT',
      unknownSince: null,
    });
  }

  private async resend(recipient: UnknownRecipient): Promise<void> {
    if (recipient.attemptCount >= MAX_ATTEMPTS) {
      await this.db.manager.update(AlarmRecipient, stillUnknown(recipient), {
        status: 'FAILED',
        unknownSince: null,
      });
      return;
    }

    await this.db.transaction(async (manager) => {
      const { affected } = await manager.update(
        AlarmRecipient,
        stillUnknown(recipient),
        {
          status: 'PENDING',
          duplicateStatus: 'SUSPECTED',
          nextAttemptAt: () => 'now()',
          unknownSince: null,
        },
      );
      if (!affected) return;
      await manager.query(
        `INSERT INTO delivery_events (alarm_id, user_id, type)
        VALUES ($1, $2, 'RESEND')`,
        [recipient.alarmId, recipient.userId],
      );
    });
  }

  private async checkLater(recipient: UnknownRecipient): Promise<void> {
    if (await this.giveUp(stillUnknown(recipient))) return;

    // 기다린 시간만큼 더 기다리면 횟수를 저장하지 않아도 간격이 두 배씩 늘어남
    await this.db.manager.update(AlarmRecipient, stillUnknown(recipient), {
      nextAttemptAt: () =>
        `now() + least(greatest(now() - unknown_since, interval '1 second'), interval '60 seconds')`,
    });
  }

  // 대상 중 확인 기한이 지난 건만 종료
  private async giveUp(
    target: FindOptionsWhere<AlarmRecipient>,
  ): Promise<boolean> {
    const { affected } = await this.db.manager.update(
      AlarmRecipient,
      {
        ...target,
        status: 'UNKNOWN',
        unknownSince: Raw((column) => `${column} <= now() - interval '1 hour'`),
      },
      {
        status: () =>
          `CASE WHEN message_id IS NULL THEN 'FAILED' ELSE 'SENT' END`,
        errorCode: () =>
          `CASE WHEN message_id IS NULL THEN 'RESULT_UNCONFIRMED' END`,
        unknownSince: null,
      },
    );
    if (!affected) return false;
    this.logger.error(`1시간 동안 확인하지 못한 ${affected}건, 확인 종료`);
    return true;
  }
}

// 조회하는 동안 재발송된 건을 이전 조회 결과로 덮어쓰지 않도록 시도 횟수도 확인
const stillUnknown = ({ alarmId, userId, attemptCount }: UnknownRecipient) => ({
  alarmId,
  userId,
  attemptCount,
  status: 'UNKNOWN' as const,
});

// fetch 에러는 실제 원인이 cause에만 있음
function reasonOf({ message, cause }: Error): string {
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  return code ? `${message}, ${code}` : message;
}
