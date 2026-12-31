import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AlarmRecipient } from '../src/alarms/alarm-recipient.entity';
import { Alarm } from '../src/alarms/alarm.entity';
import { ApiModule } from '../src/api.module';
import { createTestDatabase } from './test-database';

describe('알림 API', () => {
  let app: INestApplication<App>;
  let db: DataSource;

  beforeAll(async () => {
    db = await createTestDatabase('alarm_test_alarms');
    const moduleRef = await Test.createTestingModule({ imports: [ApiModule] })
      .overrideProvider(DataSource)
      .useValue(db)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(() => app.close());

  beforeEach(() => db.query('TRUNCATE alarms CASCADE'));

  const create = (body: object) =>
    request(app.getHttpServer()).post('/alarms').send(body);

  const bulk = { type: 'BULK', title: '제목', body: '내용' };
  const urgent = { ...bulk, type: 'URGENT', recipientIds: ['u_000001'] };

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
});
