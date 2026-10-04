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

describe('horizontal scaling: two app instances, one database', () => {
  let pg: TestDatabase;
  let admin: Kysely<DB>;
  let instances: INestApplication[];

  beforeAll(async () => {
    pg = await startPostgres();
    admin = createDb<DB>({ connectionString: pg.migratorUrl, poolMax: 2 });
    await migrateToLatest(admin);
    const env = {
      DATABASE_URL: pg.appUrl,
      DB_LOCK_TIMEOUT_MS: '10000',
      DB_CONNECT_TIMEOUT_MS: '10000',
      DB_STATEMENT_TIMEOUT_MS: '20000',
    };
    // Two separate Nest containers → two pools, no shared memory: like two pods.
    instances = [await createTestApp(env), await createTestApp(env)];
  });

  afterAll(async () => {
    await Promise.all(instances.map((app) => app.close()));
    await admin.destroy();
    await pg.container.stop();
  });

  it('conserves money and reconciles every account with requests spread across instances', async () => {
    const random = seededRandom(7);
    const ids = await createAccounts(admin, 6, 1000, 'mi');
    const before = await totalBalance(admin, ids);

    // Plan first (deterministic from the seed), then fire everything at once.
    const planned = Array.from({ length: 120 }, () => {
      const from = ids[randomInt(random, 0, ids.length - 1)]!;
      let to = ids[randomInt(random, 0, ids.length - 1)]!;
      while (to === from) to = ids[randomInt(random, 0, ids.length - 1)]!;
      return {
        idempotency_key: randomUUID(),
        from_account_id: from,
        to_account_id: to,
        amount: randomInt(random, 1, 200),
      };
    });
    const responses = await Promise.all(
      planned.map(async (body, i) =>
        request(instances[i % 2]!.getHttpServer())
          .post('/api/v1/transfers')
          .send(body),
      ),
    );

    expect(responses.every((r) => r.status === 200 || r.status === 422)).toBe(true);
    const sent = planned.map((body, i) => ({ ...body, httpStatus: responses[i]!.status }));
    expect(await balancesOf(admin, ids)).toEqual(
      expectedBalances(new Map(ids.map((id) => [id, 1000])), sent),
    );
    expect(await totalBalance(admin, ids)).toBe(before);
  });

  it('the same key sent to both instances at once executes exactly once', async () => {
    const [from, to] = await createAccounts(admin, 2, 1000, 'mk');
    const bodies = Array.from({ length: 20 }, () => ({
      idempotency_key: randomUUID(),
      from_account_id: from!,
      to_account_id: to!,
      amount: 10,
    }));

    const pairs = await Promise.all(
      bodies.map(async (body) =>
        Promise.all(
          instances.map((app) => request(app.getHttpServer()).post('/api/v1/transfers').send(body)),
        ),
      ),
    );

    for (const [first, second] of pairs) {
      expect(first!.status).toBe(200);
      expect(second!.status).toBe(200);
      expect(second!.body.transfer_id).toBe(first!.body.transfer_id);
    }
    expect(await totalBalance(admin, [from!])).toBe(1000 - 20 * 10);
    expect(await totalBalance(admin, [to!])).toBe(1000 + 20 * 10);
  });
});
