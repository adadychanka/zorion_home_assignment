import { randomUUID } from 'node:crypto';
import { sql, type Kysely } from 'kysely';
import type { DB } from '../../src/db/db.types';

type Ids<B extends readonly number[]> = { -readonly [K in keyof B]: string };

/**
 * Inserts one account per balance and returns the ids in the same order. A literal list
 * keeps its length in the type, so destructuring needs no `!`:
 * `const [from, to] = await createAccounts(db, [100, 0])`.
 */
export async function createAccounts<const B extends readonly number[]>(
  db: Kysely<DB>,
  balances: B,
): Promise<Ids<B>> {
  const rows = balances.map((balance) => ({ id: `acc_${randomUUID()}`, balance }));
  await db.insertInto('accounts').values(rows).execute();
  return rows.map((row) => row.id) as unknown as Ids<B>;
}

export async function readBalance(db: Kysely<DB>, id: string): Promise<number> {
  const row = await db
    .selectFrom('accounts')
    .select('balance')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return row.balance;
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

/** `::bigint` — pg returns SUM(bigint) as numeric, i.e. a string. */
export async function totalBalance(db: Kysely<DB>, ids?: readonly string[]): Promise<number> {
  const filter = ids === undefined ? sql`` : sql`WHERE id IN (${sql.join([...ids])})`;
  const { rows } = await sql<{
    total: number;
  }>`SELECT coalesce(sum(balance), 0)::bigint AS total FROM accounts ${filter}`.execute(db);
  return rows[0]?.total ?? 0;
}

/** How many stored transfers carry this idempotency key (0 or 1). */
export async function rowsForKey(db: Kysely<DB>, key: string): Promise<number> {
  const rows = await db
    .selectFrom('transfers')
    .select('id')
    .where('idempotency_key', '=', key)
    .execute();
  return rows.length;
}
