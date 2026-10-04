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
  // A connection can drop at any time (DB restart, failover, pg_terminate_backend). An
  // 'error' event with no listener is an uncaught exception that kills the process.
  // pg-pool listens only on idle clients and re-emits on the pool; a checked-out client
  // (mid-transaction) has no listener, so every client gets one for its whole life. Its
  // queries fail on their own, and the pool discards the broken client on release.
  pool.on('connect', (client) => {
    client.on('error', (error) => {
      logger.warn(`database connection lost: ${error.message}`);
    });
  });
  // Idle-client errors re-emitted by the pool: already logged by the listener above.
  pool.on('error', () => undefined);
  return new Kysely<T>({
    dialect: new PostgresDialect({ pool }),
    // Errors are logged once, by the HTTP exception filter.
    log: options.logQueries ? ['query'] : [],
  });
}
