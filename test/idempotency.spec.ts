import { setTimeout } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { DataSource } from 'typeorm';
import { Alarm } from '../src/alarms/entities/alarm.entity';
import { createTestApp } from './test-app';

describe('알림 생성 중복 요청 방지', () => {
  let app: INestApplication<App>;
  let db: DataSource;

  beforeAll(async () => {
    ({ app, db } = await createTestApp('alarm_test_idempotency'));
  });

  afterAll(() => app.close());

  beforeEach(() => db.query('TRUNCATE alarms CASCADE'));

  const create = (body: object, key?: string) => {
    const req = request(app.getHttpServer()).post('/alarms').send(body);
    return key === undefined ? req : req.set('Idempotency-Key', key);
  };
  const count = () => db.getRepository(Alarm).count();

  const bulk = { type: 'BULK', title: '제목', body: '내용' };
  const urgent = {
    ...bulk,
    type: 'URGENT',
    recipientIds: ['u_1', 'u_2', 'u_1'],
  };

  it('발송을 시작한 뒤 다시 요청해도 처음과 같은 응답을 준다', async () => {
    const first = await create(urgent, 'key').expect(201);
    const { id } = (first.body as { data: { id: string } }).data;
    await request(app.getHttpServer()).post(`/alarms/${id}/start`).expect(202);

    const second = await create(urgent, 'key').expect(201);

    expect(second.body).toEqual(first.body);
    expect(await count()).toBe(1);
  });

  it('같은 키로 동시에 요청해도 하나만 생성하고 모두 같은 응답을 준다', async () => {
    // 저장을 막아 모든 요청을 대기시킨 뒤 한꺼번에 풀어, 반드시 겹치게 함
    const blocker = db.createQueryRunner();
    await blocker.startTransaction();
    let responses: request.Response[];
    try {
      await blocker.query('LOCK TABLE alarms IN SHARE MODE');
      const requests = Promise.all(
        Array.from({ length: 5 }, () => create(urgent, 'key')),
      );
      await waitForBlocked(5);
      await blocker.commitTransaction();
      responses = await requests;
    } finally {
      await blocker.release();
    }

    expect(responses.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    for (const { body } of responses) expect(body).toEqual(responses[0].body);
    expect(await count()).toBe(1);
  });

  it.each([
    ['종류', { ...bulk }],
    ['제목', { ...urgent, title: '다른 제목' }],
    ['본문', { ...urgent, body: '다른 내용' }],
    ['수신자', { ...urgent, recipientIds: ['u_1', 'u_2'] }],
  ])('같은 키로 %s 항목이 다른 요청은 거부한다', async (_, body) => {
    await create(urgent, 'key').expect(201);

    const response = await create(body, 'key').expect(422);

    expect(response.body).toMatchObject({
      success: false,
      error: { code: 'IDEMPOTENCY_KEY_REUSED' },
    });
    expect(await count()).toBe(1);
  });

  it('키가 없거나 다르면 새로 생성한다', async () => {
    await create(bulk).expect(201);
    await create(bulk).expect(201);
    await create(bulk, 'key-1').expect(201);
    await create(bulk, 'key-2').expect(201);

    expect(await count()).toBe(4);
  });

  it('저장에 실패한 요청의 키는 다시 사용할 수 있다', async () => {
    await db.query(
      `ALTER TABLE alarm_recipients ADD CONSTRAINT test_fail CHECK (user_id <> 'u_1')`,
    );
    try {
      await create(urgent, 'key').expect(500);
    } finally {
      await db.query('ALTER TABLE alarm_recipients DROP CONSTRAINT test_fail');
    }

    await create(urgent, 'key').expect(201);
  });

  it.each([
    ['빈', ''],
    ['255자를 넘는', 'k'.repeat(256)],
  ])('%s 키는 거부한다', async (_, key) => {
    const response = await create(bulk, key).expect(400);

    expect(response.body).toMatchObject({
      error: {
        code: 'VALIDATION_FAILED',
        details: [{ field: 'Idempotency-Key' }],
      },
    });
    expect(await count()).toBe(0);
  });

  const waitForBlocked = async (expected: number) => {
    for (let i = 0; i < 100; i++) {
      const [{ blocked }] = await db.query<{ blocked: number }[]>(
        `SELECT count(*)::int AS blocked FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if (blocked === expected) return;
      await setTimeout(20);
    }
    throw new Error('요청이 잠금을 기다리지 않음');
  };
});
