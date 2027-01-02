import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddUnknownSince1798800000000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      ALTER TABLE alarm_recipients ADD COLUMN unknown_since timestamptz;
      UPDATE alarm_recipients SET unknown_since = now() WHERE status = 'UNKNOWN';
      ALTER TABLE alarm_recipients ADD CONSTRAINT chk_recipients_unknown
        CHECK ((status = 'UNKNOWN') = (unknown_since IS NOT NULL));
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(
      'ALTER TABLE alarm_recipients DROP COLUMN unknown_since',
    );
  }
}
