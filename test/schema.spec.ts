import type { DataSource } from 'typeorm';
import { AlarmRecipient } from '../src/alarms/entities/alarm-recipient.entity';
import { Alarm } from '../src/alarms/entities/alarm.entity';
import { createTestDatabase } from './test-database';

describe('DB 스키마', () => {
  let db: DataSource;
  let alarmId: string;

  beforeAll(async () => {
    db = await createTestDatabase('alarm_test_schema');
  });

  afterAll(() => db.destroy());

  beforeEach(async () => {
    const alarm = await db
      .getRepository(Alarm)
      .save({ type: 'BULK', title: '제목', body: '내용' });
    alarmId = alarm.id;
  });

  it('엔티티와 마이그레이션 결과가 일치한다', async () => {
    const diff = await db.driver.createSchemaBuilder().log();

    expect(diff.upQueries.map((q) => q.query)).toEqual([]);
  });

  it('같은 알림에 같은 수신자를 두 번 저장할 수 없다', async () => {
    const recipients = db.getRepository(AlarmRecipient);
    await recipients.insert({ alarmId, userId: 'u_000001' });

    await expect(
      recipients.insert({ alarmId, userId: 'u_000001' }),
    ).rejects.toThrow('duplicate key');
  });

  it.each([
    ['정의되지 않은 상태', 'DONE', 'chk_recipients_status'],
    ['만료 시각이 없는 SENDING', 'SENDING', 'chk_recipients_lock'],
    ['시작 시각이 없는 UNKNOWN', 'UNKNOWN', 'chk_recipients_unknown'],
  ])('%s는 저장할 수 없다', async (_, status, constraint) => {
    await expect(
      db.query(
        `INSERT INTO alarm_recipients (alarm_id, user_id, status) VALUES ($1, 'u_000002', $2)`,
        [alarmId, status],
      ),
    ).rejects.toThrow(constraint);
  });

  it('마이그레이션을 되돌리고 다시 적용할 수 있다', async () => {
    const tables = () =>
      db.query<unknown[]>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'migrations'`,
      );

    for (let i = 0; i < db.migrations.length; i++) await db.undoLastMigration();
    expect(await tables()).toHaveLength(0);

    await db.runMigrations();
    expect(await tables()).toHaveLength(4);
  });
});
