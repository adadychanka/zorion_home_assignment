import { get, postTransfer, transfer } from '../support/api';
import { createAccounts, readBalance } from '../support/db';
import { useTestEnv } from '../support/env';
import { holdRowLocks } from '../support/locks';

describe('transfers under database pressure', () => {
  const env = useTestEnv({ appEnv: { DB_LOCK_TIMEOUT_MS: '300' } });
  const post = (body: object) => postTransfer(env.app, body);
  const balance = (id: string) => readBalance(env.admin, id);

  it('answers 503 within lock_timeout while another transaction holds the account', async () => {
    const [hot, cold] = await createAccounts(env.admin, [1000, 0]);
    const body = transfer(hot, cold, 1);
    const holder = await holdRowLocks(env.admin, [hot]); // until the request has failed

    try {
      const started = Date.now();
      const res = await post(body).expect(503);

      expect(res.body).toEqual({
        status: 'error',
        reason: 'service temporarily unavailable, retry later',
      });
      expect(Date.now() - started).toBeLessThan(2000);

      // Nothing was stored or moved: the same key can be retried safely.
      await get(env.app, `/api/v1/transfers/${body.idempotency_key}`).expect(404);
    } finally {
      await holder.release();
    }
    expect(await balance(hot)).toBe(1000);

    // The client retries with the same key once the lock is gone: it executes exactly once.
    const retry = await post(body).expect(200);
    const again = await post(body).expect(200);
    expect(again.body.transfer_id).toBe(retry.body.transfer_id);
    expect(await balance(hot)).toBe(999);
  });
});
