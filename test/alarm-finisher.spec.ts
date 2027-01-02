import { setTimeout as sleep } from 'node:timers/promises';
import type { DataSource } from 'typeorm';
import type {
  AlarmStatus,
  RecipientStatus,
} from '../src/alarms/entities/alarm-status';
import { AlarmRecipient } from '../src/alarms/entities/alarm-recipient.entity';
import { Alarm } from '../src/alarms/entities/alarm.entity';
import { AlarmFinisher } from '../src/dispatch/alarm-finisher';
import { MessageSender } from '../src/dispatch/message-sender';
import type { RateLimiter } from '../src/dispatch/rate-limiter';
import type { MessagingClient } from '../src/messaging/messaging-client';
import { createTestDatabase } from './test-database';

describe('AlarmFinisher', () => {
  let db: DataSource;

  beforeAll(async () => {
    db = await createTestDatabase('alarm_test_finisher');
  });

  afterAll(() => db.destroy());

  beforeEach(() => db.query('TRUNCATE alarms CASCADE'));

  const newFinisher = () => new AlarmFinisher(db);

  async function saveAlarm(
    status: AlarmStatus,
    recipients: RecipientStatus[] = [],
  ) {
    const { id } = await db.getRepository(Alarm).save({
      type: 'BULK',
      status,
      startedAt: new Date(),
      title: '제목',
      body: '본문',
      totalCount: recipients.length,
    });
    await db.getRepository(AlarmRecipient).insert(
      recipients.map((recipientStatus, index) => ({
        alarmId: id,
        userId: `u_${index + 1}`,
        status: recipientStatus,
        ...(recipientStatus === 'SENDING' && {
          lockedBy: 'worker',
          lockedUntil: new Date(Date.now() + 30_000),
        }),
        ...(recipientStatus === 'UNKNOWN' && { unknownSince: new Date() }),
      })),
    );
    return id;
  }

  const findAlarm = (id: string) =>
    db.getRepository(Alarm).findOneByOrFail({ id });
  const statusesOf = async (alarmId: string) => {
    const recipients = await db
      .getRepository(AlarmRecipient)
      .find({ where: { alarmId }, order: { userId: 'ASC' } });
    return recipients.map(({ status }) => status);
  };

  async function waitUntilBlocked() {
    for (let i = 0; i < 100; i += 1) {
      const waiting = await db.query<unknown[]>(
        `SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (waiting.length > 0) return;
      await sleep(20);
    }
    throw new Error('잠금을 기다리는 쿼리 없음');
  }

  describe('완료', () => {
    it('모든 수신자의 결과가 확정되면 건수를 저장하고 완료한다', async () => {
      const id = await saveAlarm('SENDING', ['SENT', 'SENT', 'SENT', 'FAILED']);
      await db
        .getRepository(AlarmRecipient)
        .update({ userId: 'u_1' }, { duplicateStatus: 'CONFIRMED' });
      await db
        .getRepository(AlarmRecipient)
        .update({ userId: 'u_2' }, { duplicateStatus: 'SUSPECTED' });

      await newFinisher().updateAlarms();

      expect(await findAlarm(id)).toMatchObject({
        status: 'COMPLETED',
        sentCount: 3,
        failedCount: 1,
        canceledCount: 0,
        duplicateCount: 1,
        finishedAt: expect.any(Date) as Date,
      });
    });

    it.each(['PENDING', 'SENDING', 'UNKNOWN'] as const)(
      '%s 수신자가 남아 있으면 건수만 저장하고 완료하지 않는다',
      async (remaining) => {
        const id = await saveAlarm('SENDING', ['SENT', 'FAILED', remaining]);

        await newFinisher().updateAlarms();

        expect(await findAlarm(id)).toMatchObject({
          status: 'SENDING',
          sentCount: 1,
          failedCount: 1,
          finishedAt: null,
        });
        expect(await statusesOf(id)).toEqual(['SENT', 'FAILED', remaining]);
      },
    );

    it('받을 사람이 없는 알림도 완료한다', async () => {
      const id = await saveAlarm('SENDING');

      await newFinisher().updateAlarms();

      expect(await findAlarm(id)).toMatchObject({ status: 'COMPLETED' });
    });

    it('여러 알림의 건수를 섞지 않고 끝난 알림만 완료한다', async () => {
      const finished = await saveAlarm('SENDING', ['SENT']);
      const sending = await saveAlarm('SENDING', ['SENT', 'SENT', 'PENDING']);

      await newFinisher().updateAlarms();

      expect(await findAlarm(finished)).toMatchObject({
        status: 'COMPLETED',
        sentCount: 1,
      });
      expect(await findAlarm(sending)).toMatchObject({
        status: 'SENDING',
        sentCount: 2,
      });
    });

    it.each(['DRAFT', 'PREPARING', 'COMPLETED', 'CANCELED'] as const)(
      '%s 알림은 바꾸지 않는다',
      async (status) => {
        const id = await saveAlarm(status, ['SENT']);

        await newFinisher().updateAlarms();

        expect(await findAlarm(id)).toMatchObject({
          status,
          sentCount: 0,
          finishedAt: null,
        });
      },
    );
  });

  describe('취소', () => {
    it('발송 전인 수신자만 취소하고, 확정된 결과는 그대로 둔다', async () => {
      const id = await saveAlarm('CANCELING', ['SENT', 'FAILED', 'PENDING']);

      await newFinisher().updateAlarms();

      expect(await statusesOf(id)).toEqual(['SENT', 'FAILED', 'CANCELED']);
      expect(await findAlarm(id)).toMatchObject({
        status: 'CANCELED',
        sentCount: 1,
        failedCount: 1,
        canceledCount: 1,
        finishedAt: expect.any(Date) as Date,
      });
    });

    it.each(['SENDING', 'UNKNOWN'] as const)(
      '%s 수신자의 결과가 확정될 때까지 취소를 끝내지 않는다',
      async (waiting) => {
        const id = await saveAlarm('CANCELING', [waiting, 'PENDING']);

        await newFinisher().updateAlarms();

        expect(await statusesOf(id)).toEqual([waiting, 'CANCELED']);
        expect(await findAlarm(id)).toMatchObject({
          status: 'CANCELING',
          canceledCount: 1,
          finishedAt: null,
        });

        // 내역이 없어 재발송 대상으로 돌아온 경우
        await db.getRepository(AlarmRecipient).update(
          { alarmId: id, userId: 'u_1' },
          {
            status: 'PENDING',
            unknownSince: null,
            lockedBy: null,
            lockedUntil: null,
          },
        );
        await newFinisher().updateAlarms();

        expect(await findAlarm(id)).toMatchObject({
          status: 'CANCELED',
          canceledCount: 2,
        });
      },
    );
  });

  describe('동시 처리', () => {
    it('집계하는 동안 취소되면 완료가 아닌 취소로 끝낸다', async () => {
      const id = await saveAlarm('SENDING', ['SENT']);
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      await runner.query(
        `UPDATE alarms SET status = 'CANCELING' WHERE id = $1`,
        [id],
      );

      const updating = newFinisher().updateAlarms();
      await waitUntilBlocked();
      await runner.commitTransaction();
      await runner.release();
      await updating;

      expect(await findAlarm(id)).toMatchObject({ status: 'CANCELED' });
    });

    it('다른 워커가 먼저 완료했으면 이전에 센 건수로 덮어쓰지 않는다', async () => {
      const id = await saveAlarm('SENDING', ['SENT', 'UNKNOWN']);
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      await runner.query(
        `UPDATE alarms SET status = 'COMPLETED', sent_count = 2, finished_at = now()
        WHERE id = $1`,
        [id],
      );

      const updating = newFinisher().updateAlarms();
      await waitUntilBlocked();
      await runner.commitTransaction();
      await runner.release();
      await updating;

      expect(await findAlarm(id)).toMatchObject({
        status: 'COMPLETED',
        sentCount: 2,
        finishedAt: expect.any(Date) as Date,
      });
    });

    it('취소하는 순간 다른 워커가 발송을 시작한 수신자는 취소하지 않는다', async () => {
      const id = await saveAlarm('CANCELING', ['PENDING', 'PENDING']);
      const runner = db.createQueryRunner();
      await runner.startTransaction();
      await runner.query(
        `UPDATE alarm_recipients
        SET status = 'SENDING', locked_by = 'worker', locked_until = now()
        WHERE user_id = 'u_1'`,
      );

      await newFinisher().updateAlarms();
      await runner.commitTransaction();
      await runner.release();

      expect(await statusesOf(id)).toEqual(['SENDING', 'CANCELED']);
      expect(await findAlarm(id)).toMatchObject({ status: 'CANCELING' });
    });

    it('3개 워커가 발송하는 중에 취소해도 실제 결과와 건수가 일치한다', async () => {
      const total = 300;
      const id = await saveAlarm(
        'SENDING',
        Array.from({ length: total }, () => 'PENDING' as const),
      );
      let sent = 0;
      const messaging = {
        send: async () => {
          await sleep(Math.random() * 10);
          sent += 1;
          return { type: 'SENT', messageId: `m_${sent}` };
        },
      } as unknown as MessagingClient;
      const finished = async () => (await findAlarm(id)).status === 'CANCELED';

      const send = async () => {
        const sender = new MessageSender(db, messaging, {} as RateLimiter);
        for (;;) {
          const recipient = await sender.claim();
          if (!recipient) return;
          await sender.deliver(recipient);
        }
      };
      const finish = async () => {
        const finisher = newFinisher();
        while (!(await finished())) await finisher.updateAlarms();
      };
      const cancel = async () => {
        while (sent < 50) await sleep(5);
        await db
          .getRepository(Alarm)
          .update({ id, status: 'SENDING' }, { status: 'CANCELING' });
      };
      await Promise.all([
        ...[1, 2, 3].flatMap(() => [send(), finish()]),
        cancel(),
      ]);

      const statuses = await statusesOf(id);
      expect(statuses.filter((status) => status === 'SENT')).toHaveLength(sent);
      expect(statuses.filter((status) => status === 'CANCELED')).toHaveLength(
        total - sent,
      );
      expect(sent).toBeLessThan(total);
      expect(await findAlarm(id)).toMatchObject({
        sentCount: sent,
        canceledCount: total - sent,
      });
    });
  });
});
