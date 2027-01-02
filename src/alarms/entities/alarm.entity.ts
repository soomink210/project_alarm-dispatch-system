import {
  Check,
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type { AlarmStatus, AlarmType } from './alarm-status';

@Entity('alarms')
@Check('chk_alarms_type', `type IN ('BULK', 'URGENT')`)
@Check(
  'chk_alarms_status',
  `status IN ('DRAFT', 'PREPARING', 'SENDING', 'COMPLETED', 'CANCELING', 'CANCELED')`,
)
@Unique('uq_alarms_idempotency_key', ['idempotencyKey'])
@Index('idx_alarms_created', ['createdAt', 'id'])
@Index('idx_alarms_active', ['startedAt'], {
  where: `status IN ('PREPARING', 'SENDING', 'CANCELING')`,
})
export class Alarm {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'text' })
  type!: AlarmType;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text' })
  body!: string;

  @Column({ type: 'text', default: 'DRAFT' })
  status!: AlarmStatus;

  @Column({ name: 'idempotency_key', type: 'text', nullable: true })
  idempotencyKey!: string | null;

  @Column({ name: 'request_hash', type: 'text', nullable: true })
  requestHash!: string | null;

  @Column({ name: 'user_cursor', type: 'text', nullable: true })
  userCursor!: string | null;

  @Column({ name: 'locked_by', type: 'text', nullable: true })
  lockedBy!: string | null;

  @Column({ name: 'locked_until', type: 'timestamptz', nullable: true })
  lockedUntil!: Date | null;

  @Column({ name: 'total_count', type: 'int', default: 0 })
  totalCount!: number;

  @Column({ name: 'sent_count', type: 'int', default: 0 })
  sentCount!: number;

  @Column({ name: 'failed_count', type: 'int', default: 0 })
  failedCount!: number;

  @Column({ name: 'canceled_count', type: 'int', default: 0 })
  canceledCount!: number;

  @Column({ name: 'duplicate_count', type: 'int', default: 0 })
  duplicateCount!: number;

  @Column({ name: 'created_at', type: 'timestamptz', default: () => 'now()' })
  createdAt!: Date;

  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt!: Date | null;

  @Column({ name: 'cancel_requested_at', type: 'timestamptz', nullable: true })
  cancelRequestedAt!: Date | null;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt!: Date | null;
}
