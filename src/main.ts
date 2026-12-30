import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ApiModule } from './api.module';
import type { Env } from './config/env';

async function bootstrap() {
  const app = await NestFactory.create(ApiModule);
  // SIGTERM을 받으면 처리 중인 요청을 마친 뒤 종료
  app.enableShutdownHooks();

  const config = app.get<ConfigService<Env, true>>(ConfigService);
  await app.listen(config.get('PORT', { infer: true }));
}

void bootstrap();
