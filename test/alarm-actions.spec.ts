import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { DataSource } from 'typeorm';
import { AlarmRecipient } from '../src/alarms/entities/alarm-recipient.entity';
import type {
  AlarmStatus,
  AlarmType,
} from '../src/alarms/entities/alarm-status';
import { Alarm } from '../src/alarms/entities/alarm.entity';
import { createTestApp } from './test-app';

describe('발송 시작·취소 API', () => {
  let app: INestApplication<App>;
  let db: DataSource;

  beforeAll(async () => {
    ({ app, db } = await createTestApp('alarm_test_actions'));
  });

  afterAll(() => app.close());

  beforeEach(() => db.query('TRUNCATE alarms CASCADE'));

  type Action = 'start' | 'cancel';
  const call = (action: Action, id: string) =>
    request(app.getHttpServer()).post(`/alarms/${id}/${action}`);

  const save = async (
    status: AlarmStatus = 'DRAFT',
    type: AlarmType = 'BULK',
  ) => {
    const alarm = await db
      .getRepository(Alarm)
      .save({ type, title: '제목', body: '내용', status });
    return alarm.id;
  };
  const find = (id: string) => db.getRepository(Alarm).findOneByOrFail({ id });

  it.each<[Action, AlarmType, AlarmStatus, AlarmStatus]>([
    ['start', 'BULK', 'DRAFT', 'PREPARING'],
    ['start', 'URGENT', 'DRAFT', 'SENDING'],
    ['cancel', 'BULK', 'DRAFT', 'CANCELED'],
    ['cancel', 'BULK', 'PREPARING', 'CANCELING'],
    ['cancel', 'BULK', 'SENDING', 'CANCELING'],
  ])('%s: %s %s → %s', async (action, type, from, to) => {
    const id = await save(from, type);

    const response = await call(action, id).expect(202);

    expect(response.body).toEqual({ success: true, data: { id, status: to } });
    const alarm = await find(id);
    expect(alarm.status).toBe(to);
    expect(alarm.startedAt !== null).toBe(action === 'start');
    expect(alarm.cancelRequestedAt !== null).toBe(action === 'cancel');
    expect(alarm.finishedAt !== null).toBe(to === 'CANCELED');
  });

  it.each<[Action, AlarmStatus]>([
    ['start', 'PREPARING'],
    ['start', 'SENDING'],
    ['start', 'COMPLETED'],
    ['start', 'CANCELING'],
    ['start', 'CANCELED'],
    ['cancel', 'COMPLETED'],
    ['cancel', 'CANCELING'],
    ['cancel', 'CANCELED'],
  ])('%s: %s 상태면 409와 현재 상태를 응답한다', async (action, status) => {
    const id = await save(status);

    const response = await call(action, id).expect(409);

    expect(response.body).toMatchObject({
      success: false,
      error: {
        code:
          action === 'start' ? 'ALARM_NOT_STARTABLE' : 'ALARM_NOT_CANCELABLE',
        details: { status },
      },
    });
    expect((await find(id)).status).toBe(status);
  });

  it.each<Action>(['start', 'cancel'])(
    '%s: 없는 알림은 404로 응답한다',
    async (action) => {
      const response = await call(action, randomUUID()).expect(404);

      expect(response.body).toMatchObject({
        error: { code: 'ALARM_NOT_FOUND' },
      });
    },
  );

  it('시작 전인 긴급 알림을 취소하면 수신자도 모두 취소한다', async () => {
    const created = await request(app.getHttpServer())
      .post('/alarms')
      .send({
        type: 'URGENT',
        title: '제목',
        body: '내용',
        recipientIds: ['u_1', 'u_2'],
      })
      .expect(201);
    const { id } = (created.body as { data: { id: string } }).data;

    await call('cancel', id).expect(202);

    expect(await find(id)).toMatchObject({ totalCount: 2, canceledCount: 2 });
    const recipients = await db.getRepository(AlarmRecipient).find();
    expect(recipients.map((r) => r.status)).toEqual(['CANCELED', 'CANCELED']);
  });

  describe('동시 요청', () => {
    // 알림 행을 잠가 모든 요청을 대기시킨 뒤 한꺼번에 풀어, 매번 같은 순서로 경합하게 함
    const callTogether = async (id: string, actions: Action[]) => {
      const blocker = db.createQueryRunner();
      await blocker.startTransaction();
      try {
        await blocker.query('SELECT 1 FROM alarms WHERE id = $1 FOR UPDATE', [
          id,
        ]);

        const responses: Promise<number>[] = [];
        for (const action of actions) {
          responses.push(call(action, id).then((response) => response.status));
          await waitForBlocked(responses.length);
        }
        await blocker.commitTransaction();
        return await Promise.all(responses);
      } finally {
        await blocker.release();
      }
    };

    const waitForBlocked = async (count: number) => {
      for (let i = 0; i < 100; i++) {
        const [{ blocked }] = await db.query<{ blocked: number }[]>(
          `SELECT count(*)::int AS blocked FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (blocked === count) return;
        await setTimeout(20);
      }
      throw new Error('요청이 잠금을 기다리지 않음');
    };

    it('시작을 동시에 요청하면 하나만 성공한다', async () => {
      const id = await save();

      const statuses = await callTogether(id, Array<Action>(5).fill('start'));

      expect(statuses.sort()).toEqual([202, 409, 409, 409, 409]);
      expect((await find(id)).status).toBe('PREPARING');
    });

    it('시작 직후 취소되면 취소 중으로 바뀐다', async () => {
      const id = await save();

      expect(await callTogether(id, ['start', 'cancel'])).toEqual([202, 202]);
      expect((await find(id)).status).toBe('CANCELING');
    });

    it('취소가 먼저 처리되면 시작할 수 없다', async () => {
      const id = await save();

      expect(await callTogether(id, ['cancel', 'start'])).toEqual([202, 409]);
      expect((await find(id)).status).toBe('CANCELED');
    });
  });
});
