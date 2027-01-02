import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { AlarmRecipient } from '../src/alarms/entities/alarm-recipient.entity';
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
      const messaging = app.get(MessagingClient);
      jest
        .spyOn(messaging, 'findUsers')
        .mockResolvedValue({ userIds: ['u_1'], nextCursor: null });
      const send = jest
        .spyOn(messaging, 'send')
        .mockResolvedValue({ type: 'SENT', messageId: 'm_1' });
      return { app, db, send };
    };

    const waitUntil = async (condition: () => boolean | Promise<boolean>) => {
      while (!(await condition())) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    };

    const isSent = (db: DataSource) => () =>
      db.getRepository(AlarmRecipient).existsBy({ status: 'SENT' });

    const saveUrgentAlarm = async (db: DataSource) => {
      const { id } = await db.getRepository(Alarm).save({
        type: 'URGENT',
        title: '제목',
        body: '본문',
        status: 'SENDING',
        startedAt: new Date(),
      });
      const recipients = db.getRepository(AlarmRecipient);
      await recipients.insert({ alarmId: id, userId: 'u_1' });
    };

    it('대기 중에 종료 요청을 받아도 바로 끝나고 DB 연결을 닫는다', async () => {
      const { app, db } = await startWorker();
      await app.init();

      const startedAt = Date.now();
      await app.close();

      expect(Date.now() - startedAt).toBeLessThan(500);
      expect(db.isInitialized).toBe(false);
    });

    it('오류가 나도 멈추지 않고 시작된 대량 알림을 저장하고 발송한다', async () => {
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
      await waitUntil(isSent(db));

      await app.close();
    });

    it('수신자를 저장하는 동안에도 긴급 알림을 발송한다', async () => {
      const { app, db } = await startWorker();
      let finishLoading = () => {};
      jest
        .spyOn(app.get(RecipientLoader), 'prepareNext')
        .mockReturnValueOnce(
          new Promise((resolve) => (finishLoading = () => resolve(true))),
        );
      await saveUrgentAlarm(db);

      await app.init();
      await waitUntil(isSent(db));

      finishLoading();
      await app.close();
    });

    it('멈춘 발송과 결과를 모르는 발송까지 확인한 뒤 알림을 완료한다', async () => {
      const { app, db } = await startWorker();
      jest
        .spyOn(app.get(MessagingClient), 'findSentMessages')
        .mockResolvedValue([{ messageId: 'm_1', sentAt: new Date() }]);
      await saveUrgentAlarm(db);
      const [{ id }] = await db.getRepository(Alarm).find();
      await db.getRepository(AlarmRecipient).insert([
        {
          alarmId: id,
          userId: 'u_2',
          status: 'SENDING',
          lockedBy: '종료된 워커',
          lockedUntil: new Date(0),
        },
        {
          alarmId: id,
          userId: 'u_3',
          status: 'UNKNOWN',
          unknownSince: new Date(),
        },
      ]);

      await app.init();
      await waitUntil(() =>
        db.getRepository(Alarm).existsBy({ status: 'COMPLETED', sentCount: 3 }),
      );

      await app.close();
    }, 15_000);

    it('종료 요청을 받으면 보내던 메시지의 결과를 저장하고 끝낸다', async () => {
      const { app, db, send } = await startWorker();
      let respond = () => {};
      send.mockReturnValue(
        new Promise((resolve) => {
          respond = () => resolve({ type: 'SENT', messageId: 'm_1' });
        }),
      );
      await saveUrgentAlarm(db);
      await app.init();
      await waitUntil(() => send.mock.calls.length > 0);

      const closed = app.close();
      setTimeout(respond, 200);
      await closed;

      // 종료하면서 닫힌 연결을 다시 열어 저장된 결과 확인
      await db.initialize();
      expect(await isSent(db)()).toBe(true);
      await db.destroy();
    });
  });
});
