import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { Kysely } from 'kysely';
import request from 'supertest';
import { createDb } from '../src/db/create-db';
import type { DB } from '../src/db/db.types';
import { migrateToLatest } from '../src/db/migrator';
import { createTestApp } from './support/app';
import { startPostgres, type TestDatabase } from './support/postgres';

describe('transfers under database pressure', () => {
  let pg: TestDatabase;
  let admin: Kysely<DB>;
  let app: INestApplication;

  beforeAll(async () => {
    pg = await startPostgres();
    admin = createDb<DB>({ connectionString: pg.migratorUrl, poolMax: 2 });
    await migrateToLatest(admin);
    await admin
      .insertInto('accounts')
      .values([
        { id: 'hot', balance: 1000 },
        { id: 'cold', balance: 0 },
      ])
      .execute();
    app = await createTestApp({ DATABASE_URL: pg.appUrl, DB_LOCK_TIMEOUT_MS: '300' });
  });

  afterAll(async () => {
    await app.close();
    await admin.destroy();
    await pg.container.stop();
  });

  it('answers 503 within lock_timeout while another transaction holds the account', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holder = admin.transaction().execute(async (trx) => {
      await trx.selectFrom('accounts').select('id').where('id', '=', 'hot').forUpdate().execute();
      await held; // keep the row lock until the request has failed
    });

    const key = randomUUID();
    const body = { idempotency_key: key, from_account_id: 'hot', to_account_id: 'cold', amount: 1 };
    const post = () => request(app.getHttpServer()).post('/api/v1/transfers').send(body);
    const hotBalance = async (): Promise<number> =>
      (
        await admin
          .selectFrom('accounts')
          .select('balance')
          .where('id', '=', 'hot')
          .executeTakeFirstOrThrow()
      ).balance;

    try {
      const started = Date.now();
      const res = await post().expect(503);

      expect(res.body).toEqual({
        status: 'error',
        reason: 'service temporarily unavailable, retry later',
      });
      expect(Date.now() - started).toBeLessThan(2000);

      // Nothing was stored or moved: the same key can be retried safely.
      await request(app.getHttpServer()).get(`/api/v1/transfers/${key}`).expect(404);
    } finally {
      release();
      await holder;
    }
    expect(await hotBalance()).toBe(1000);

    // The client retries with the same key once the lock is gone: it executes exactly once.
    const retry = await post().expect(200);
    const again = await post().expect(200);
    expect(again.body.transfer_id).toBe(retry.body.transfer_id);
    expect(await hotBalance()).toBe(999);
  });
});
