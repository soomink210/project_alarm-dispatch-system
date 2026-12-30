import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/database/database.options';

function databaseUrl(name: string): string {
  return new URL(`/${name}`, process.env.DATABASE_URL).toString();
}

export async function createTestDatabase(name: string): Promise<DataSource> {
  const admin = new DataSource({
    type: 'postgres',
    url: databaseUrl('postgres'),
  });
  await admin.initialize();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.destroy();

  const db = new DataSource(databaseOptions(databaseUrl(name)));
  await db.initialize();
  await db.runMigrations();
  return db;
}
