import { Test } from '@nestjs/testing';
import { AppModule } from './app.module';

describe('AppModule', () => {
  // 모듈 연결이 잘못되면 실행하기 전에 테스트에서 알 수 있도록 한다.
  it('모듈 구성에 문제가 없으면 앱이 초기화된다', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = moduleRef.createNestApplication();

    await expect(app.init()).resolves.toBeDefined();

    await app.close();
  });
});
