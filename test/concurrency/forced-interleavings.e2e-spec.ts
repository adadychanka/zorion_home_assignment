import { randomUUID } from 'node:crypto';
import { postTransfer, statuses, transfer, type TransferBody } from '../support/api';
import { createAccounts, readBalance, rowsForKey } from '../support/db';
import { PATIENT_TIMEOUTS, useTestEnv } from '../support/env';
import { holdRowLocks, holdTransaction, lockRows, whileHeld } from '../support/locks';
import { captureWarnings } from '../support/logs';

type StoredOutcome = { status: 'completed'; reason: null } | { status: 'rejected'; reason: string };
const COMPLETED: StoredOutcome = { status: 'completed', reason: null };

/**
 * Every concurrent idempotency path, forced rather than left to timing luck: a held
 * transaction parks N requests at an exact point (confirmed through pg_locks), then commits
 * or rolls back. N stays below the production pool size (DB_POOL_MAX = 10), so every
 * request waits inside Postgres, not for a connection in Node.
 */
describe('concurrency: forced interleavings', () => {
  const env = useTestEnv({ appEnv: PATIENT_TIMEOUTS });
  const post = (body: TransferBody) => postTransfer(env.app, body);
  const balance = (id: string) => readBalance(env.admin, id);
  const rows = (key: string) => rowsForKey(env.admin, key);

  /**
   * An in-flight first request: locks both accounts and stores `stored` under the key,
   * uncommitted; a completed outcome also moves the money.
   */
  const holdKey = (body: TransferBody, stored: StoredOutcome) =>
    holdTransaction(env.admin, async (trx) => {
      await lockRows(trx, [body.from_account_id, body.to_account_id]);
      await trx
        .insertInto('transfers')
        .values({ ...body, ...stored })
        .execute();
      if (stored.status === 'completed') {
        await trx
          .updateTable('accounts')
          .set((eb) => ({ balance: eb('balance', '-', body.amount) }))
          .where('id', '=', body.from_account_id)
          .execute();
        await trx
          .updateTable('accounts')
          .set((eb) => ({ balance: eb('balance', '+', body.amount) }))
          .where('id', '=', body.to_account_id)
          .execute();
      }
    });

  it('same key, different accounts, holder commits: waiters on the key get 409, money untouched', async () => {
    const [a, b, c, d] = await createAccounts(env.admin, [1000, 1000, 1000, 1000]);
    const key = randomUUID();
    const holder = await holdKey(transfer(a, b, 10, key), COMPLETED);

    // Different accounts: each takes its own row locks, then waits on the uncommitted key.
    const responses = await whileHeld(env.admin, holder, 5, () => post(transfer(c, d, 10, key)));

    expect(statuses(responses)).toEqual([409, 409, 409, 409, 409]);
    expect(await balance(c)).toBe(1000);
    expect(await balance(d)).toBe(1000);
    expect(await rows(key)).toBe(1);
  });

  it('same key, same data, holder commits: waiters replay the holder outcome', async () => {
    const [a, b] = await createAccounts(env.admin, [1000, 1000]);
    const body = transfer(a, b, 10);
    const holder = await holdKey(body, COMPLETED);

    const responses = await whileHeld(env.admin, holder, 5, () => post(body)); // on the row locks

    expect(statuses(responses)).toEqual([200, 200, 200, 200, 200]);
    expect(await balance(a)).toBe(990); // moved once, by the holder
    expect(await rows(body.idempotency_key)).toBe(1);
  });

  it('holder rolls back: exactly one waiter executes, the rest replay it', async () => {
    const [a, b, c, d] = await createAccounts(env.admin, [1000, 1000, 1000, 1000]);
    const key = randomUUID();
    const holder = await holdKey(transfer(a, b, 10, key), COMPLETED);

    const body = transfer(c, d, 25, key);
    const responses = await whileHeld(env.admin, holder, 5, () => post(body), 'rollback');

    expect(statuses(responses)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(responses.map((r) => r.body.transfer_id as string)).size).toBe(1);
    expect(await balance(a)).toBe(1000); // holder's work was rolled back
    expect(await balance(c)).toBe(975); // executed exactly once
    expect(await rows(key)).toBe(1);
  });

  it('executes concurrent duplicates with one key exactly once', async () => {
    const [from, to] = await createAccounts(env.admin, [1000, 0]);
    const body = transfer(from, to, 100);
    // The holder locks the sender only, so every request passes the "key exists?" fast path
    // and queues on the row lock. After release one wins; the rest lose the INSERT race on
    // the key, roll back and replay the winner.
    const holder = await holdRowLocks(env.admin, [from]);

    const responses = await whileHeld(env.admin, holder, 8, () => post(body));

    expect(statuses(responses)).toEqual(Array.from({ length: 8 }, () => 200));
    expect(new Set(responses.map((r) => r.body.transfer_id as string)).size).toBe(1);
    expect(await balance(from)).toBe(900);
    expect(await balance(to)).toBe(100);
  });

  it('concurrent self-transfer duplicates store one rejection and all answer 422', async () => {
    const [s] = await createAccounts(env.admin, [100]);
    const body = transfer(s, s, 1);
    // A self-transfer takes no account locks: the holder only claims the key.
    const holder = await holdTransaction(env.admin, async (trx) => {
      await trx
        .insertInto('transfers')
        .values({ ...body, status: 'rejected', reason: 'self-transfer not allowed' })
        .execute();
    });

    const responses = await whileHeld(env.admin, holder, 8, () => post(body)); // on the key

    for (const res of responses) {
      expect(res.status).toBe(422);
      expect(res.body).toEqual({ status: 'rejected', reason: 'self-transfer not allowed' });
    }
    expect(await rows(body.idempotency_key)).toBe(1);
    expect(await balance(s)).toBe(100);
  });

  it('opposite transfers parked on the same pair complete without deadlock (production pool size)', async () => {
    const [a, b] = await createAccounts(env.admin, [1000, 1000]);
    const holder = await holdRowLocks(env.admin, [a, b]);

    // A deadlock would be retried and still end in 200s: fail on the retry warning instead.
    const { result: responses, warnings } = await captureWarnings(() =>
      whileHeld(env.admin, holder, 8, (i) =>
        post(i % 2 === 0 ? transfer(a, b, 7) : transfer(b, a, 7)),
      ),
    );

    expect(warnings.filter((w) => w.includes('retrying'))).toEqual([]);
    expect(statuses(responses)).toEqual(Array.from({ length: 8 }, () => 200));
    expect(await balance(a)).toBe(1000); // 4 × −7 and 4 × +7
    expect(await balance(b)).toBe(1000);
  });

  it('waiters replay a stored rejection even when their own decision would complete', async () => {
    const [a, b] = await createAccounts(env.admin, [1000, 1000]);
    const body = transfer(a, b, 500);
    // The holder stores "insufficient funds" although 1000 >= 500: models "rejected, then
    // topped up, then retried". Every waiter decides "completed" itself, then loses the key.
    const holder = await holdKey(body, { status: 'rejected', reason: 'insufficient funds' });

    const responses = await whileHeld(env.admin, holder, 5, () => post(body)); // on the row locks

    for (const res of responses) {
      expect(res.status).toBe(422);
      expect(res.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
    }
    expect(await balance(a)).toBe(1000);
    expect(await balance(b)).toBe(1000);
    expect(await rows(body.idempotency_key)).toBe(1);
  });
});
