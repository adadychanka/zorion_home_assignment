import { get, postTransfer, transfer } from '../support/api';
import { createAccounts, readBalance } from '../support/db';
import { useTestEnv } from '../support/env';

describe('POST /api/v1/transfers: outcomes', () => {
  const env = useTestEnv();
  const post = (body: object) => postTransfer(env.app, body);
  const balance = (id: string) => readBalance(env.admin, id);

  it('completes a transfer with HTTP 200 and moves money atomically', async () => {
    const [from, to] = await createAccounts(env.admin, [1000, 1000]);

    const res = await post(transfer(from, to, 100)).expect(200);

    expect(res.body).toEqual({
      transfer_id: expect.any(String),
      status: 'completed',
      from_account_id: from,
      to_account_id: to,
      amount: 100,
    });
    expect(await balance(from)).toBe(900);
    expect(await balance(to)).toBe(1100);
  });

  it('rejects a credit past Number.MAX_SAFE_INTEGER and keeps the recipient readable', async () => {
    const [from, to] = await createAccounts(env.admin, [100, Number.MAX_SAFE_INTEGER - 5]);

    const res = await post(transfer(from, to, 6)).expect(422);
    expect(res.body).toEqual({ status: 'rejected', reason: 'balance limit exceeded' });

    await post(transfer(from, to, 5)).expect(200);
    const read = await get(env.app, `/api/v1/accounts/${to}`).expect(200);
    expect(read.body).toEqual({ account_id: to, balance: Number.MAX_SAFE_INTEGER });
    expect(await balance(from)).toBe(95);
  });

  it('allows spending the whole balance', async () => {
    const [from, to] = await createAccounts(env.admin, [100, 0]);
    await post(transfer(from, to, 100)).expect(200);
    expect(await balance(from)).toBe(0);
  });

  it('rejects insufficient funds with 422 and changes nothing', async () => {
    const [from, to] = await createAccounts(env.admin, [50, 0]);

    const res = await post(transfer(from, to, 51)).expect(422);

    expect(res.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
    expect(await balance(from)).toBe(50);
    expect(await balance(to)).toBe(0);
  });

  it('rejects a self-transfer with 422', async () => {
    const [id] = await createAccounts(env.admin, [100]);
    const res = await post(transfer(id, id, 1)).expect(422);
    expect(res.body).toEqual({ status: 'rejected', reason: 'self-transfer not allowed' });
  });

  it.each(['from', 'to'])('rejects an unknown %s account with 422', async (side) => {
    const [existing] = await createAccounts(env.admin, [100]);
    const body =
      side === 'from' ? transfer('acc_missing', existing, 1) : transfer(existing, 'acc_missing', 1);

    const res = await post(body).expect(422);

    expect(res.body).toEqual({ status: 'rejected', reason: 'account not found' });
    expect(await balance(existing)).toBe(100);
  });
});
