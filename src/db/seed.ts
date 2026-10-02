import type { Kysely } from 'kysely';
import type { DB } from './db.types';

export const SEED_ACCOUNTS: readonly { id: string; balance: number }[] = Array.from(
  { length: 10 },
  (_, i) => ({ id: `acc_${String(i + 1)}`, balance: 1000 }),
);

/** Idempotent: existing accounts keep their current balance. */
export async function seedAccounts(db: Kysely<DB>): Promise<void> {
  await db
    .insertInto('accounts')
    .values([...SEED_ACCOUNTS])
    .onConflict((oc) => oc.column('id').doNothing())
    .execute();
}
