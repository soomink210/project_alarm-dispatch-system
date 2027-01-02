import type { DataSource } from 'typeorm';
import { AlarmRecipient } from '../src/alarms/entities/alarm-recipient.entity';
import { Alarm } from '../src/alarms/entities/alarm.entity';
import { ResultChecker } from '../src/dispatch/result-checker';
import type { MessagingClient } from '../src/messaging/messaging-client';
import type { SentMessage } from '../src/messaging/sent-message-list';
import { createTestDatabase } from './test-database';

describe('ResultChecker', () => {
  let db: DataSource;
  const findSentMessages = jest.fn<Promise<SentMessage[]>, string[]>();
  const sentAt = new Date('2027-01-02T00:00:00Z');

  beforeAll(async () => {
    db = await createTestDatabase('alarm_test_checker');
  });

  afterAll(() => db.destroy());

  beforeEach(async () => {
    await db.query('TRUNCATE alarms CASCADE');
    findSentMessages.mockReset();
  });

  const newChecker = () =>
    new ResultChecker(db, { findSentMessages } as unknown as MessagingClient);
  const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1000);

  async function saveRecipients(
    userIds: string[],
    options: Partial<AlarmRecipient> = {},
  ) {
    const { id: alarmId } = await db.getRepository(Alarm).save({
      type: 'BULK',
      status: 'SENDING',
      startedAt: new Date(),
      title: '제목',
      body: '본문',
    });
    await db.getRepository(AlarmRecipient).insert(
      userIds.map((userId) => ({
        alarmId,
        userId,
        status: 'UNKNOWN' as const,
        attemptCount: 1,
        errorCode: 'TimeoutError',
        unknownSince: secondsAgo(5),
        nextAttemptAt: secondsAgo(1),
        ...options,
      })),
    );
    return alarmId;
  }

  const recipient = async (userId = 'u_1') => {
    const [saved] = await db.query<Record<string, unknown>[]>(
      `SELECT status, attempt_count AS attempts, error_code AS "errorCode",
        message_id AS "messageId", sent_at AS "sentAt",
        duplicate_status AS duplicate,
        round(extract(epoch FROM next_attempt_at - now()))::int AS delay
      FROM alarm_recipients WHERE user_id = $1`,
      [userId],
    );
    return saved;
  };
  const events = () =>
    db.query<unknown[]>(
      'SELECT user_id, type, error_code FROM delivery_events',
    );

  describe('발송 내역 확인', () => {
    it('내역이 있으면 재발송하지 않고 실제 발송 시각과 함께 SENT로 확정한다', async () => {
      const alarmId = await saveRecipients(['u_1']);
      findSentMessages.mockResolvedValue([{ messageId: 'm_1', sentAt }]);

      await expect(newChecker().checkNext()).resolves.toBe(true);

      expect(findSentMessages).toHaveBeenCalledWith(alarmId, 'u_1');
      expect(await recipient()).toMatchObject({
        status: 'SENT',
        messageId: 'm_1',
        sentAt,
        errorCode: null,
        duplicate: 'NONE',
      });
      expect(await events()).toEqual([]);
    });

    it('내역이 없으면 중복 가능성을 기록하고 다시 발송한다', async () => {
      await saveRecipients(['u_1']);
      findSentMessages.mockResolvedValue([]);

      await newChecker().checkNext();

      expect(await recipient()).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        duplicate: 'SUSPECTED',
        delay: 0,
      });
      expect(await events()).toEqual([
        { user_id: 'u_1', type: 'RESEND', error_code: null },
      ]);
    });

    it('10번 시도했는데 내역이 없으면 다시 발송하지 않고 FAILED로 끝낸다', async () => {
      await saveRecipients(['u_1'], { attemptCount: 10 });
      findSentMessages.mockResolvedValue([]);

      await newChecker().checkNext();

      expect(await recipient()).toMatchObject({
        status: 'FAILED',
        errorCode: 'TimeoutError',
      });
      expect(await events()).toEqual([]);
    });

    it('확인할 시각이 된 건만 10건씩 조회한다', async () => {
      await saveRecipients(Array.from({ length: 12 }, (_, i) => `u_${i}`));
      await saveRecipients(['later'], { nextAttemptAt: secondsAgo(-60) });
      findSentMessages.mockResolvedValue([{ messageId: 'm_1', sentAt }]);
      const checker = newChecker();

      await checker.checkNext();
      expect(findSentMessages).toHaveBeenCalledTimes(10);

      await checker.checkNext();
      await expect(checker.checkNext()).resolves.toBe(false);
      expect(findSentMessages).toHaveBeenCalledTimes(12);
    });

    it('여러 워커가 동시에 확인해도 한 건은 한 번만 조회한다', async () => {
      await saveRecipients(Array.from({ length: 30 }, (_, i) => `u_${i}`));
      findSentMessages.mockRejectedValue(new Error('조회 실패'));

      await Promise.all([1, 2, 3].map(() => newChecker().checkNext()));

      const userIds = findSentMessages.mock.calls.map(([, userId]) => userId);
      expect(new Set(userIds).size).toBe(30);
      expect(userIds).toHaveLength(30);
    });

    it('조회하는 동안 재발송된 건은 이전 조회 결과로 바꾸지 않는다', async () => {
      await saveRecipients(['u_1']);
      findSentMessages.mockImplementation(async () => {
        await db.query('UPDATE alarm_recipients SET attempt_count = 2');
        return [];
      });

      await newChecker().checkNext();

      expect(await recipient()).toMatchObject({
        status: 'UNKNOWN',
        duplicate: 'NONE',
      });
      expect(await events()).toEqual([]);
    });
  });

  describe('재발송한 건의 중복 확인', () => {
    const resent = {
      attemptCount: 2,
      duplicateStatus: 'SUSPECTED' as const,
      messageId: 'm_2',
      sentAt: new Date('2027-01-02T00:01:00Z'),
      errorCode: null,
    };
    const first = { messageId: 'm_1', sentAt };
    const second = { messageId: 'm_2', sentAt: resent.sentAt };

    it('내역이 1건이면 SENT로 확정하고 중복 가능성은 남겨 둔다', async () => {
      await saveRecipients(['u_1'], resent);
      findSentMessages.mockResolvedValue([second]);

      await newChecker().checkNext();

      expect(await recipient()).toMatchObject({
        status: 'SENT',
        messageId: 'm_2',
        duplicate: 'SUSPECTED',
      });
      expect(await events()).toEqual([]);
    });

    it('내역이 2건이면 중복으로 확정하고 먼저 받은 메시지를 남긴다', async () => {
      await saveRecipients(['u_1'], resent);
      findSentMessages.mockResolvedValue([first, second]);

      await newChecker().checkNext();

      expect(await recipient()).toMatchObject({
        status: 'SENT',
        messageId: 'm_1',
        sentAt,
        duplicate: 'CONFIRMED',
      });
      expect(await events()).toEqual([
        { user_id: 'u_1', type: 'DUPLICATED', error_code: null },
      ]);
    });

    it('성공 응답을 받았으면 내역이 사라졌어도 다시 발송하지 않는다', async () => {
      await saveRecipients(['u_1'], resent);
      findSentMessages.mockResolvedValue([]);

      await newChecker().checkNext();

      expect(await recipient()).toMatchObject({
        status: 'SENT',
        messageId: 'm_2',
        sentAt: resent.sentAt,
        duplicate: 'SUSPECTED',
      });
    });

    it('성공 응답을 받았으면 1시간 동안 조회하지 못해도 FAILED로 바꾸지 않는다', async () => {
      await saveRecipients(['u_1'], {
        ...resent,
        unknownSince: secondsAgo(3601),
      });
      findSentMessages.mockRejectedValue(new Error('조회 실패'));

      await newChecker().checkNext();

      expect(await recipient()).toMatchObject({
        status: 'SENT',
        errorCode: null,
        duplicate: 'SUSPECTED',
      });
    });
  });

  describe('조회 실패', () => {
    beforeEach(() => {
      findSentMessages.mockRejectedValue(new Error('조회 실패'));
    });

    it.each([
      [0, 1],
      [5, 5],
      [20, 20],
      [600, 60],
    ])('%i초 기다렸으면 %i초 뒤에 다시 조회한다', async (waited, delay) => {
      await saveRecipients(['u_1'], { unknownSince: secondsAgo(waited) });

      await newChecker().checkNext();

      expect(await recipient()).toMatchObject({ status: 'UNKNOWN', delay });
      expect(await events()).toEqual([]);
    });

    it('조회가 모두 실패하면 1시간이 지난 건은 순서를 기다리지 않고 끝낸다', async () => {
      const userIds = Array.from({ length: 11 }, (_, i) => `u_${i}`);
      await saveRecipients(userIds, { unknownSince: secondsAgo(3601) });
      await saveRecipients(['recent'], { unknownSince: secondsAgo(3500) });

      await newChecker().checkNext();

      expect(findSentMessages).toHaveBeenCalledTimes(10);
      const failed = await db.getRepository(AlarmRecipient).countBy({
        status: 'FAILED',
        errorCode: 'RESULT_UNCONFIRMED',
      });
      expect(failed).toBe(11);
      expect(await recipient('recent')).toMatchObject({ status: 'UNKNOWN' });
    });

    it('다른 워커가 조회 중인 건은 1시간이 지났어도 끝내지 않는다', async () => {
      const expired = { unknownSince: secondsAgo(3601) };
      await saveRecipients(['u_1'], expired);
      findSentMessages.mockImplementationOnce(async () => {
        // u_1을 조회하는 동안 다른 워커의 조회가 모두 실패
        await saveRecipients(['u_2'], expired);
        await newChecker().checkNext();
        return [{ messageId: 'm_1', sentAt }];
      });

      await newChecker().checkNext();

      expect(await recipient('u_1')).toMatchObject({
        status: 'SENT',
        messageId: 'm_1',
      });
      expect(await recipient('u_2')).toMatchObject({
        status: 'FAILED',
        errorCode: 'RESULT_UNCONFIRMED',
      });
    });

    it('모두 실패하면 바로 이어서 조회하지 않고 잠시 쉰다', async () => {
      await saveRecipients(['u_1', 'u_2']);

      await expect(newChecker().checkNext()).resolves.toBe(false);
    });

    it('함께 조회한 건이 확인돼도 1시간이 지난 조회 실패 건은 끝낸다', async () => {
      await saveRecipients(['u_1', 'u_2'], { unknownSince: secondsAgo(3601) });
      findSentMessages.mockResolvedValueOnce([{ messageId: 'm_1', sentAt }]);

      await expect(newChecker().checkNext()).resolves.toBe(true);

      const recipients = db.getRepository(AlarmRecipient);
      expect(await recipients.countBy({ status: 'SENT' })).toBe(1);
      expect(
        await recipients.countBy({ errorCode: 'RESULT_UNCONFIRMED' }),
      ).toBe(1);
    });
  });

  describe('멈춘 발송 복구', () => {
    const sending = (lockedUntil: Date) => ({
      status: 'SENDING' as const,
      errorCode: null,
      unknownSince: null,
      lockedBy: 'worker',
      lockedUntil,
    });

    it('점유 시간이 지난 발송은 재발송하지 않고 바로 결과를 확인한다', async () => {
      await saveRecipients(['u_1'], sending(secondsAgo(1)));
      await saveRecipients(['u_2'], sending(secondsAgo(-10)));
      const checker = newChecker();

      await expect(checker.recoverStopped()).resolves.toBe(true);

      expect(await recipient('u_1')).toMatchObject({
        status: 'UNKNOWN',
        attempts: 2,
        errorCode: 'WORKER_STOPPED',
        delay: 0,
      });
      expect(await recipient('u_2')).toMatchObject({ status: 'SENDING' });
      expect(await events()).toEqual([
        { user_id: 'u_1', type: 'UNKNOWN', error_code: 'WORKER_STOPPED' },
      ]);

      findSentMessages.mockResolvedValue([{ messageId: 'm_1', sentAt }]);
      await checker.checkNext();
      expect(await recipient('u_1')).toMatchObject({ status: 'SENT' });
    });

    it('여러 워커가 동시에 복구해도 한 번만 처리한다', async () => {
      await saveRecipients(
        Array.from({ length: 50 }, (_, i) => `u_${i}`),
        sending(secondsAgo(1)),
      );

      await Promise.all([1, 2, 3].map(() => newChecker().recoverStopped()));

      expect(await events()).toHaveLength(50);
      await expect(newChecker().recoverStopped()).resolves.toBe(false);
    });
  });
});
