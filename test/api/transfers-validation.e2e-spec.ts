import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { get, postTransfer } from '../support/api';
import { useTestEnv } from '../support/env';

describe('POST /api/v1/transfers: validation (400, nothing stored)', () => {
  const env = useTestEnv();
  const post = (body: object) => postTransfer(env.app, body);
  const valid = {
    idempotency_key: 'k',
    from_account_id: 'acc_1',
    to_account_id: 'acc_2',
    amount: 1,
  };

  it.each([
    ['missing amount', { ...valid, amount: undefined }, 'amount'],
    ['amount as string', { ...valid, amount: '100' }, 'amount'],
    ['fractional amount', { ...valid, amount: 1.5 }, 'amount'],
    ['zero amount', { ...valid, amount: 0 }, 'amount'],
    ['negative amount', { ...valid, amount: -1 }, 'amount'],
    ['unsafe integer amount', { ...valid, amount: 2 ** 53 }, 'amount'],
    ['empty from_account_id', { ...valid, from_account_id: '' }, 'from_account_id'],
    ['numeric to_account_id', { ...valid, to_account_id: 2 }, 'to_account_id'],
    ['NUL in idempotency_key', { ...valid, idempotency_key: 'a\u0000b' }, 'idempotency_key'],
    [
      'idempotency_key over 255 characters',
      { ...valid, idempotency_key: 'k'.repeat(256) },
      'idempotency_key',
    ],
    [
      'to_account_id over 255 characters',
      { ...valid, to_account_id: 'a'.repeat(256) },
      'to_account_id',
    ],
    ['unknown field', { ...valid, currency: 'USD' }, 'currency'],
  ])('%s', async (_name, body, field) => {
    const key = `validation-${randomUUID()}`;
    const sentKey = body.idempotency_key === 'k' ? key : body.idempotency_key;
    const res = await post({ ...body, idempotency_key: sentKey }).expect(400);
    expect(res.body).toEqual({ status: 'rejected', reason: expect.stringContaining(field) });
    // Only a valid key can be looked up; invalid keys are rejected by GET itself (400).
    if (sentKey === key) {
      await get(env.app, `/api/v1/transfers/${key}`).expect(404);
    }
  });

  it('rejects a JSON array body', async () => {
    const res = await post([valid]).expect(400);
    expect(res.body).toMatchObject({ status: 'rejected' });
  });

  it('rejects a body over 100 KB with 413 in the uniform shape', async () => {
    const res = await post({ ...valid, idempotency_key: 'x'.repeat(200_000) }).expect(413);
    expect(res.body).toEqual({ status: 'rejected', reason: 'request entity too large' });
  });

  it('rejects malformed JSON', async () => {
    // A raw string body: postTransfer() only sends objects.
    const res = await request(env.app.getHttpServer())
      .post('/api/v1/transfers')
      .set('Content-Type', 'application/json')
      .send('{"amount": ')
      .expect(400);
    expect(res.body).toEqual({ status: 'rejected', reason: expect.any(String) });
  });
});
