import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { DataSource } from 'typeorm';
import type { AlarmStatus, AlarmType } from '../src/alarms/alarm-status';
import { Alarm } from '../src/alarms/alarm.entity';
import { createTestApp } from './test-app';

describe('발송 시작·취소 API', () => {
  let app: INestApplication<App>;
  let db: DataSource;

  beforeAll(async () => {
    ({ app, db } = await createTestApp('alarm_test_actions'));
  });

  afterAll(() => app.close());

  beforeEach(() => db.query('TRUNCATE alarms CASCADE'));

  type Action = 'start';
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
  ])('%s: %s %s → %s', async (action, type, from, to) => {
    const id = await save(from, type);

    const response = await call(action, id).expect(202);

    expect(response.body).toEqual({ success: true, data: { id, status: to } });
    const alarm = await find(id);
    expect(alarm.status).toBe(to);
    expect(alarm.startedAt !== null).toBe(action === 'start');
  });

  it.each<[Action, AlarmStatus]>([
    ['start', 'PREPARING'],
    ['start', 'SENDING'],
    ['start', 'COMPLETED'],
    ['start', 'CANCELING'],
    ['start', 'CANCELED'],
  ])('%s: %s 상태면 409와 현재 상태를 응답한다', async (action, status) => {
    const id = await save(status);

    const response = await call(action, id).expect(409);

    expect(response.body).toMatchObject({
      success: false,
      error: {
        code: 'ALARM_NOT_STARTABLE',
        details: { status },
      },
    });
    expect((await find(id)).status).toBe(status);
  });

  it.each<Action>(['start'])(
    '%s: 없는 알림은 404로 응답한다',
    async (action) => {
      const response = await call(action, randomUUID()).expect(404);

      expect(response.body).toMatchObject({
        error: { code: 'ALARM_NOT_FOUND' },
      });
    },
  );
});
