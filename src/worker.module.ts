import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { WorkerEnv, validateEnv } from './config/env';
import { DatabaseModule } from './database/database.module';
import { AlarmFinisher } from './dispatch/alarm-finisher';
import { Dispatcher } from './dispatch/dispatcher';
import { MessageSender } from './dispatch/message-sender';
import { RateLimiter } from './dispatch/rate-limiter';
import { RecipientLoader } from './dispatch/recipient-loader';
import { ResultChecker } from './dispatch/result-checker';
import { MessagingClient } from './messaging/messaging-client';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: (raw) => validateEnv(WorkerEnv, raw),
    }),
    DatabaseModule,
  ],
  providers: [
    Dispatcher,
    RecipientLoader,
    MessageSender,
    RateLimiter,
    ResultChecker,
    AlarmFinisher,
    MessagingClient,
  ],
})
export class WorkerModule {}
