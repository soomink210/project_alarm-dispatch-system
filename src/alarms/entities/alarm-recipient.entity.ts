import {
  Check,
  Column,
  Entity,
  ForeignKey,
  Index,
  PrimaryColumn,
} from 'typeorm';
import type { DuplicateStatus, RecipientStatus } from './alarm-status';
import { Alarm } from './alarm.entity';

@Entity('alarm_recipients')
@Check(
  'chk_recipients_status',
  `status IN ('PENDING', 'SENDING', 'UNKNOWN', 'SENT', 'FAILED', 'CANCELED')`,
)
@Check(
  'chk_recipients_duplicate_status',
  `duplicate_status IN ('NONE', 'SUSPECTED', 'CONFIRMED')`,
)
@Check(
  'chk_recipients_lock',
  `(status = 'SENDING') = (locked_until IS NOT NULL)`,
)
@Check(
  'chk_recipients_unknown',
  `(status = 'UNKNOWN') = (unknown_since IS NOT NULL)`,
)
@Index('idx_recipients_pending', ['alarmId', 'nextAttemptAt'], {
  where: `status = 'PENDING'`,
})
@Index('idx_recipients_sending', ['lockedUntil'], {
  where: `status = 'SENDING'`,
})
@Index('idx_recipients_unknown', ['nextAttemptAt'], {
  where: `status = 'UNKNOWN'`,
})
export class AlarmRecipient {
  @PrimaryColumn({ name: 'alarm_id', type: 'uuid' })
  @ForeignKey(() => Alarm, { name: 'fk_recipients_alarm' })
  alarmId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'text' })
  userId!: string;

  @Column({ type: 'text', default: 'PENDING' })
  status!: RecipientStatus;

  @Column({ name: 'attempt_count', type: 'int', default: 0 })
  attemptCount!: number;

  @Column({
    name: 'next_attempt_at',
    type: 'timestamptz',
    default: () => 'now()',
  })
  nextAttemptAt!: Date;

  @Column({ name: 'locked_by', type: 'text', nullable: true })
  lockedBy!: string | null;

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil!: Date | null;

  @Column({ name: 'unknown_since', type: 'timestamptz', nullable: true })
  unknownSince!: Date | null;

  @Column({ name: 'message_id', type: 'text', nullable: true })
  messageId!: string | null;

  @Column({ name: 'error_code', type: 'text', nullable: true })
  errorCode!: string | null;

  @Column({ name: 'duplicate_status', type: 'text', default: 'NONE' })
  duplicateStatus!: DuplicateStatus;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt!: Date | null;
}
