import { sql, type Kysely } from 'kysely';

/**
 * Balances are read into JS numbers (int8 → Number). Above 2^53 − 1 the value is no longer
 * exact and parseInt8 refuses it, which would make the account unreadable. decideOutcome
 * rejects such credits; this CHECK is the backstop.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('accounts')
    .addCheckConstraint('accounts_balance_max_safe_integer', sql`balance <= 9007199254740991`)
    .execute();
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .alterTable('accounts')
    .dropConstraint('accounts_balance_max_safe_integer')
    .execute();
}
