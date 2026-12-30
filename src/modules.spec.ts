import { Test } from '@nestjs/testing';
import { ApiModule } from './api.module';
import { WorkerModule } from './worker.module';

// 모듈 연결 오류를 실행 전에 테스트에서 발견하기 위함
describe('모듈 구성', () => {
  it('api가 시작되고 종료된다', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ApiModule],
    }).compile();
    const app = moduleRef.createNestApplication();

    await expect(app.init()).resolves.toBeDefined();
    await app.close();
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
