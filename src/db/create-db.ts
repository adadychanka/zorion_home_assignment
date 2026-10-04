import { Logger } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import { pgTypes } from './pg-types';

const logger = new Logger('Database');

export interface CreateDbOptions {
  connectionString: string;
  poolMax?: number;
  logQueries?: boolean;
  /** Max wait for a pool connection; an exhausted pool fails fast (→ 503). */
  connectTimeoutMs?: number;
  /** Max wait for a row lock (hot account) → 55P03 → 503. */
  lockTimeoutMs?: number;
  /** Max runtime of one statement → 57014 → 503. */
  statementTimeoutMs?: number;
  /** A process stuck mid-transaction loses its connection and releases its row locks. */
  idleInTransactionTimeoutMs?: number;
}

export function createDb<T>(options: CreateDbOptions): Kysely<T> {
  const pool = new Pool({
    connectionString: options.connectionString,
    max: options.poolMax ?? 10,
    connectionTimeoutMillis: options.connectTimeoutMs ?? 5_000,
    // Sent as session settings on connect; undefined leaves the server default.
    lock_timeout: options.lockTimeoutMs,
    statement_timeout: options.statementTimeoutMs,
    idle_in_transaction_session_timeout: options.idleInTransactionTimeoutMs,
    types: pgTypes,
  });
  // An idle client can fail (e.g. the DB restarts). Without a listener the pool's
  // 'error' event crashes the process; with one, the pool reconnects on the next query.
  pool.on('error', (error) => {
    logger.error(`idle client error: ${error.message}`, error.stack);
  });
  return new Kysely<T>({
    dialect: new PostgresDialect({ pool }),
    // Errors are logged once, by the HTTP exception filter.
    log: options.logQueries ? ['query'] : [],
  });
}
