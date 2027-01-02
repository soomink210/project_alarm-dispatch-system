import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddCancelRequestedAt1798900000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE alarms ADD COLUMN cancel_requested_at timestamptz',
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('ALTER TABLE alarms DROP COLUMN cancel_requested_at');
  }
}
