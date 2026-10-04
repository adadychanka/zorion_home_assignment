import { randomUUID } from 'node:crypto';
import { Logger, type INestApplication } from '@nestjs/common';
import { sql, type Kysely } from 'kysely';
import request from 'supertest';
import { createDb } from '../src/db/create-db';
import type { DB } from '../src/db/db.types';
import { migrateToLatest } from '../src/db/migrator';
import { createTestApp } from './support/app';
import { createAccounts, holdTransaction, waitForLockWaiters } from './support/concurrency';
import { startPostgres, type TestDatabase } from './support/postgres';

interface TransferBody {
  idempotency_key: string;
  from_account_id: string;
  to_account_id: string;
  amount: number;
}

describe('concurrency: forced interleavings', () => {
  let pg: TestDatabase;
  let admin: Kysely<DB>;
  let app: INestApplication;
  /** Superuser: only it may pg_terminate_backend() the app role's connections. */
  let superuser: Kysely<DB>;

  const post = (body: TransferBody) =>
    request(app.getHttpServer()).post('/api/v1/transfers').send(body);
  const balance = async (id: string): Promise<number> =>
    (
      await admin
        .selectFrom('accounts')
        .select('balance')
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    ).balance;
  const rowsForKey = async (key: string): Promise<number> =>
    (await admin.selectFrom('transfers').select('id').where('idempotency_key', '=', key).execute())
      .length;

  /** Simulates an in-flight first request: claims the key and moves money, uncommitted. */
  const inFlightTransfer = (body: TransferBody) =>
    holdTransaction(admin, async (trx) => {
      await trx
        .selectFrom('accounts')
        .select('id')
        .where('id', 'in', [body.from_account_id, body.to_account_id])
        .orderBy('id')
        .forUpdate()
        .execute();
      await trx
        .insertInto('transfers')
        .values({ ...body, status: 'completed', reason: null })
        .execute();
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
    });

  beforeAll(async () => {
    pg = await startPostgres();
    admin = createDb<DB>({ connectionString: pg.migratorUrl, poolMax: 4 });
    superuser = createDb<DB>({ connectionString: pg.container.getConnectionUri(), poolMax: 1 });
    await migrateToLatest(admin);
    // Above waitForLockWaiters' 5 s budget: parked requests must not time out into 503.
    // statement_timeout too: lock waits count toward it (default 5 s = the polling budget).
    app = await createTestApp({
      DATABASE_URL: pg.appUrl,
      DB_LOCK_TIMEOUT_MS: '10000',
      DB_STATEMENT_TIMEOUT_MS: '20000',
    });
  });

  afterAll(async () => {
    await app.close();
    await admin.destroy();
    await superuser.destroy();
    await pg.container.stop();
  });

  it('same key, different accounts, holder commits: waiters on the key get 409, money untouched', async () => {
    const [a, b, c, d] = await createAccounts(admin, 4, 1000, 'kc');
    const key = randomUUID();
    const holder = await inFlightTransfer({
      idempotency_key: key,
      from_account_id: a!,
      to_account_id: b!,
      amount: 10,
    });

    // Different accounts: each takes its own row locks, then waits on the uncommitted key.
    const pending = Array.from({ length: 5 }, async () =>
      post({ idempotency_key: key, from_account_id: c!, to_account_id: d!, amount: 10 }),
    );
    try {
      await waitForLockWaiters(admin, 5);
    } finally {
      await holder.release('commit');
    }
    const responses = await Promise.all(pending);

    expect(responses.map((r) => r.status)).toEqual([409, 409, 409, 409, 409]);
    expect(await balance(c!)).toBe(1000);
    expect(await balance(d!)).toBe(1000);
    expect(await rowsForKey(key)).toBe(1);
  });

  it('same key, same data, holder commits: waiters replay the holder outcome', async () => {
    const [a, b] = await createAccounts(admin, 2, 1000, 'kr');
    const body = {
      idempotency_key: randomUUID(),
      from_account_id: a!,
      to_account_id: b!,
      amount: 10,
    };
    const holder = await inFlightTransfer(body);

    const pending = Array.from({ length: 5 }, async () => post(body)); // wait on the account locks
    try {
      await waitForLockWaiters(admin, 5);
    } finally {
      await holder.release('commit');
    }
    const responses = await Promise.all(pending);

    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(await balance(a!)).toBe(990); // moved once, by the holder
    expect(await rowsForKey(body.idempotency_key)).toBe(1);
  });

  it('holder rolls back: exactly one waiter executes, the rest replay it', async () => {
    const [a, b, c, d] = await createAccounts(admin, 4, 1000, 'kb');
    const key = randomUUID();
    const holder = await inFlightTransfer({
      idempotency_key: key,
      from_account_id: a!,
      to_account_id: b!,
      amount: 10,
    });

    const body = { idempotency_key: key, from_account_id: c!, to_account_id: d!, amount: 25 };
    const pending = Array.from({ length: 5 }, async () => post(body));
    try {
      await waitForLockWaiters(admin, 5);
    } finally {
      await holder.release('rollback');
    }
    const responses = await Promise.all(pending);

    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(new Set(responses.map((r) => r.body.transfer_id as string)).size).toBe(1);
    expect(await balance(a!)).toBe(1000); // holder's work was rolled back
    expect(await balance(c!)).toBe(975); // executed exactly once
    expect(await rowsForKey(key)).toBe(1);
  });

  it('concurrent self-transfer duplicates store one rejection and all answer 422', async () => {
    const [s] = await createAccounts(admin, 1, 100, 'ks');
    const body = {
      idempotency_key: randomUUID(),
      from_account_id: s!,
      to_account_id: s!,
      amount: 1,
    };
    const holder = await holdTransaction(admin, async (trx) => {
      await trx
        .insertInto('transfers')
        .values({ ...body, status: 'rejected', reason: 'self-transfer not allowed' })
        .execute();
    });

    const pending = Array.from({ length: 10 }, async () => post(body)); // wait on the key
    try {
      await waitForLockWaiters(admin, 10);
    } finally {
      await holder.release('commit');
    }
    const responses = await Promise.all(pending);

    for (const res of responses) {
      expect(res.status).toBe(422);
      expect(res.body).toEqual({ status: 'rejected', reason: 'self-transfer not allowed' });
    }
    expect(await rowsForKey(body.idempotency_key)).toBe(1);
    expect(await balance(s!)).toBe(100);
  });

  it('opposite transfers parked on the same pair complete without deadlock (production pool size)', async () => {
    const [a, b] = await createAccounts(admin, 2, 1000, 'kd');
    const holder = await holdTransaction(admin, async (trx) => {
      await trx
        .selectFrom('accounts')
        .select('id')
        .where('id', 'in', [a!, b!])
        .orderBy('id')
        .forUpdate()
        .execute();
    });

    // 8 < DB_POOL_MAX (10): every request holds a connection and waits on the row lock
    // inside Postgres. More requests than the pool would queue in Node instead and never
    // contend for the rows. The pool is kept at its production value on purpose.
    const pending = Array.from({ length: 8 }, async (_, i) =>
      post({
        idempotency_key: randomUUID(),
        from_account_id: i % 2 === 0 ? a! : b!,
        to_account_id: i % 2 === 0 ? b! : a!,
        amount: 7,
      }),
    );
    // A deadlock would be retried and still end in 200s: watch for the retry warning instead.
    const warn = jest.spyOn(Logger.prototype, 'warn');
    let responses: Awaited<(typeof pending)[number]>[];
    let retries: unknown[][];
    try {
      try {
        await waitForLockWaiters(admin, 8);
      } finally {
        await holder.release('commit');
      }
      responses = await Promise.all(pending);
    } finally {
      // Read the calls before mockRestore(), which clears them.
      retries = warn.mock.calls.filter(([message]) => String(message).includes('retrying'));
      warn.mockRestore();
    }

    expect(retries).toEqual([]);
    expect(responses.every((r) => r.status === 200)).toBe(true);
    expect(await balance(a!)).toBe(1000); // 4 × −7 and 4 × +7
    expect(await balance(b!)).toBe(1000);
  });

  it('waiters replay a stored rejection even when their own decision would complete', async () => {
    const [a, b] = await createAccounts(admin, 2, 1000, 'kj');
    const body = {
      idempotency_key: randomUUID(),
      from_account_id: a!,
      to_account_id: b!,
      amount: 500,
    };
    // The holder stores "insufficient funds" although 1000 >= 500: models "rejected, then
    // topped up, then retried". Every waiter decides "completed" itself, then loses the key.
    const holder = await holdTransaction(admin, async (trx) => {
      await trx
        .selectFrom('accounts')
        .select('id')
        .where('id', 'in', [a!, b!])
        .orderBy('id')
        .forUpdate()
        .execute();
      await trx
        .insertInto('transfers')
        .values({ ...body, status: 'rejected', reason: 'insufficient funds' })
        .execute();
    });

    const pending = Array.from({ length: 5 }, async () => post(body)); // wait on the account locks
    try {
      await waitForLockWaiters(admin, 5);
    } finally {
      await holder.release('commit');
    }
    const responses = await Promise.all(pending);

    for (const res of responses) {
      expect(res.status).toBe(422);
      expect(res.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
    }
    expect(await balance(a!)).toBe(1000);
    expect(await balance(b!)).toBe(1000);
    expect(await rowsForKey(body.idempotency_key)).toBe(1);
  });

  it('a connection killed while the transfer waits on a lock → 503, and the retry executes once', async () => {
    const [a, b] = await createAccounts(admin, 2, 1000, 'kt');
    const body = {
      idempotency_key: randomUUID(),
      from_account_id: a!,
      to_account_id: b!,
      amount: 40,
    };
    const holder = await holdTransaction(admin, async (trx) => {
      await trx.selectFrom('accounts').select('id').where('id', '=', a!).forUpdate().execute();
    });

    // supertest is lazy: wrap in an async function so the request is sent now.
    const pending = (async () => post(body))();
    try {
      await waitForLockWaiters(admin, 1);
      // Same SQLSTATE (57P01) as an admin shutdown or a failover dropping the session.
      await sql`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
                WHERE usename = 'app' AND wait_event_type = 'Lock'`.execute(superuser);
      const res = await pending;
      expect(res.status).toBe(503);
      expect(res.body).toEqual({
        status: 'error',
        reason: 'service temporarily unavailable, retry later',
      });
    } finally {
      await holder.release('commit');
    }

    expect(await rowsForKey(body.idempotency_key)).toBe(0); // nothing stored: safe to retry
    expect(await balance(a!)).toBe(1000);

    // The pool dropped the dead client: the retry gets a healthy connection and runs once.
    const retry = await post(body).expect(200);
    const again = await post(body).expect(200);
    expect(again.body.transfer_id).toBe(retry.body.transfer_id);
    expect(await balance(a!)).toBe(960);
    expect(await balance(b!)).toBe(1040);
  });
});
