import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { IdempotencyConflictError } from '../common/domain-errors';
import { KYSELY } from '../db/database.module';
import type { DB } from '../db/db.types';
import { withTransactionRetry } from '../db/transaction-retry';
import { decideOutcome, REJECTION } from './transfer-outcome';
import { TransfersRepository, type TransferRecord } from './transfers.repository';

export interface TransferCommand {
  idempotency_key: string;
  from_account_id: string;
  to_account_id: string;
  amount: number;
}

/** Thrown inside the transaction to roll it back when another request owns the key. */
class KeyTakenSignal extends Error {}

function replay(record: TransferRecord, cmd: TransferCommand): TransferRecord {
  const same =
    record.from_account_id === cmd.from_account_id &&
    record.to_account_id === cmd.to_account_id &&
    record.amount === cmd.amount;
  if (!same) throw new IdempotencyConflictError();
  return record;
}

@Injectable()
export class TransfersService {
  private readonly logger = new Logger(TransfersService.name);

  constructor(
    @Inject(KYSELY) private readonly db: Kysely<DB>,
    private readonly repository: TransfersRepository,
  ) {}

  /**
   * Returns the stored outcome for the key (new or replayed). Rejections are records with
   * status 'rejected', not exceptions. Throws IdempotencyConflictError on a reused key.
   */
  async transfer(cmd: TransferCommand): Promise<TransferRecord> {
    // Fast path for ordinary retries (they arrive after the original committed): no locks.
    const existing = await this.repository.findByKey(this.db, cmd.idempotency_key);
    if (existing) return this.logCompleted(replay(existing, cmd), true);

    try {
      if (cmd.from_account_id === cmd.to_account_id) {
        return await this.recordRejection(cmd, REJECTION.SELF_TRANSFER);
      }
      const record = await withTransactionRetry(
        () => this.db.transaction().execute((trx) => this.execute(trx, cmd)),
        { logger: this.logger },
      );
      return this.logCompleted(record, false);
    } catch (error) {
      if (!(error instanceof KeyTakenSignal)) throw error;
      // A concurrent request with the same key committed first: answer with its outcome.
      const winner = await this.repository.findByKey(this.db, cmd.idempotency_key);
      if (!winner) {
        throw new Error(`key conflict without a stored transfer for ${cmd.idempotency_key}`, {
          cause: error,
        });
      }
      return this.logCompleted(replay(winner, cmd), true);
    }
  }

  findByKey(key: string): Promise<TransferRecord | undefined> {
    return this.repository.findByKey(this.db, key);
  }

  /**
   * One log line per successful request (new or replayed). Rejections are thrown as 422 by
   * the controller and logged once by the exception filter, so they are not logged here.
   */
  private logCompleted(record: TransferRecord, replayed: boolean): TransferRecord {
    if (record.status === 'completed') {
      this.logger.log(
        `transfer ${replayed ? 'replayed' : 'completed'} transfer_id=${record.id} ` +
          `idempotency_key=${JSON.stringify(record.idempotency_key)} amount=${record.amount}`,
      );
    }
    return record;
  }

  /** No accounts are touched, so no transaction: one INSERT is atomic on its own. */
  private async recordRejection(cmd: TransferCommand, reason: string): Promise<TransferRecord> {
    const record = await this.repository.insertTransfer(this.db, {
      ...cmd,
      status: 'rejected',
      reason,
    });
    if (!record) throw new KeyTakenSignal();
    return record;
  }

  /**
   * 1. lock both accounts (id order)  2. decide  3. claim the key with the FINAL outcome
   * 4. move money. The key is claimed after the decision and before any balance change,
   * so a losing duplicate rolls back without having touched balances.
   */
  private async execute(trx: Kysely<DB>, cmd: TransferCommand): Promise<TransferRecord> {
    const accounts = await this.repository.lockAccounts(trx, [
      cmd.from_account_id,
      cmd.to_account_id,
    ]);
    const from = accounts.find((a) => a.id === cmd.from_account_id);
    const to = accounts.find((a) => a.id === cmd.to_account_id);
    const outcome = decideOutcome({
      lockedAccounts: accounts.length,
      fromBalance: from?.balance,
      toBalance: to?.balance,
      amount: cmd.amount,
    });

    const record = await this.repository.insertTransfer(trx, { ...cmd, ...outcome });
    if (!record) throw new KeyTakenSignal(); // ROLLBACK: nothing has changed yet

    if (outcome.status === 'completed') {
      await this.repository.adjustBalance(trx, cmd.from_account_id, -cmd.amount);
      await this.repository.adjustBalance(trx, cmd.to_account_id, cmd.amount);
    }
    return record;
  }
}
