import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { ApiModule } from '../src/api.module';
import { setupSwagger } from '../src/common/swagger';
import { createTestDatabase } from './test-database';

export async function createTestApp(databaseName: string) {
  const db = await createTestDatabase(databaseName);
  const moduleRef = await Test.createTestingModule({ imports: [ApiModule] })
    .overrideProvider(DataSource)
    .useValue(db)
    .compile();
  const app: INestApplication<App> = moduleRef.createNestApplication({
    logger: false,
  });
  setupSwagger(app);
  await app.listen(0);
  return { app, db };
}
