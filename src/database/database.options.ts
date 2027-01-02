import type { DataSourceOptions } from 'typeorm';
import { AlarmRecipient } from '../alarms/entities/alarm-recipient.entity';
import { Alarm } from '../alarms/entities/alarm.entity';
import { CreateTables1798600000000 } from './migrations/1798600000000-create-tables';
import { AddActiveAlarmsIndex1798700000000 } from './migrations/1798700000000-add-active-alarms-index';
import { AddUnknownSince1798800000000 } from './migrations/1798800000000-add-unknown-since';
import { AddCancelRequestedAt1798900000000 } from './migrations/1798900000000-add-cancel-requested-at';
import { AddIdempotencyKey1799000000000 } from './migrations/1799000000000-add-idempotency-key';

export function databaseOptions(url: string): DataSourceOptions {
  return {
    type: 'postgres',
    url,
    entities: [Alarm, AlarmRecipient],
    migrations: [
      CreateTables1798600000000,
      AddActiveAlarmsIndex1798700000000,
      AddUnknownSince1798800000000,
      AddCancelRequestedAt1798900000000,
      AddIdempotencyKey1799000000000,
    ],
    synchronize: false,
    uuidExtension: 'pgcrypto',
    installExtensions: false,
  };
}
