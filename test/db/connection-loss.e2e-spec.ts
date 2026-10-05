import { sql } from 'kysely';
import { postTransfer, transfer } from '../support/api';
import { createAccounts, readBalance, rowsForKey } from '../support/db';
import { PATIENT_TIMEOUTS, useTestEnv } from '../support/env';
import { holdRowLocks, waitForLockWaiters } from '../support/locks';

/**
 * A Postgres restart or failover drops connections, including ones checked out of the
 * pool mid-transaction. The dropped connection must fail only its own work: the process
 * keeps running, the client gets a retryable 503, and the retry with the same key runs once.
 */
describe('connection loss', () => {
  const env = useTestEnv({ appEnv: PATIENT_TIMEOUTS });
  const post = (body: object) => postTransfer(env.app, body);
  const balance = (id: string) => readBalance(env.admin, id);

  it('fails only the transaction whose connection dropped between statements', async () => {
    const transaction = env.admin.transaction().execute(async (trx) => {
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      // Restart / failover while the transaction is between statements (no active query).
      await sql`SELECT pg_terminate_backend(${rows[0]?.pid})`.execute(env.superuser);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await sql`SELECT 1`.execute(trx);
    });

    await expect(transaction).rejects.toThrow();
    // The pool replaced the dead client: the next query works.
    const { rows } = await sql<{ ok: number }>`SELECT 1 AS ok`.execute(env.admin);
    expect(rows[0]?.ok).toBe(1);
  });

  it('a connection killed while the transfer waits on a lock → 503, and the retry executes once', async () => {
    const [a, b] = await createAccounts(env.admin, [1000, 1000]);
    const body = transfer(a, b, 40);
    const holder = await holdRowLocks(env.admin, [a]);

    // async wrapper: supertest sends only when awaited, and the request must start now.
    const pending = (async () => post(body))();
    try {
      await waitForLockWaiters(env.admin, 1);
      // Same SQLSTATE (57P01) as an admin shutdown or a failover dropping the session.
      await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                WHERE usename = 'app' AND wait_event_type = 'Lock'`.execute(env.superuser);
      const res = await pending;
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        status: 'error',
        reason: 'service temporarily unavailable, retry later',
      });
    } finally {
      await holder.release();
    }

    expect(await rowsForKey(env.admin, body.idempotency_key)).toBe(0); // nothing stored
    expect(await balance(a)).toBe(1000);

    // The pool dropped the dead client: the retry gets a healthy connection and runs once.
    const retry = await post(body).expect(200);
    const again = await post(body).expect(200);
    expect(again.body.transfer_id).toBe(retry.body.transfer_id);
    expect(await balance(a)).toBe(960);
    expect(await balance(b)).toBe(1040);
  });
});
