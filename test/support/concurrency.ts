import { randomUUID } from 'node:crypto';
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

/** `::bigint` — pg returns SUM(bigint) as numeric, i.e. a string. */
export async function totalBalance(db: Kysely<DB>, ids?: readonly string[]): Promise<number> {
  const filter = ids === undefined ? sql`` : sql`WHERE id IN (${sql.join([...ids])})`;
  const { rows } = await sql<{
    total: number;
  }>`SELECT coalesce(sum(balance), 0)::bigint AS total FROM accounts ${filter}`.execute(db);
  return rows[0]?.total ?? 0;
}

export async function createAccounts(
  db: Kysely<DB>,
  count: number,
  balance: number,
  prefix: string,
): Promise<string[]> {
  const ids = Array.from({ length: count }, (_, i) => `${prefix}_${String(i)}_${randomUUID()}`);
  await db
    .insertInto('accounts')
    .values(ids.map((id) => ({ id, balance })))
    .execute();
  return ids;
}

/** mulberry32: tiny deterministic PRNG so a failing load test can be replayed from its seed. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomInt(random: () => number, min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1));
}

export interface SentTransfer {
  from_account_id: string;
  to_account_id: string;
  amount: number;
  httpStatus: number;
}

/**
 * The reconciliation invariant: final = initial − Σ successful debits + Σ successful credits.
 * Only a 200 moves money; any other answer must have moved none.
 */
export function expectedBalances(
  initial: ReadonlyMap<string, number>,
  sent: readonly SentTransfer[],
): Map<string, number> {
  const expected = new Map(initial);
  for (const t of sent) {
    if (t.httpStatus !== 200) continue;
    expected.set(t.from_account_id, (expected.get(t.from_account_id) ?? 0) - t.amount);
    expected.set(t.to_account_id, (expected.get(t.to_account_id) ?? 0) + t.amount);
  }
  return expected;
}

export async function balancesOf(
  db: Kysely<DB>,
  ids: readonly string[],
): Promise<Map<string, number>> {
  const rows = await db
    .selectFrom('accounts')
    .select(['id', 'balance'])
    .where('id', 'in', [...ids])
    .execute();
  return new Map(rows.map((r) => [r.id, r.balance]));
}
