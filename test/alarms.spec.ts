import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { DataSource } from 'typeorm';
import { AlarmRecipient } from '../src/alarms/entities/alarm-recipient.entity';
import type { AlarmStatus } from '../src/alarms/entities/alarm-status';
import { Alarm } from '../src/alarms/entities/alarm.entity';
import { createTestApp } from './test-app';

describe('알림 API', () => {
  let app: INestApplication<App>;
  let db: DataSource;

  beforeAll(async () => {
    ({ app, db } = await createTestApp('alarm_test_alarms'));
  });

  afterAll(() => app.close());

  beforeEach(() => db.query('TRUNCATE alarms CASCADE'));

  const create = (body: object) =>
    request(app.getHttpServer()).post('/alarms').send(body);

  const get = (path: string) => request(app.getHttpServer()).get(path);

  const bulk = { type: 'BULK', title: '제목', body: '내용' };
  const urgent = { ...bulk, type: 'URGENT', recipientIds: ['u_000001'] };

  it('API 문서는 OpenAPI 3.0 형식이다', async () => {
    const response = await get('/docs-json').expect(200);

    expect(response.body).toMatchObject({
      openapi: '3.0.0',
      paths: { '/alarms': {}, '/alarms/{id}': {} },
    });
  });

  describe('POST /alarms', () => {
    it('대량 알림은 수신자 없이 DRAFT로 저장한다', async () => {
      const response = await create(bulk).expect(201);

      expect(response.body).toMatchObject({
        success: true,
        data: { ...bulk, status: 'DRAFT', recipients: null },
      });
      expect(await db.getRepository(Alarm).count()).toBe(1);
      expect(await db.getRepository(AlarmRecipient).count()).toBe(0);
    });

    it('긴급 알림에 중복된 수신자가 있으면 한 번만 저장하고 알려준다', async () => {
      const recipientIds = ['u_3', 'u_1', 'u_3', 'u_2', 'u_3'];
      const response = await create({ ...urgent, recipientIds }).expect(201);

      expect(response.body).toMatchObject({
        data: {
          recipients: { requested: 5, saved: 3, duplicatedIds: ['u_3'] },
        },
      });
      const saved = await db
        .getRepository(AlarmRecipient)
        .find({ order: { userId: 'ASC' } });
      expect(saved.map((r) => r.userId)).toEqual(['u_1', 'u_2', 'u_3']);
      expect(await db.getRepository(Alarm).findOneBy({})).toMatchObject({
        totalCount: 3,
      });
    });

    it('수신자 저장에 실패하면 알림도 저장하지 않는다', async () => {
      await db.query(
        `ALTER TABLE alarm_recipients ADD CONSTRAINT test_fail CHECK (user_id <> 'u_fail')`,
      );
      try {
        await create({ ...urgent, recipientIds: ['u_1', 'u_fail'] }).expect(
          500,
        );
      } finally {
        await db.query(
          'ALTER TABLE alarm_recipients DROP CONSTRAINT test_fail',
        );
      }

      expect(await db.getRepository(Alarm).count()).toBe(0);
    });

    it('수신자는 100명까지 지정할 수 있다', async () => {
      const recipientIds = Array.from({ length: 101 }, (_, i) => `u_${i}`);

      await create({ ...urgent, recipientIds }).expect(400);
      await create({
        ...urgent,
        recipientIds: recipientIds.slice(0, 100),
      }).expect(201);
    });

    it.each([
      [
        '정의되지 않은 종류',
        { ...bulk, type: 'SMS' },
        'type',
        '종류는 BULK 또는 URGENT여야 합니다.',
      ],
      [
        '제목이 없는',
        { ...bulk, title: undefined },
        'title',
        '제목은 필수이며 문자열이어야 합니다.',
      ],
      [
        '공백뿐인 제목',
        { ...bulk, title: ' ' },
        'title',
        '제목은 비워둘 수 없습니다.',
      ],
      [
        '100자를 넘는 제목',
        { ...bulk, title: '가'.repeat(101) },
        'title',
        '제목은 100자까지 입력할 수 있습니다.',
      ],
      ['빈 본문', { ...bulk, body: '' }, 'body', '본문은 비워둘 수 없습니다.'],
      [
        '2,000자를 넘는 본문',
        { ...bulk, body: '가'.repeat(2001) },
        'body',
        '본문은 2,000자까지 입력할 수 있습니다.',
      ],
      [
        '수신자가 없는 긴급',
        { ...bulk, type: 'URGENT' },
        'recipientIds',
        '긴급 알림은 수신자 ID 목록이 필요합니다.',
      ],
      [
        '빈 수신자 목록',
        { ...urgent, recipientIds: [] },
        'recipientIds',
        '수신자를 1명 이상 지정해야 합니다.',
      ],
      [
        '문자열이 아닌 수신자',
        { ...urgent, recipientIds: [1] },
        'recipientIds',
        '수신자 ID는 문자열이어야 합니다.',
      ],
      [
        '수신자를 지정한 대량',
        { ...urgent, type: 'BULK' },
        'recipientIds',
        '대량 알림에는 수신자를 지정할 수 없습니다.',
      ],
      [
        '필드 이름이 잘못된',
        { ...bulk, titel: '오타' },
        'titel',
        '사용할 수 없는 필드입니다.',
      ],
    ])('%s 요청은 이유와 함께 거부한다', async (_, body, field, reason) => {
      const response = await create(body).expect(400);

      expect(response.body).toMatchObject({
        success: false,
        error: { code: 'VALIDATION_FAILED', details: [{ field, reason }] },
      });
      expect(await db.getRepository(Alarm).count()).toBe(0);
    });
  });

  describe('GET /alarms/:id', () => {
    it('상태와 발송 건수를 응답한다', async () => {
      const { id } = await db.getRepository(Alarm).save({
        ...bulk,
        type: 'BULK',
        status: 'SENDING',
        totalCount: 10,
        sentCount: 7,
      });

      const response = await get('/alarms/' + id).expect(200);

      expect(response.body).toMatchObject({
        success: true,
        data: {
          id,
          ...bulk,
          status: 'SENDING',
          counts: { total: 10, sent: 7, failed: 0, canceled: 0, duplicated: 0 },
          cancelRequestedAt: null,
          failures: [],
        },
      });
    });

    it('실패한 수신자만 세고, 외부 API의 코드는 우리 코드로 바꿔 많은 순으로 응답한다', async () => {
      const save = async (recipients: Partial<AlarmRecipient>[]) => {
        const { id } = await db
          .getRepository(Alarm)
          .save({ ...bulk, type: 'BULK', status: 'SENDING', failedCount: 5 });
        await db.getRepository(AlarmRecipient).insert(
          recipients.map((recipient, index) => ({
            alarmId: id,
            userId: `u_${index}`,
            ...recipient,
          })),
        );
        return id;
      };
      const id = await save([
        { status: 'FAILED', errorCode: 'UNKNOWN_RECIPIENT' },
        { status: 'FAILED', errorCode: 'RESULT_UNCONFIRMED' },
        { status: 'FAILED', errorCode: 'RECIPIENT_BLOCKED' },
        { status: 'FAILED', errorCode: 'RECIPIENT_BLOCKED' },
        { status: 'FAILED', errorCode: 'INTERNAL_ERROR' },
        { status: 'FAILED', errorCode: 'SERVICE_UNAVAILABLE' },
        { status: 'FAILED', errorCode: 'TimeoutError' },
        { status: 'PENDING', errorCode: 'INTERNAL_ERROR' },
        { status: 'SENT' },
      ]);
      await save([{ status: 'FAILED', errorCode: 'RECIPIENT_BLOCKED' }]);

      const response = await get('/alarms/' + id).expect(200);

      expect(response.body).toMatchObject({
        data: {
          // 저장된 건수(5)가 늦어도 이유별 합과 일치
          counts: { failed: 7 },
          failures: [
            { code: 'SEND_FAILED', count: 3 },
            { code: 'RECIPIENT_BLOCKED', count: 2 },
            { code: 'RECIPIENT_NOT_FOUND', count: 1 },
            { code: 'RESULT_UNCONFIRMED', count: 1 },
          ],
        },
      });
    });

    it('취소를 요청한 시각을 응답한다', async () => {
      const { id } = await db
        .getRepository(Alarm)
        .save({ ...bulk, type: 'BULK', status: 'SENDING' });
      await request(app.getHttpServer())
        .post(`/alarms/${id}/cancel`)
        .expect(202);

      const response = await get('/alarms/' + id).expect(200);

      expect(response.body).toMatchObject({
        data: {
          status: 'CANCELING',
          cancelRequestedAt: expect.stringMatching(/Z$/) as string,
          finishedAt: null,
        },
      });
    });

    it('없는 알림은 404로 응답한다', async () => {
      const response = await get('/alarms/' + randomUUID()).expect(404);

      expect(response.body).toMatchObject({
        error: { code: 'ALARM_NOT_FOUND' },
      });
    });

    it('형식이 잘못된 id는 400으로 응답한다', async () => {
      const response = await get('/alarms/1').expect(400);

      expect(response.body).toMatchObject({
        error: { code: 'VALIDATION_FAILED', details: [{ field: 'id' }] },
      });
    });
  });

  describe('GET /alarms', () => {
    type Page = {
      alarms: { id: string; title: string }[];
      nextCursor: string | null;
    };
    const list = async (query: object) => {
      const response = await get('/alarms').query(query).expect(200);
      return (response.body as { data: Page }).data;
    };

    it.each([
      ['생성 시각이 모두 같을 때', 0],
      ['같은 밀리초 안에서 생성됐을 때', 1],
    ])('%s도 중복이나 누락 없이 이어서 조회한다', async (_, microseconds) => {
      await db.query(
        `INSERT INTO alarms (type, title, body, created_at)
         SELECT 'BULK', n::text, '내용', timestamptz '2026-12-30' + n * $1 * interval '1 microsecond'
         FROM generate_series(1, 5) n`,
        [microseconds],
      );

      const first = await list({ limit: 2 });
      await create(bulk).expect(201);
      const second = await list({ limit: 2, cursor: first.nextCursor });
      const third = await list({ limit: 2, cursor: second.nextCursor });

      const titles = [first, second, third].flatMap((p) =>
        p.alarms.map((a) => a.title),
      );
      expect(titles.sort()).toEqual(['1', '2', '3', '4', '5']);
      expect(third.nextCursor).toBeNull();
    });

    it('최근에 만든 알림부터, 지정한 상태만 조회한다', async () => {
      const save = (title: string, status: AlarmStatus, createdAt: string) =>
        db.getRepository(Alarm).save({
          type: 'BULK',
          title,
          body: '내용',
          status,
          createdAt: new Date(createdAt),
        });
      await save('이전', 'SENDING', '2026-12-28');
      await save('최근', 'SENDING', '2026-12-30');
      await save('다른 상태', 'DRAFT', '2026-12-29');

      const { alarms } = await list({ status: 'SENDING' });

      expect(alarms.map((a) => a.title)).toEqual(['최근', '이전']);
    });

    it.each([
      ['status', 'DONE'],
      ['limit', '0'],
      ['limit', '101'],
      ['limit', 'abc'],
      ['cursor', 'abc'],
    ])('%s=%s 요청은 거부한다', async (field, value) => {
      const response = await get('/alarms')
        .query({ [field]: value })
        .expect(400);

      expect(response.body).toMatchObject({
        error: { code: 'VALIDATION_FAILED', details: [{ field }] },
      });
    });
  });
});
