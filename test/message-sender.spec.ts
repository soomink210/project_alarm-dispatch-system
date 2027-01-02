import type { DataSource } from 'typeorm';
import type {
  AlarmStatus,
  DuplicateStatus,
} from '../src/alarms/entities/alarm-status';
import { AlarmRecipient } from '../src/alarms/entities/alarm-recipient.entity';
import { Alarm } from '../src/alarms/entities/alarm.entity';
import { MessageSender } from '../src/dispatch/message-sender';
import type { RateLimiter } from '../src/dispatch/rate-limiter';
import type { MessagingClient } from '../src/messaging/messaging-client';
import type { SendResult } from '../src/messaging/send-result';
import { createTestDatabase } from './test-database';

describe('MessageSender', () => {
  let db: DataSource;
  const send = jest.fn<Promise<SendResult>, unknown[]>();
  const pause = jest.fn();
  const waitForTurn = jest.fn();

  beforeAll(async () => {
    db = await createTestDatabase('alarm_test_sender');
  });

  afterAll(() => db.destroy());

  afterEach(() => jest.restoreAllMocks());

  beforeEach(async () => {
    await db.query('TRUNCATE alarms CASCADE');
    send.mockReset();
    pause.mockReset();
    waitForTurn.mockReset();
  });

  const newWorker = () =>
    new MessageSender(
      db,
      { send } as unknown as MessagingClient,
      { pause, waitForTurn } as unknown as RateLimiter,
    );
  const secondsAgo = (seconds: number) => new Date(Date.now() - seconds * 1000);

  async function saveAlarm(
    body: string,
    userIds: string[],
    options: Partial<Pick<Alarm, 'id' | 'type' | 'status' | 'startedAt'>> = {},
  ) {
    const { id } = await db.getRepository(Alarm).save({
      type: 'BULK',
      status: 'SENDING',
      startedAt: secondsAgo(60),
      title: '제목',
      body,
      ...options,
    });
    const recipients = userIds.map((userId) => ({
      alarmId: id,
      userId,
      nextAttemptAt: secondsAgo(10),
    }));
    await db.getRepository(AlarmRecipient).insert(recipients);
    return id;
  }

  it('발송에 필요한 값을 돌려주고 30초 동안 점유한다', async () => {
    const alarmId = await saveAlarm('본문', ['u_1']);

    await expect(newWorker().claim()).resolves.toEqual({
      alarmId,
      userId: 'u_1',
      body: '본문',
      attemptCount: 0,
      duplicateStatus: 'NONE',
      claimedAt: expect.any(Number) as number,
    });

    const [saved] = await db.query<unknown[]>(
      `SELECT status, locked_by IS NOT NULL AS locked,
        locked_until BETWEEN now() + interval '25 seconds'
          AND now() + interval '30 seconds' AS leased
      FROM alarm_recipients`,
    );
    expect(saved).toEqual({ status: 'SENDING', locked: true, leased: true });
  });

  it('긴급 알림, 먼저 시작한 알림 순서로 고른다', async () => {
    // ID 순서로 골라도 통과하지 않도록 가장 작은 ID 사용
    await saveAlarm('나중 대량', ['u_1'], {
      id: '00000000-0000-4000-8000-000000000000',
      startedAt: secondsAgo(20),
    });
    await saveAlarm('먼저 대량', ['u_1', 'u_2'], { startedAt: secondsAgo(30) });
    await saveAlarm('긴급', ['u_1', 'u_2'], {
      type: 'URGENT',
      startedAt: secondsAgo(10),
    });

    const bodies: (string | undefined)[] = [];
    for (let i = 0; i < 6; i++) bodies.push((await newWorker().claim())?.body);

    expect(bodies).toEqual([
      '긴급',
      '긴급',
      '먼저 대량',
      '먼저 대량',
      '나중 대량',
      undefined,
    ]);
  });

  it('같은 알림에서는 시도 시각이 빠른 수신자부터, 아직 안 된 수신자는 제외한다', async () => {
    const alarmId = await saveAlarm('본문', ['u_1', 'u_2', 'u_3']);
    const setNextAttempt = (userId: string, nextAttemptAt: Date) =>
      db
        .getRepository(AlarmRecipient)
        .update({ alarmId, userId }, { nextAttemptAt });
    await setNextAttempt('u_1', secondsAgo(-60));
    await setNextAttempt('u_3', secondsAgo(20));

    expect((await newWorker().claim())?.userId).toBe('u_3');
    expect((await newWorker().claim())?.userId).toBe('u_2');
    expect(await newWorker().claim()).toBeUndefined();
  });

  it.each<AlarmStatus>([
    'DRAFT',
    'PREPARING',
    'CANCELING',
    'CANCELED',
    'COMPLETED',
  ])('%s 상태의 알림은 발송하지 않는다', async (status) => {
    await saveAlarm('본문', ['u_1'], { status });

    expect(await newWorker().claim()).toBeUndefined();
  });

  it('다른 워커가 고르는 중인 수신자는 기다리지 않고 건너뛴다', async () => {
    await saveAlarm('대량', ['u_1']);
    await saveAlarm('긴급', ['u_1'], { type: 'URGENT' });

    await db.transaction(async (manager) => {
      await manager.query(
        `SELECT 1 FROM alarm_recipients r JOIN alarms a ON a.id = r.alarm_id
        WHERE a.type = 'URGENT' FOR UPDATE OF r`,
      );

      expect((await newWorker().claim())?.body).toBe('대량');
    });
  });

  it('여러 워커가 동시에 가져가도 한 수신자는 한 번만 나간다', async () => {
    const userIds = Array.from({ length: 200 }, (_, i) => `u_${i}`);
    await saveAlarm('본문', userIds);
    const workers = [newWorker(), newWorker(), newWorker()];

    const claimed = await Promise.all(
      Array.from({ length: 220 }, (_, i) => workers[i % 3].claim()),
    );

    const claimedIds = claimed.flatMap((message) => message?.userId ?? []);
    expect(claimedIds.sort()).toEqual(userIds.sort());
  });

  describe('차례대로 발송', () => {
    const { signal } = new AbortController();
    const sent: SendResult = { type: 'SENT', messageId: 'm_1' };

    it('차례를 얻은 뒤에 수신자를 고른다', async () => {
      waitForTurn.mockImplementationOnce(() =>
        saveAlarm('차례를 기다리는 동안 시작된 긴급', ['u_1'], {
          type: 'URGENT',
        }),
      );
      await saveAlarm('대량', ['u_1']);
      send.mockResolvedValue(sent);
      const worker = newWorker();

      await expect(worker.sendNext(signal)).resolves.toBe(true);
      await worker.waitForDeliveries();

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ body: '차례를 기다리는 동안 시작된 긴급' }),
      );
    });

    it('응답을 기다리지 않고 다음 수신자를 발송한다', async () => {
      await saveAlarm('본문', ['u_1', 'u_2']);
      const respond: (() => void)[] = [];
      send.mockImplementation(
        () => new Promise((resolve) => respond.push(() => resolve(sent))),
      );
      const worker = newWorker();

      await worker.sendNext(signal);
      await worker.sendNext(signal);
      expect(send).toHaveBeenCalledTimes(2);

      respond.forEach((finish) => finish());
      await worker.waitForDeliveries();
      const recipients = db.getRepository(AlarmRecipient);
      expect(await recipients.countBy({ status: 'SENT' })).toBe(2);
    });

    it('차례를 기다리다 종료 요청을 받으면 발송하지 않는다', async () => {
      await saveAlarm('본문', ['u_1']);
      const shutdown = new AbortController();
      waitForTurn.mockImplementationOnce(() => shutdown.abort());

      await expect(newWorker().sendNext(shutdown.signal)).resolves.toBe(false);
      expect(send).not.toHaveBeenCalled();
    });

    it('연결하지 못하면 차례를 쓰지 않고 한 번 쉰 뒤 다시 발송한다', async () => {
      await saveAlarm('본문', ['u_1', 'u_2']);
      send.mockResolvedValueOnce({ type: 'NOT_CONNECTED', errorCode: 'E' });
      send.mockResolvedValueOnce(sent);
      const worker = newWorker();
      await worker.sendNext(signal);
      await worker.waitForDeliveries();

      await expect(worker.sendNext(signal)).resolves.toBe(false);
      expect(waitForTurn).toHaveBeenCalledTimes(1);

      await expect(worker.sendNext(signal)).resolves.toBe(true);
      await worker.waitForDeliveries();
    });
  });

  describe('발송 결과 저장', () => {
    async function deliver(
      result: SendResult,
      attemptCount = 0,
      duplicateStatus: DuplicateStatus = 'NONE',
    ) {
      const alarmId = await saveAlarm('본문', ['u_1']);
      const recipients = db.getRepository(AlarmRecipient);
      await recipients.update({ alarmId }, { attemptCount, duplicateStatus });
      const worker = newWorker();
      send.mockResolvedValue(result);

      await worker.deliver((await worker.claim())!);
      return recipientOf(alarmId);
    }

    async function recipientOf(alarmId: string) {
      const [recipient] = await db.query<Record<string, unknown>[]>(
        `SELECT status, attempt_count AS attempts, message_id AS "messageId",
          error_code AS "errorCode", sent_at IS NOT NULL AS sent,
          locked_by IS NULL AND locked_until IS NULL AS released,
          round(extract(epoch FROM next_attempt_at - now()))::int AS delay
        FROM alarm_recipients WHERE alarm_id = $1`,
        [alarmId],
      );
      return recipient;
    }

    const events = () =>
      db.query<unknown[]>(
        'SELECT user_id, type, error_code FROM delivery_events',
      );

    it('성공하면 SENT와 메시지 ID를 저장하고 이력은 남기지 않는다', async () => {
      await expect(
        deliver({ type: 'SENT', messageId: 'm_1' }),
      ).resolves.toMatchObject({
        status: 'SENT',
        attempts: 1,
        messageId: 'm_1',
        errorCode: null,
        sent: true,
        released: true,
      });
      expect(send).toHaveBeenCalledTimes(1);
      expect(await events()).toEqual([]);
    });

    it('재발송이 성공하면 바로 확정하지 않고 중복인지 확인하도록 남긴다', async () => {
      await expect(
        deliver({ type: 'SENT', messageId: 'm_2' }, 1, 'SUSPECTED'),
      ).resolves.toMatchObject({
        status: 'UNKNOWN',
        attempts: 2,
        messageId: 'm_2',
        errorCode: null,
        sent: true,
        delay: 5,
      });
      expect(await events()).toEqual([]);
    });

    it('거부되면 재시도 없이 FAILED로 끝낸다', async () => {
      await expect(
        deliver({ type: 'REJECTED', errorCode: 'RECIPIENT_BLOCKED' }),
      ).resolves.toMatchObject({
        status: 'FAILED',
        attempts: 1,
        errorCode: 'RECIPIENT_BLOCKED',
        released: true,
      });
      expect(await events()).toEqual([
        { user_id: 'u_1', type: 'REJECTED', error_code: 'RECIPIENT_BLOCKED' },
      ]);
    });

    it.each([
      [1, 1],
      [2, 2],
      [3, 4],
      [6, 32],
      [7, 60],
      [9, 60],
    ])('서버 오류 %i번째는 %i초 뒤 재시도한다', async (attempts, delay) => {
      await expect(
        deliver({ type: 'SERVER_ERROR', errorCode: 'E' }, attempts - 1),
      ).resolves.toMatchObject({
        status: 'PENDING',
        attempts,
        delay,
        released: true,
      });
    });

    it('서버 오류가 10번째면 FAILED로 끝낸다', async () => {
      await expect(
        deliver({ type: 'SERVER_ERROR', errorCode: 'E' }, 9),
      ).resolves.toMatchObject({ status: 'FAILED', attempts: 10 });
    });

    it('결과를 모르면 재시도하지 않고 5초 뒤 확인하도록 남긴다', async () => {
      await expect(
        deliver({ type: 'UNKNOWN', errorCode: 'TimeoutError' }),
      ).resolves.toMatchObject({
        status: 'UNKNOWN',
        delay: 5,
        errorCode: 'TimeoutError',
        released: true,
      });
      expect(await newWorker().claim()).toBeUndefined();
      expect(await events()).toHaveLength(1);
    });

    it('429면 모든 워커를 멈추고 횟수에 포함하지 않는다', async () => {
      await expect(
        deliver({ type: 'RATE_LIMITED', retryAfterSeconds: 3 }, 9),
      ).resolves.toMatchObject({ status: 'PENDING', attempts: 9, delay: 3 });
      expect(pause).toHaveBeenCalledWith(3);
    });

    it('연결하지 못하면 횟수에 포함하지 않고 다시 보낸다', async () => {
      await expect(
        deliver({ type: 'NOT_CONNECTED', errorCode: 'ECONNREFUSED' }, 9),
      ).resolves.toMatchObject({ status: 'PENDING', attempts: 9, delay: 1 });
      expect(pause).not.toHaveBeenCalled();
    });

    it('점유한 뒤 20초가 지났으면 발송하지 않는다', async () => {
      const alarmId = await saveAlarm('본문', ['u_1']);
      const worker = newWorker();
      const recipient = (await worker.claim())!;
      send.mockResolvedValue({ type: 'SENT', messageId: 'm_1' });
      jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 20_000);

      await worker.deliver(recipient);

      expect(send).not.toHaveBeenCalled();
      expect(await recipientOf(alarmId)).toMatchObject({
        status: 'SENDING',
        released: false,
      });
    });

    it('같은 워커가 다시 점유했으면 이전 요청의 결과는 저장하지 않는다', async () => {
      const alarmId = await saveAlarm('본문', ['u_1']);
      const worker = newWorker();
      const recipient = (await worker.claim())!;
      // 점유가 만료돼 재발송 대상이 되면 시도 횟수가 늘어남
      await db.query(
        `UPDATE alarm_recipients
        SET status = 'PENDING', attempt_count = attempt_count + 1,
          locked_by = NULL, locked_until = NULL`,
      );
      await worker.claim();
      send.mockResolvedValue({ type: 'SENT', messageId: 'm_1' });

      await worker.deliver(recipient);

      expect(await recipientOf(alarmId)).toMatchObject({
        status: 'SENDING',
        released: false,
      });
    });

    it('다른 워커가 이어받은 뒤 늦게 온 결과는 저장하지 않는다', async () => {
      const alarmId = await saveAlarm('본문', ['u_1']);
      const [slow, next] = [newWorker(), newWorker()];
      const recipient = (await slow.claim())!;
      await db.query(
        `UPDATE alarm_recipients
        SET status = 'PENDING', locked_by = NULL, locked_until = NULL`,
      );
      await next.claim();
      send.mockResolvedValue({ type: 'REJECTED', errorCode: 'E' });

      await slow.deliver(recipient);

      expect(await recipientOf(alarmId)).toMatchObject({
        status: 'SENDING',
        released: false,
      });
      expect(await events()).toEqual([]);
    });
  });
});
