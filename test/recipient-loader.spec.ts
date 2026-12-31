import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { AlarmRecipient } from '../src/alarms/entities/alarm-recipient.entity';
import { Alarm } from '../src/alarms/entities/alarm.entity';
import { RecipientLoader } from '../src/dispatch/recipient-loader';
import {
  MessagingClient,
  type UserIdPage,
} from '../src/messaging/messaging-client';
import { createTestDatabase } from './test-database';

describe('RecipientLoader', () => {
  let db: DataSource;

  beforeAll(async () => {
    Logger.overrideLogger(false);
    db = await createTestDatabase('alarm_test_loader');
  });

  afterAll(() => db.destroy());

  beforeEach(() => db.query('TRUNCATE alarms CASCADE'));

  const saveAlarm = (values: Partial<Alarm> = {}) =>
    db.getRepository(Alarm).save({
      type: 'BULK',
      title: '제목',
      body: '본문',
      status: 'PREPARING',
      startedAt: new Date(),
      ...values,
    });

  const messaging = new MessagingClient(
    new ConfigService({ MESSAGING_API_URL: 'http://unused' }),
  );
  const findUsers = jest.spyOn(messaging, 'findUsers');

  const newWorker = () => new RecipientLoader(db, messaging);

  describe('준비할 알림 가져가기', () => {
    it.each([
      'DRAFT',
      'SENDING',
      'COMPLETED',
      'CANCELING',
      'CANCELED',
    ] as const)('%s 알림은 가져가지 않는다', async (status) => {
      await saveAlarm({ status });

      await expect(newWorker().claim()).resolves.toBeUndefined();
    });

    it('먼저 시작한 알림부터 가져간다', async () => {
      const second = await saveAlarm({ startedAt: new Date(2000) });
      const first = await saveAlarm({ startedAt: new Date(1000) });

      expect((await newWorker().claim())?.id).toBe(first.id);
      expect((await newWorker().claim())?.id).toBe(second.id);
    });

    it('여러 워커가 동시에 시도해도 한 대만 가져간다', async () => {
      const { id } = await saveAlarm();
      const workers = Array.from({ length: 5 }, newWorker);

      const claimed = await Promise.all(workers.map((w) => w.claim()));

      expect(claimed.filter(Boolean)).toEqual([{ id, userCursor: null }]);
    });

    it('다른 워커가 가져가는 중인 알림은 기다리지 않고 건너뛴다', async () => {
      const locked = await saveAlarm({ startedAt: new Date(1000) });
      const next = await saveAlarm({ startedAt: new Date(2000) });

      await db.transaction(async (manager) => {
        await manager.query('SELECT 1 FROM alarms WHERE id = $1 FOR UPDATE', [
          locked.id,
        ]);
        expect((await newWorker().claim())?.id).toBe(next.id);
      });
    });

    it('점유 시간이 지나면 다른 워커가 저장된 위치부터 이어받는다', async () => {
      const { id } = await saveAlarm({ userCursor: '이전 위치' });
      await newWorker().claim();
      await expect(newWorker().claim()).resolves.toBeUndefined();

      await db.query(
        `UPDATE alarms SET locked_until = now() - interval '1 second'`,
      );

      await expect(newWorker().claim()).resolves.toEqual({
        id,
        userCursor: '이전 위치',
      });
    });
  });

  describe('수신자 저장', () => {
    const PAGES: Record<string, UserIdPage> = {
      처음: { userIds: ['u_1', 'u_2'], nextCursor: '둘째' },
      둘째: { userIds: ['u_3', 'u_4'], nextCursor: '셋째' },
      셋째: { userIds: ['u_5'], nextCursor: null },
    };

    beforeEach(() => {
      findUsers.mockReset();
      findUsers.mockImplementation((cursor) =>
        Promise.resolve(PAGES[cursor ?? '처음']),
      );
    });

    // 둘째 페이지를 받는 도중에 일어나는 상황
    const whileFetchingSecond = (action: () => Promise<unknown>) =>
      findUsers.mockImplementation(async (cursor) => {
        if (cursor === '둘째') await action();
        return PAGES[cursor ?? '처음'];
      });

    const claimAndLoad = async () => {
      const worker = newWorker();
      const claimed = await worker.claim();
      if (!claimed) throw new Error('가져간 알림이 없음');
      await worker.load(claimed, new AbortController().signal);
    };

    const findAlarm = () => db.getRepository(Alarm).findOneByOrFail({});

    const savedIds = async () => {
      const recipients = await db
        .getRepository(AlarmRecipient)
        .find({ order: { userId: 'ASC' } });
      return recipients.map((recipient) => recipient.userId);
    };

    it('모두 저장하면 전체 인원을 기록하고 발송 중으로 바꾼다', async () => {
      await saveAlarm();

      await claimAndLoad();

      expect(await savedIds()).toEqual(['u_1', 'u_2', 'u_3', 'u_4', 'u_5']);
      expect(await findAlarm()).toMatchObject({
        status: 'SENDING',
        totalCount: 5,
        userCursor: null,
        lockedBy: null,
        lockedUntil: null,
      });
    });

    it('중간에 멈추면 다른 워커가 다음 페이지부터 이어서 저장한다', async () => {
      await saveAlarm();
      whileFetchingSecond(() => Promise.reject(new Error('중단')));
      await expect(claimAndLoad()).rejects.toThrow('중단');
      expect(await findAlarm()).toMatchObject({
        status: 'PREPARING',
        totalCount: 2,
        userCursor: '둘째',
      });

      await db.query(
        `UPDATE alarms SET locked_until = now() - interval '1 second'`,
      );
      findUsers.mockClear();
      whileFetchingSecond(() => Promise.resolve());
      await claimAndLoad();

      expect(findUsers.mock.calls).toEqual([['둘째'], ['셋째']]);
      expect(await savedIds()).toHaveLength(5);
      expect(await findAlarm()).toMatchObject({
        status: 'SENDING',
        totalCount: 5,
      });
    });

    it('저장할 때마다 점유 시간을 연장한다', async () => {
      await saveAlarm();
      let remaining = 0;
      findUsers.mockImplementation(async (cursor) => {
        if (cursor === null) {
          await db.query('UPDATE alarms SET locked_until = now()');
        }
        if (cursor === '둘째') {
          const { lockedUntil } = await findAlarm();
          remaining = lockedUntil!.getTime() - Date.now();
        }
        return PAGES[cursor ?? '처음'];
      });

      await claimAndLoad();

      expect(remaining).toBeGreaterThan(25_000);
    });

    it('저장 중 취소되면 멈추고 취소 중 상태를 유지한다', async () => {
      await saveAlarm();
      whileFetchingSecond(() =>
        db.query(`UPDATE alarms SET status = 'CANCELING'`),
      );

      await claimAndLoad();

      expect(await savedIds()).toEqual(['u_1', 'u_2']);
      expect(await findAlarm()).toMatchObject({
        status: 'CANCELING',
        totalCount: 2,
      });
    });

    it('다른 워커가 이어받은 뒤에는 저장하지 않는다', async () => {
      await saveAlarm();
      whileFetchingSecond(() =>
        db.query(`UPDATE alarms SET locked_by = '다른 워커'`),
      );

      await claimAndLoad();

      expect(await savedIds()).toEqual(['u_1', 'u_2']);
      expect(await findAlarm()).toMatchObject({
        status: 'PREPARING',
        lockedBy: '다른 워커',
      });
    });

    it('위치 기록에 실패하면 수신자 저장도 취소한다', async () => {
      await saveAlarm();
      // PostgreSQL은 문자열에 \0을 저장할 수 없음
      findUsers.mockResolvedValue({ userIds: ['u_1'], nextCursor: '\0' });

      await expect(claimAndLoad()).rejects.toThrow();

      expect(await savedIds()).toEqual([]);
      expect(await findAlarm()).toMatchObject({ totalCount: 0 });
    });

    it('같은 사용자가 두 번 와도 한 번만 저장하고 센다', async () => {
      await saveAlarm();
      findUsers
        .mockResolvedValueOnce({ userIds: ['u_1', 'u_2'], nextCursor: '다음' })
        .mockResolvedValueOnce({ userIds: ['u_2', 'u_3'], nextCursor: null });

      await claimAndLoad();

      expect(await savedIds()).toEqual(['u_1', 'u_2', 'u_3']);
      expect(await findAlarm()).toMatchObject({ totalCount: 3 });
    });

    it('종료 요청을 받으면 저장 중인 페이지까지만 저장하고 바로 넘긴다', async () => {
      const { id } = await saveAlarm();
      const shutdown = new AbortController();
      findUsers.mockImplementation((cursor) => {
        shutdown.abort();
        return Promise.resolve(PAGES[cursor ?? '처음']);
      });

      await newWorker().prepareNext(shutdown.signal);

      expect(await savedIds()).toEqual(['u_1', 'u_2']);
      await expect(newWorker().claim()).resolves.toEqual({
        id,
        userCursor: '둘째',
      });
    });
  });

  describe('실패 후 재시도', () => {
    const { signal } = new AbortController();

    const secondsUntilRetry = async () => {
      const [{ seconds }] = await db.query<[{ seconds: number }]>(
        'SELECT round(extract(epoch FROM locked_until - now()))::int AS seconds FROM alarms',
      );
      await db.query(
        `UPDATE alarms SET locked_until = now() - interval '1 second'`,
      );
      return seconds;
    };

    it('간격을 늘려 다시 시도하고, 성공하면 처음 간격으로 돌아간다', async () => {
      await saveAlarm();
      const worker = newWorker();
      findUsers.mockReset().mockRejectedValue(new Error('HTTP 503'));

      const delays: number[] = [];
      for (let i = 0; i < 8; i++) {
        await worker.prepareNext(signal);
        delays.push(await secondsUntilRetry());
      }
      expect(delays).toEqual([1, 2, 4, 8, 16, 32, 60, 60]);

      findUsers.mockResolvedValueOnce({ userIds: ['u_1'], nextCursor: null });
      await worker.prepareNext(signal);
      await db.query(`UPDATE alarms SET status = 'PREPARING'`);
      await worker.prepareNext(signal);
      expect(await secondsUntilRetry()).toBe(1);
    });

    it('재시도 시각이 되기 전에는 다른 워커도 가져가지 않는다', async () => {
      await saveAlarm();
      findUsers.mockReset().mockRejectedValue(new Error('HTTP 503'));

      await newWorker().prepareNext(signal);

      await expect(newWorker().prepareNext(signal)).resolves.toBe(false);
      expect(findUsers).toHaveBeenCalledTimes(1);
    });

    it('연결 실패의 실제 원인을 경고 로그에 남긴다', async () => {
      const { id } = await saveAlarm();
      const warn = jest.spyOn(Logger.prototype, 'warn');
      findUsers
        .mockReset()
        .mockRejectedValue(
          new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') }),
        );

      await newWorker().prepareNext(signal);

      expect(warn).toHaveBeenCalledWith(expect.stringContaining(id));
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('fetch failed (ECONNREFUSED)'),
      );
    });
  });
});
