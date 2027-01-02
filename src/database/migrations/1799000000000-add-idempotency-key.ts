import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddIdempotencyKey1799000000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE alarms
        ADD COLUMN idempotency_key text,
        ADD COLUMN request_hash text,
        ADD CONSTRAINT uq_alarms_idempotency_key UNIQUE (idempotency_key)
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE alarms DROP COLUMN idempotency_key, DROP COLUMN request_hash',
    );
  }
}
