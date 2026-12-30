import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { ApiModule } from '../src/api.module';
import { WorkerModule } from '../src/worker.module';

describe('모듈 구성', () => {
  it.each([
    ['api', ApiModule],
    ['worker', WorkerModule],
  ])('%s는 DB에 연결하고, 종료하면 연결을 닫는다', async (_, module) => {
    const app = await Test.createTestingModule({ imports: [module] }).compile();
    await app.init();
    const db = app.get(DataSource);

    await expect(db.query('SELECT 1 AS ok')).resolves.toEqual([{ ok: 1 }]);

    await app.close();
    expect(db.isInitialized).toBe(false);
  });

  it('worker는 대기 중에 종료 요청을 받아도 바로 끝난다', async () => {
    const app = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await app.init();

    const startedAt = Date.now();
    await app.close();

    expect(Date.now() - startedAt).toBeLessThan(500);
  });
});
