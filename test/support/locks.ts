import { sql, type Kysely } from 'kysely';
import type { DB } from '../../src/db/db.types';

/** Polls pg_locks until `count` backends wait for a lock (row or transaction id). */
export async function waitForLockWaiters(
  db: Kysely<DB>,
  count: number,
  timeoutMs = 5000,
): Promise<void> {
  for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
    const { rows } = await sql<{
      n: number;
    }>`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`.execute(db);
    if ((rows[0]?.n ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`fewer than ${String(count)} lock waiters after ${String(timeoutMs)} ms`);
}

export interface HeldTransaction {
  /** Ends the held transaction; resolves once it has committed or rolled back. */
  release(outcome?: 'commit' | 'rollback'): Promise<void>;
}

class RollbackSignal extends Error {}

/**
 * Runs `work` in a transaction and keeps it open (holding every lock it took) until
 * `release()` — lets a test park concurrent requests at an exact point.
 */
export async function holdTransaction(
  db: Kysely<DB>,
  work: (trx: Kysely<DB>) => Promise<void>,
): Promise<HeldTransaction> {
  let ready!: () => void;
  const isReady = new Promise<void>((resolve) => {
    ready = resolve;
  });
  let finish!: (outcome: 'commit' | 'rollback') => void;
  const gate = new Promise<'commit' | 'rollback'>((resolve) => {
    finish = resolve;
  });

  const done = db
    .transaction()
    .execute(async (trx) => {
      await work(trx);
      ready();
      if ((await gate) === 'rollback') throw new RollbackSignal();
    })
    .catch((error: unknown) => {
      if (!(error instanceof RollbackSignal)) throw error;
    });

  await Promise.race([isReady, done]); // a failing `work` surfaces here
  return {
    release: async (outcome = 'commit') => {
      finish(outcome);
      await done;
    },
  };
}

/** FOR UPDATE on the accounts, in id order — the same order the service locks them in. */
export async function lockRows(trx: Kysely<DB>, ids: readonly string[]): Promise<void> {
  await trx
    .selectFrom('accounts')
    .select('id')
    .where('id', 'in', [...ids])
    .orderBy('id')
    .forUpdate()
    .execute();
}

/** Holds row locks on the accounts until `release()`. */
export function holdRowLocks(db: Kysely<DB>, ids: readonly string[]): Promise<HeldTransaction> {
  return holdTransaction(db, (trx) => lockRows(trx, ids));
}

/**
 * Sends `count` requests while `holder` keeps its locks, waits until all of them wait on a
 * lock inside Postgres, then ends the holder with `outcome` and returns the responses in
 * order. Keep `count` below the app's pool size (DB_POOL_MAX = 10): extra requests would
 * queue in Node for a connection and never reach the lock.
 */
export async function whileHeld<T>(
  db: Kysely<DB>,
  holder: HeldTransaction,
  count: number,
  send: (i: number) => PromiseLike<T>,
  outcome: 'commit' | 'rollback' = 'commit',
): Promise<T[]> {
  // async wrapper: supertest sends only when awaited, and every request must start now.
  const pending = Array.from({ length: count }, async (_, i) => send(i));
  try {
    await waitForLockWaiters(db, count);
  } finally {
    await holder.release(outcome);
  }
  return Promise.all(pending);
}
