import { setTimeout as sleep } from 'node:timers/promises';
import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { RateLimiter } from '../src/dispatch/rate-limiter';
import { createTestDatabase } from './test-database';

describe('RateLimiter', () => {
  let db: DataSource;

  beforeAll(async () => {
    db = await createTestDatabase('alarm_test_rate');
  });

  afterAll(() => db.destroy());

  const newWorker = () =>
    new RateLimiter(db, new ConfigService({ MESSAGES_PER_SECOND: 48 }));

  const setNextSlot = (secondsFromNow: number) =>
    db.query(
      'UPDATE rate_limits SET next_slot_at = now() + make_interval(secs => $1)',
      [secondsFromNow],
    );

  const nextSlotMs = async () => {
    const [{ ms }] = await db.query<[{ ms: number }]>(
      'SELECT extract(epoch FROM next_slot_at)::float8 * 1000 AS ms FROM rate_limits',
    );
    return ms;
  };

  const { signal } = new AbortController();

  it('여러 워커가 동시에 받아도 차례가 겹치지 않는다', async () => {
    await setNextSlot(60);
    const before = await nextSlotMs();
    const workers = [newWorker(), newWorker(), newWorker()];

    // 기다리지 않고 차례만 받도록 종료된 신호를 전달
    await Promise.all(
      Array.from({ length: 96 }, (_, i) =>
        workers[i % 3].waitForTurn(AbortSignal.abort()),
      ),
    );

    expect((await nextSlotMs()) - before).toBeCloseTo(2000, 0);
  });

  it('오래 쉬었어도 밀린 만큼 몰아서 보내지 않는다', async () => {
    await setNextSlot(-3600);
    const workers = [newWorker(), newWorker(), newWorker()];

    const startedAt = Date.now();
    await Promise.all(
      workers.map(async (worker) => {
        for (let i = 0; i < 16; i++) await worker.waitForTurn(signal);
      }),
    );

    // 48건이면 간격은 47번
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(970);
  });

  it('DB가 잠시 막혔다 풀려도 대기하던 요청이 몰리지 않는다', async () => {
    await setNextSlot(-3600);
    let turns: Promise<void>[] = [];
    let releasedAt = 0;
    await db.transaction(async (manager) => {
      // 실제로는 다른 워커의 UPDATE를 기다리므로 같은 방식으로 막음
      await manager.query('UPDATE rate_limits SET next_slot_at = next_slot_at');
      turns = Array.from({ length: 8 }, () => newWorker().waitForTurn(signal));
      await sleep(500);
      releasedAt = Date.now();
    });
    await Promise.all(turns);

    // 8건이면 간격은 7번
    expect(Date.now() - releasedAt).toBeGreaterThanOrEqual(130);
  });

  it('한 워커가 멈추면 다른 워커의 차례도 미뤄진다', async () => {
    await setNextSlot(0);
    const startedAt = Date.now();
    await newWorker().pause(0.5);

    await newWorker().waitForTurn(signal);

    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(450);
  });

  it('더 짧게 멈추라는 요청이 와도 이미 정해진 시각을 앞당기지 않는다', async () => {
    await setNextSlot(60);
    const before = await nextSlotMs();

    await newWorker().pause(1);

    expect(await nextSlotMs()).toBe(before);
  });

  it('차례를 기다리는 중에 종료 요청을 받으면 바로 끝난다', async () => {
    await setNextSlot(60);
    const startedAt = Date.now();

    await newWorker().waitForTurn(AbortSignal.timeout(50));

    expect(Date.now() - startedAt).toBeLessThan(1000);
  });
});
