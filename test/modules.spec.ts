import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { Alarm } from '../src/alarms/entities/alarm.entity';
import { ApiModule } from '../src/api.module';
import { RecipientLoader } from '../src/dispatch/recipient-loader';
import { MessagingClient } from '../src/messaging/messaging-client';
import { WorkerModule } from '../src/worker.module';
import { createTestDatabase } from './test-database';

describe('모듈 구성', () => {
  it('api는 DB에 연결하고, 종료하면 연결을 닫는다', async () => {
    const app = await Test.createTestingModule({
      imports: [ApiModule],
    }).compile();
    await app.init();
    const db = app.get(DataSource);

    await expect(db.query('SELECT 1 AS ok')).resolves.toEqual([{ ok: 1 }]);

    await app.close();
    expect(db.isInitialized).toBe(false);
  });

  describe('worker', () => {
    // 워커는 시작하면 바로 알림을 처리하므로, 실행 중인 DB 대신 테스트용 DB 사용
    const startWorker = async () => {
      const db = await createTestDatabase('alarm_test_modules');
      const app = await Test.createTestingModule({ imports: [WorkerModule] })
        .overrideProvider(DataSource)
        .useValue(db)
        .compile();
      jest
        .spyOn(app.get(MessagingClient), 'findUsers')
        .mockResolvedValue({ userIds: ['u_1'], nextCursor: null });
      return { app, db };
    };

    const waitUntilSending = async (db: DataSource) => {
      while (!(await db.getRepository(Alarm).existsBy({ status: 'SENDING' }))) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };

    it('대기 중에 종료 요청을 받아도 바로 끝나고 DB 연결을 닫는다', async () => {
      const { app, db } = await startWorker();
      await app.init();

      const startedAt = Date.now();
      await app.close();

      expect(Date.now() - startedAt).toBeLessThan(500);
      expect(db.isInitialized).toBe(false);
    });

    it('오류가 나도 멈추지 않고 시작된 대량 알림의 수신자를 저장한다', async () => {
      const { app, db } = await startWorker();
      jest
        .spyOn(app.get(RecipientLoader), 'prepareNext')
        .mockRejectedValueOnce(new Error('DB 연결 끊김'));
      await db.getRepository(Alarm).save({
        type: 'BULK',
        title: '제목',
        body: '본문',
        status: 'PREPARING',
        startedAt: new Date(),
      });

      await app.init();
      await waitUntilSending(db);

      await app.close();
    });
  });
});
