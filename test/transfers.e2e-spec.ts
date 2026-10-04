import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import request from 'supertest';
import { createDb } from '../src/db/create-db';
import type { DB } from '../src/db/db.types';
import { migrateToLatest } from '../src/db/migrator';
import { createTestApp } from './support/app';
import { startPostgres, type TestDatabase } from './support/postgres';

describe('transfers API', () => {
  let pg: TestDatabase;
  let admin: Kysely<DB>; // migrator: arranges accounts, reads balances
  let app: INestApplication;

  const post = (body: unknown) =>
    request(app.getHttpServer())
      .post('/api/v1/transfers')
      .send(body as object);
  const balance = async (id: string): Promise<number> =>
    (
      await admin
        .selectFrom('accounts')
        .select('balance')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).balance;
  const account = async (balanceValue: number): Promise<string> => {
    const id = `acc_${randomUUID()}`;
    await admin.insertInto('accounts').values({ id, balance: balanceValue }).execute();
    return id;
  };

  /** Polls pg_locks until `count` backends wait for a lock (bounded: fails after 5 s). */
  const waitForLockWaiters = async (count: number): Promise<void> => {
    for (const deadline = Date.now() + 5000; Date.now() < deadline;) {
      const { rows } = await sql<{
        n: number;
      }>`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`.execute(admin);
      if ((rows[0]?.n ?? 0) >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`fewer than ${String(count)} lock waiters after 5 s`);
  };

  beforeAll(async () => {
    pg = await startPostgres();
    admin = createDb<DB>({ connectionString: pg.migratorUrl, poolMax: 2 });
    await migrateToLatest(admin);
    // lock_timeout above waitForLockWaiters' 5 s budget: queued duplicates must not 503
    // on a slow machine before all of them are waiting.
    app = await createTestApp({ DATABASE_URL: pg.appUrl, DB_LOCK_TIMEOUT_MS: '10000' });
  });

  afterAll(async () => {
    await app.close();
    await admin.destroy();
    await pg.container.stop();
  });

  describe('outcomes', () => {
    it('completes a transfer with HTTP 200 and moves money atomically', async () => {
      const [from, to, key] = [await account(1000), await account(1000), randomUUID()];
      const res = await post({
        idempotency_key: key,
        from_account_id: from,
        to_account_id: to,
        amount: 100,
      }).expect(200);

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
      const [from, to] = [await account(100), await account(Number.MAX_SAFE_INTEGER - 5)];

      const res = await post({
        idempotency_key: randomUUID(),
        from_account_id: from,
        to_account_id: to,
        amount: 6,
      }).expect(422);
      expect(res.body).toEqual({ status: 'rejected', reason: 'balance limit exceeded' });

      await post({
        idempotency_key: randomUUID(),
        from_account_id: from,
        to_account_id: to,
        amount: 5,
      }).expect(200);
      const read = await request(app.getHttpServer()).get(`/api/v1/accounts/${to}`).expect(200);
      expect(read.body).toEqual({ account_id: to, balance: Number.MAX_SAFE_INTEGER });
      expect(await balance(from)).toBe(95);
    });

    it('allows spending the whole balance', async () => {
      const [from, to] = [await account(100), await account(0)];
      await post({
        idempotency_key: randomUUID(),
        from_account_id: from,
        to_account_id: to,
        amount: 100,
      }).expect(200);
      expect(await balance(from)).toBe(0);
    });

    it('rejects insufficient funds with 422 and changes nothing', async () => {
      const [from, to] = [await account(50), await account(0)];
      const res = await post({
        idempotency_key: randomUUID(),
        from_account_id: from,
        to_account_id: to,
        amount: 51,
      }).expect(422);
      expect(res.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
      expect(await balance(from)).toBe(50);
      expect(await balance(to)).toBe(0);
    });

    it('rejects a self-transfer with 422', async () => {
      const id = await account(100);
      const res = await post({
        idempotency_key: randomUUID(),
        from_account_id: id,
        to_account_id: id,
        amount: 1,
      }).expect(422);
      expect(res.body).toEqual({ status: 'rejected', reason: 'self-transfer not allowed' });
    });

    it.each(['from', 'to'])('rejects an unknown %s account with 422', async (side) => {
      const existing = await account(100);
      const body =
        side === 'from'
          ? { from_account_id: 'acc_missing', to_account_id: existing }
          : { from_account_id: existing, to_account_id: 'acc_missing' };
      const res = await post({ idempotency_key: randomUUID(), amount: 1, ...body }).expect(422);
      expect(res.body).toEqual({ status: 'rejected', reason: 'account not found' });
      expect(await balance(existing)).toBe(100);
    });
  });

  describe('idempotency', () => {
    it('replays a completed transfer without moving money again', async () => {
      const [from, to, key] = [await account(1000), await account(0), randomUUID()];
      const body = { idempotency_key: key, from_account_id: from, to_account_id: to, amount: 300 };

      const first = await post(body).expect(200);
      const second = await post(body).expect(200);

      expect(second.body).toEqual(first.body);
      expect(await balance(from)).toBe(700);
      expect(await balance(to)).toBe(300);
    });

    it('replays insufficient funds even after a top-up; a new key succeeds', async () => {
      const [from, to, key] = [await account(10), await account(0), randomUUID()];
      const body = { idempotency_key: key, from_account_id: from, to_account_id: to, amount: 500 };

      await post(body).expect(422);
      await admin.updateTable('accounts').set({ balance: 1000 }).where('id', '=', from).execute();

      const replay = await post(body).expect(422);
      expect(replay.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
      expect(await balance(from)).toBe(1000);

      await post({ ...body, idempotency_key: randomUUID() }).expect(200);
      expect(await balance(from)).toBe(500);
    });

    it('executes concurrent duplicates with one key exactly once', async () => {
      const [from, to, key] = [await account(1000), await account(0), randomUUID()];
      const body = { idempotency_key: key, from_account_id: from, to_account_id: to, amount: 100 };

      // Hold the sender's row lock so all 10 requests pass the "key exists?" fast path and
      // queue on the account lock. After release one wins; the rest lose the INSERT race on
      // the key, roll back and replay the winner.
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const holder = admin.transaction().execute(async (trx) => {
        await trx.selectFrom('accounts').select('id').where('id', '=', from).forUpdate().execute();
        await held;
      });

      // async: each request starts now, not when Promise.all awaits it.
      const pending = Array.from(
        { length: 10 },
        async (): Promise<request.Response> => await post(body),
      );
      try {
        await waitForLockWaiters(10);
      } finally {
        release();
        await holder;
      }
      const responses = await Promise.all(pending);

      expect(responses.map((r) => r.status)).toEqual(Array.from({ length: 10 }, () => 200));
      expect(new Set(responses.map((r) => r.body.transfer_id as string)).size).toBe(1);
      expect(await balance(from)).toBe(900);
      expect(await balance(to)).toBe(100);
    });

    it('returns 409 when the key is reused with a different amount', async () => {
      const [from, to, key] = [await account(1000), await account(0), randomUUID()];
      await post({
        idempotency_key: key,
        from_account_id: from,
        to_account_id: to,
        amount: 1,
      }).expect(200);

      const res = await post({
        idempotency_key: key,
        from_account_id: from,
        to_account_id: to,
        amount: 2,
      }).expect(409);
      expect(res.body).toEqual({
        status: 'rejected',
        reason: 'idempotency key reused with different parameters',
      });
      expect(await balance(from)).toBe(999);
    });

    it('returns 409 when a key that hit "account not found" is reused with a corrected account', async () => {
      const [from, to, key] = [await account(1000), await account(0), randomUUID()];
      await post({
        idempotency_key: key,
        from_account_id: from,
        to_account_id: 'acc_typo',
        amount: 5,
      }).expect(422);

      await post({
        idempotency_key: key,
        from_account_id: from,
        to_account_id: to,
        amount: 5,
      }).expect(409);
      expect(await balance(from)).toBe(1000);
    });
  });

  describe('GET /api/v1/transfers/:idempotency_key', () => {
    it('returns a completed transfer without a reason field', async () => {
      const [from, to, key] = [await account(100), await account(0), randomUUID()];
      const created = await post({
        idempotency_key: key,
        from_account_id: from,
        to_account_id: to,
        amount: 40,
      }).expect(200);

      const res = await request(app.getHttpServer()).get(`/api/v1/transfers/${key}`).expect(200);
      expect(res.body).toEqual({
        transfer_id: created.body.transfer_id,
        idempotency_key: key,
        from_account_id: from,
        to_account_id: to,
        amount: 40,
        status: 'completed',
        created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
      });
    });

    it('returns a stored rejection with its reason', async () => {
      const id = await account(100);
      const key = randomUUID();
      await post({
        idempotency_key: key,
        from_account_id: id,
        to_account_id: id,
        amount: 1,
      }).expect(422);

      const res = await request(app.getHttpServer()).get(`/api/v1/transfers/${key}`).expect(200);
      expect(res.body).toMatchObject({ status: 'rejected', reason: 'self-transfer not allowed' });
    });

    it('returns 404 for an unknown key', async () => {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/transfers/${randomUUID()}`)
        .expect(404);
      expect(res.body).toEqual({ status: 'rejected', reason: 'transfer not found' });
    });
  });

  describe('validation (400, nothing stored)', () => {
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
        await request(app.getHttpServer()).get(`/api/v1/transfers/${key}`).expect(404);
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
      const res = await request(app.getHttpServer())
        .post('/api/v1/transfers')
        .set('Content-Type', 'application/json')
        .send('{"amount": ')
        .expect(400);
      expect(res.body).toMatchObject({ status: 'rejected', reason: expect.any(String) });
    });
  });
});
