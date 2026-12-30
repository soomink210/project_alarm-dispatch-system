import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTables1798600000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE alarms (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        type            text NOT NULL,
        title           text NOT NULL,
        body            text NOT NULL,
        status          text NOT NULL DEFAULT 'DRAFT',
        user_cursor     text,
        locked_by       text,
        locked_until    timestamptz,
        total_count     int NOT NULL DEFAULT 0,
        sent_count      int NOT NULL DEFAULT 0,
        failed_count    int NOT NULL DEFAULT 0,
        canceled_count  int NOT NULL DEFAULT 0,
        duplicate_count int NOT NULL DEFAULT 0,
        created_at      timestamptz NOT NULL DEFAULT now(),
        started_at      timestamptz,
        finished_at     timestamptz,
        CONSTRAINT chk_alarms_type CHECK (type IN ('BULK', 'URGENT')),
        CONSTRAINT chk_alarms_status CHECK (status IN
          ('DRAFT', 'PREPARING', 'SENDING', 'COMPLETED', 'CANCELING', 'CANCELED'))
      );
      CREATE INDEX idx_alarms_created ON alarms (created_at, id);

      CREATE TABLE alarm_recipients (
        alarm_id         uuid NOT NULL,
        user_id          text NOT NULL,
        status           text NOT NULL DEFAULT 'PENDING',
        attempt_count    int NOT NULL DEFAULT 0,
        next_attempt_at  timestamptz NOT NULL DEFAULT now(),
        locked_by        text,
        locked_until     timestamptz,
        message_id       text,
        error_code       text,
        duplicate_status text NOT NULL DEFAULT 'NONE',
        sent_at          timestamptz,
        PRIMARY KEY (alarm_id, user_id),
        CONSTRAINT fk_recipients_alarm FOREIGN KEY (alarm_id) REFERENCES alarms (id),
        CONSTRAINT chk_recipients_status CHECK (status IN
          ('PENDING', 'SENDING', 'UNKNOWN', 'SENT', 'FAILED', 'CANCELED')),
        CONSTRAINT chk_recipients_duplicate_status CHECK (duplicate_status IN
          ('NONE', 'SUSPECTED', 'CONFIRMED')),
        CONSTRAINT chk_recipients_lock CHECK
          ((status = 'SENDING') = (locked_until IS NOT NULL))
      );
      CREATE INDEX idx_recipients_pending
        ON alarm_recipients (alarm_id, next_attempt_at) WHERE status = 'PENDING';
      CREATE INDEX idx_recipients_sending
        ON alarm_recipients (locked_until) WHERE status = 'SENDING';
      CREATE INDEX idx_recipients_unknown
        ON alarm_recipients (next_attempt_at) WHERE status = 'UNKNOWN';

      CREATE TABLE delivery_events (
        id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        alarm_id   uuid NOT NULL,
        user_id    text NOT NULL,
        type       text NOT NULL,
        error_code text,
        created_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (alarm_id, user_id) REFERENCES alarm_recipients (alarm_id, user_id)
      );
      CREATE INDEX idx_delivery_events_recipient
        ON delivery_events (alarm_id, user_id);

      CREATE TABLE rate_limits (
        name         text PRIMARY KEY,
        next_slot_at timestamptz NOT NULL DEFAULT now()
      );
      INSERT INTO rate_limits (name) VALUES ('message');
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'DROP TABLE rate_limits, delivery_events, alarm_recipients, alarms',
    );
  }
}
