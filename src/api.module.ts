import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { AlarmsModule } from './alarms/alarms.module';
import { ErrorFilter } from './common/error.filter';
import { ResponseInterceptor } from './common/response.interceptor';
import { validationPipe } from './common/validation.pipe';
import { ApiEnv, validateEnv } from './config/env';
import { DatabaseModule } from './database/database.module';
import { HealthController } from './health/health.controller';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: (raw) => validateEnv(ApiEnv, raw),
    }),
    DatabaseModule,
    AlarmsModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_FILTER, useClass: ErrorFilter },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_PIPE, useValue: validationPipe },
  ],
})
export class ApiModule {}
