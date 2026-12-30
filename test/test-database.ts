import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/database/database.options';

const SERVER_URL = 'postgresql://alarm:alarm@localhost:15432';

export async function createTestDatabase(name: string): Promise<DataSource> {
  const admin = new DataSource({
    type: 'postgres',
    url: `${SERVER_URL}/postgres`,
  });
  await admin.initialize();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.destroy();

  const db = new DataSource(databaseOptions(`${SERVER_URL}/${name}`));
  await db.initialize();
  await db.runMigrations();
  return db;
}
