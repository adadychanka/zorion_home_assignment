import { sql, type Kysely } from 'kysely';

/**
 * One row per idempotency key: the outcome of a business-level transfer request.
 * Rejections (insufficient funds, self-transfer, unknown account) are stored too, so a
 * retry with the same key replays them and a reused key with other data gets 409.
 * No FKs to accounts: a rejected "account not found" request references a missing id.
 */
export async function up(db: Kysely<unknown>): Promise<void> {
  await db.schema
    .createTable('transfers')
    .addColumn('id', 'uuid', (col) => col.primaryKey().defaultTo(sql`uuidv7()`))
    .addColumn('idempotency_key', 'text', (col) => col.notNull())
    .addColumn('from_account_id', 'text', (col) => col.notNull())
    .addColumn('to_account_id', 'text', (col) => col.notNull())
    .addColumn('amount', 'bigint', (col) => col.notNull())
    .addColumn('status', 'text', (col) => col.notNull())
    .addColumn('reason', 'text')
    .addColumn('created_at', 'timestamptz', (col) => col.notNull().defaultTo(sql`now()`))
    // The race guard for idempotency: a second INSERT of the same key waits for the first
    // transaction, then conflicts.
    .addUniqueConstraint('transfers_idempotency_key_unique', ['idempotency_key'])
    .addCheckConstraint('transfers_amount_positive', sql`amount > 0`)
    .addCheckConstraint('transfers_status_valid', sql`status IN ('completed', 'rejected')`)
    .addCheckConstraint(
      'transfers_reason_matches_status',
      sql`(status = 'completed') = (reason IS NULL)`,
    )
    .execute();

  // Default privileges give app SELECT/INSERT/UPDATE/DELETE on every new table.
  // Transfers are immutable records; accounts are created by seeds/migrations only.
  await sql`REVOKE UPDATE, DELETE, TRUNCATE ON transfers FROM app`.execute(db);
  await sql`REVOKE INSERT, DELETE, TRUNCATE ON accounts FROM app`.execute(db);
}

export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`GRANT INSERT, DELETE ON accounts TO app`.execute(db);
  await db.schema.dropTable('transfers').execute();
}
