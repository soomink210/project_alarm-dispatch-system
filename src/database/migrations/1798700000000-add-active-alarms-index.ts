import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddActiveAlarmsIndex1798700000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE INDEX idx_alarms_active ON alarms (started_at)
        WHERE status IN ('PREPARING', 'SENDING', 'CANCELING')
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP INDEX idx_alarms_active');
  }
}
