import { randomUUID } from 'node:crypto';
import { get, postTransfer, transfer } from '../support/api';
import { createAccounts, readBalance } from '../support/db';
import { useTestEnv } from '../support/env';

describe('POST /api/v1/transfers: idempotency', () => {
  const env = useTestEnv();
  const post = (body: object) => postTransfer(env.app, body);
  const balance = (id: string) => readBalance(env.admin, id);

  it('replays a completed transfer without moving money again', async () => {
    const [from, to] = await createAccounts(env.admin, [1000, 0]);
    const body = transfer(from, to, 300);

    const first = await post(body).expect(200);
    const second = await post(body).expect(200);

    expect(second.body).toEqual(first.body);
    expect(await balance(from)).toBe(700);
    expect(await balance(to)).toBe(300);
  });

  it('replays insufficient funds even after a top-up; a new key succeeds', async () => {
    const [from, to] = await createAccounts(env.admin, [10, 0]);
    const body = transfer(from, to, 500);

    await post(body).expect(422);
    await env.admin.updateTable('accounts').set({ balance: 1000 }).where('id', '=', from).execute();

    const replay = await post(body).expect(422);
    expect(replay.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
    expect(await balance(from)).toBe(1000);

    await post({ ...body, idempotency_key: randomUUID() }).expect(200);
    expect(await balance(from)).toBe(500);
  });

  it('returns 409 when the key is reused with a different amount', async () => {
    const [from, to] = await createAccounts(env.admin, [1000, 0]);
    const key = randomUUID();
    await post(transfer(from, to, 1, key)).expect(200);

    const res = await post(transfer(from, to, 2, key)).expect(409);

    expect(res.body).toEqual({
      status: 'rejected',
      reason: 'idempotency key reused with different parameters',
    });
    expect(await balance(from)).toBe(999);
  });

  it('returns 409 when a key that hit "account not found" is reused with a corrected account', async () => {
    const [from, to] = await createAccounts(env.admin, [1000, 0]);
    const key = randomUUID();
    await post(transfer(from, 'acc_typo', 5, key)).expect(422);

    await post(transfer(from, to, 5, key)).expect(409);
    expect(await balance(from)).toBe(1000);
  });

  describe('GET /api/v1/transfers/:idempotency_key', () => {
    it('returns a completed transfer without a reason field', async () => {
      const [from, to] = await createAccounts(env.admin, [100, 0]);
      const body = transfer(from, to, 40);
      const created = await post(body).expect(200);

      const res = await get(env.app, `/api/v1/transfers/${body.idempotency_key}`).expect(200);

      expect(res.body).toEqual({
        transfer_id: created.body.transfer_id,
        idempotency_key: body.idempotency_key,
        from_account_id: from,
        to_account_id: to,
        amount: 40,
        status: 'completed',
        created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      });
    });

    it('returns a stored rejection with its reason', async () => {
      const [id] = await createAccounts(env.admin, [100]);
      const body = transfer(id, id, 1);
      await post(body).expect(422);

      const res = await get(env.app, `/api/v1/transfers/${body.idempotency_key}`).expect(200);
      expect(res.body).toMatchObject({ status: 'rejected', reason: 'self-transfer not allowed' });
    });

    it('returns 404 for an unknown key', async () => {
      const res = await get(env.app, `/api/v1/transfers/${randomUUID()}`).expect(404);
      expect(res.body).toEqual({ status: 'rejected', reason: 'transfer not found' });
    });
  });
});
