import { DataSource } from 'typeorm';
import { DatabaseEnv, validateEnv } from '../config/env';
import { databaseOptions } from './database.options';

export default new DataSource(
  databaseOptions(validateEnv(DatabaseEnv, process.env).DATABASE_URL),
);
