import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from './config/env';
import { DatabaseModule } from './database/database.module';
import { Dispatcher } from './dispatch/dispatcher';
import { RecipientLoader } from './dispatch/recipient-loader';
import { MessagingClient } from './messaging/messaging-client';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    DatabaseModule,
  ],
  providers: [Dispatcher, RecipientLoader, MessagingClient],
})
export class WorkerModule {}
