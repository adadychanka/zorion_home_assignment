import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import { pgTypes } from './pg-types';

export interface CreateDbOptions {
  connectionString: string;
  poolMax?: number;
  logQueries?: boolean;
}

export function createDb<T>(options: CreateDbOptions): Kysely<T> {
  const pool = new Pool({
    connectionString: options.connectionString,
    max: options.poolMax ?? 10,
    // Without it, an unreachable host or an exhausted pool makes callers wait forever.
    connectionTimeoutMillis: 5_000,
    types: pgTypes,
  });
  // An idle client can fail (e.g. the DB restarts). Without a listener the pool's
  // 'error' event crashes the process; with one, the pool reconnects on the next query.
  pool.on('error', (error) => {
    console.error('pg pool: idle client error', error);
  });
  return new Kysely<T>({
    dialect: new PostgresDialect({ pool }),
    log: options.logQueries ? ['query', 'error'] : ['error'],
  });
}
