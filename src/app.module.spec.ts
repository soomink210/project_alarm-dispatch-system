import { Test } from '@nestjs/testing';
import { AppModule } from './app.module';

describe('AppModule', () => {
  // 모듈 연결 오류를 실행 전에 테스트에서 발견하기 위함
  it('모듈 구성에 문제가 없으면 앱이 초기화된다', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    const app = moduleRef.createNestApplication();

    await expect(app.init()).resolves.toBeDefined();

    await app.close();
  });
});
