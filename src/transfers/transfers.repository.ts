import { Injectable } from '@nestjs/common';
import type { Insertable, Kysely, Selectable } from 'kysely';
import type { DB, Transfers } from '../db/db.types';

export type TransferRecord = Selectable<Transfers>;
export type NewTransfer = Insertable<Transfers>;

/** Stateless: every method takes the executor, so callers choose db or transaction. */
@Injectable()
export class TransfersRepository {
  findByKey(db: Kysely<DB>, key: string): Promise<TransferRecord | undefined> {
    return db
      .selectFrom('transfers')
      .selectAll()
      .where('idempotency_key', '=', key)
      .executeTakeFirst();
  }

  /** Locks rows in id order: every transaction takes locks in the same order, so no deadlock cycle. */
  lockAccounts(
    trx: Kysely<DB>,
    ids: readonly string[],
  ): Promise<{ id: string; balance: number }[]> {
    return trx
      .selectFrom('accounts')
      .select(['id', 'balance'])
      .where('id', 'in', [...ids])
      .orderBy('id')
      .forUpdate()
      .execute();
  }

  /**
   * Claims the idempotency key. Returns undefined when the key is already taken; a
   * concurrent INSERT of the same key waits here until the other transaction finishes.
   */
  insertTransfer(db: Kysely<DB>, row: NewTransfer): Promise<TransferRecord | undefined> {
    return db
      .insertInto('transfers')
      .values(row)
      .onConflict((oc) => oc.column('idempotency_key').doNothing())
      .returningAll()
      .executeTakeFirst();
  }

  /** The row is already locked FOR UPDATE, so exactly one row must change. */
  async adjustBalance(trx: Kysely<DB>, id: string, delta: number): Promise<void> {
    const result = await trx
      .updateTable('accounts')
      .set((eb) => ({ balance: eb('balance', '+', delta) }))
      .where('id', '=', id)
      .executeTakeFirst();
    if (result.numUpdatedRows !== 1n) {
      throw new Error(
        `expected to update account ${id}, updated ${String(result.numUpdatedRows)} rows`,
      );
    }
  }
}
