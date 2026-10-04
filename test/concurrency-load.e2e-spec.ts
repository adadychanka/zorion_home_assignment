import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Kysely } from 'kysely';
import request from 'supertest';
import { createDb } from '../src/db/create-db';
import type { DB } from '../src/db/db.types';
import { migrateToLatest } from '../src/db/migrator';
import { createTestApp } from './support/app';
import {
  balancesOf,
  createAccounts,
  expectedBalances,
  randomInt,
  seededRandom,
  totalBalance,
} from './support/concurrency';
import { startPostgres, type TestDatabase } from './support/postgres';

interface Planned {
  idempotency_key: string;
  from_account_id: string;
  to_account_id: string;
  amount: number;
}

const SEED = Number(process.env.LOAD_SEED ?? 20261004);

describe('concurrency: invariants under load', () => {
  let pg: TestDatabase;
  let admin: Kysely<DB>;
  let app: INestApplication;

  const post = (body: Planned) => request(app.getHttpServer()).post('/api/v1/transfers').send(body);

  beforeAll(async () => {
    pg = await startPostgres();
    admin = createDb<DB>({ connectionString: pg.migratorUrl, poolMax: 2 });
    await migrateToLatest(admin);
    // Generous waits: under load on CI, queueing must not turn into 503s.
    app = await createTestApp({
      DATABASE_URL: pg.appUrl,
      DB_LOCK_TIMEOUT_MS: '10000',
      DB_CONNECT_TIMEOUT_MS: '10000',
      // Lock waits count toward statement_timeout (default 5 s): keep it above lock_timeout.
      DB_STATEMENT_TIMEOUT_MS: '20000',
    });
  });

  afterAll(async () => {
    await app.close();
    await admin.destroy();
    await pg.container.stop();
  });

  it(`conserves money and reconciles every account (seed ${String(SEED)})`, async () => {
    const random = seededRandom(SEED);
    const ids = await createAccounts(admin, 10, 1000, 'load');
    const before = await totalBalance(admin, ids);
    const pick = (): string => ids[randomInt(random, 0, ids.length - 1)]!;

    const planned: Planned[] = [];
    // 50 opposite pairs a→b / b→a: the classic deadlock shape.
    for (let i = 0; i < 50; i += 1) {
      const a = pick();
      let b = pick();
      while (b === a) b = pick();
      const amount = randomInt(random, 1, 300);
      planned.push({ idempotency_key: randomUUID(), from_account_id: a, to_account_id: b, amount });
      planned.push({ idempotency_key: randomUUID(), from_account_id: b, to_account_id: a, amount });
    }
    // 200 random transfers; amounts up to 300 so some hit insufficient funds.
    for (let i = 0; i < 200; i += 1) {
      const from = pick();
      let to = pick();
      while (to === from) to = pick();
      planned.push({
        idempotency_key: randomUUID(),
        from_account_id: from,
        to_account_id: to,
        amount: randomInt(random, 1, 300),
      });
    }

    const started = Date.now();
    const results = await Promise.all(
      planned.map(async (body) => {
        const t0 = Date.now();
        const res = await post(body);
        return { body, res, ms: Date.now() - t0 };
      }),
    );
    const latencies = results.map((r) => r.ms).sort((x, y) => x - y);
    const pct = (p: number): number =>
      latencies[Math.min(latencies.length - 1, Math.floor(p * latencies.length))]!;
    console.info(
      `load seed=${String(SEED)} n=${String(results.length)} total=${String(Date.now() - started)}ms ` +
        `p50=${String(pct(0.5))}ms p95=${String(pct(0.95))}ms max=${String(latencies.at(-1))}ms`,
    );

    // Only 200 and 422 insufficient funds are acceptable.
    for (const { res } of results) {
      if (res.status !== 200) {
        expect(res.status).toBe(422);
        expect(res.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
      }
    }
    expect(results.some((r) => r.res.status === 200)).toBe(true);

    // Reconcile: every 200 moved its amount exactly once; every 422 moved nothing.
    const actual = await balancesOf(admin, ids);
    const sent = results.map(({ body, res }) => ({ ...body, httpStatus: res.status }));
    expect(actual).toEqual(expectedBalances(new Map(ids.map((id) => [id, 1000])), sent));
    for (const value of actual.values()) expect(value).toBeGreaterThanOrEqual(0);
    expect(await totalBalance(admin, ids)).toBe(before);

    // One stored record per request, with the outcome the client saw.
    const stored = await admin
      .selectFrom('transfers')
      .select(['idempotency_key', 'status'])
      .where(
        'idempotency_key',
        'in',
        planned.map((p) => p.idempotency_key),
      )
      .execute();
    expect(stored).toHaveLength(planned.length);
    const statusByKey = new Map(stored.map((s) => [s.idempotency_key, s.status]));
    for (const { body, res } of results) {
      expect(statusByKey.get(body.idempotency_key)).toBe(
        res.status === 200 ? 'completed' : 'rejected',
      );
    }
  });

  it('hot account: 50 concurrent debits of 30 from 1000 → exactly 33 succeed', async () => {
    const [hot] = await createAccounts(admin, 1, 1000, 'hot');
    const recipients = await createAccounts(admin, 50, 0, 'rcpt');

    const responses = await Promise.all(
      recipients.map(async (to) =>
        post({
          idempotency_key: randomUUID(),
          from_account_id: hot!,
          to_account_id: to,
          amount: 30,
        }),
      ),
    );

    const ok = responses.filter((r) => r.status === 200).length;
    const rejected = responses.filter((r) => r.status === 422);
    expect(ok).toBe(33);
    expect(rejected).toHaveLength(17);
    for (const r of rejected)
      expect(r.body).toEqual({ status: 'rejected', reason: 'insufficient funds' });
    expect(await totalBalance(admin, [hot!])).toBe(10);
    expect(await totalBalance(admin, recipients)).toBe(990);
  });
});
