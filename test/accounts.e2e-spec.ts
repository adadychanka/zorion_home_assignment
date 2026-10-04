import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { createDb } from '../src/db/create-db';
import type { DB } from '../src/db/db.types';
import { migrateToLatest } from '../src/db/migrator';
import { seedAccounts } from '../src/db/seed';
import { createTestApp } from './support/app';
import { startPostgres, type TestDatabase } from './support/postgres';

// The task defines account ids only as non-empty strings; acc_N is just the seed format.
const UNUSUAL_ID = 'user@mail.com/счёт 1';

describe('GET /api/v1/accounts/:id', () => {
  let pg: TestDatabase;
  let app: INestApplication;

  beforeAll(async () => {
    pg = await startPostgres();
    const db = createDb<DB>({ connectionString: pg.migratorUrl, poolMax: 1 });
    await migrateToLatest(db);
    await seedAccounts(db);
    await db.insertInto('accounts').values({ id: UNUSUAL_ID, balance: 500 }).execute();
    await db.destroy();

    app = await createTestApp({ DATABASE_URL: pg.appUrl });
  });

  afterAll(async () => {
    await app.close();
    await pg.container.stop();
  });

  it('returns the seeded balance as a number', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/accounts/acc_1').expect(200);
    expect(res.body).toEqual({ account_id: 'acc_1', balance: 1000 });
  });

  it('accepts any account id, not only the seed format', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${encodeURIComponent(UNUSUAL_ID)}`)
      .expect(200);
    expect(res.body).toEqual({ account_id: UNUSUAL_ID, balance: 500 });
  });

  it('returns 404 for an unknown account', async () => {
    await request(app.getHttpServer()).get('/api/v1/accounts/acc_999').expect(404);
  });

  it.each([["acc_1' OR '1'='1"], ['ACC_1'], ['x'.repeat(1000)]])(
    'returns 404 (not 500) for unusual but valid id %#',
    async (id) => {
      await request(app.getHttpServer())
        .get(`/api/v1/accounts/${encodeURIComponent(id)}`)
        .expect(404);
    },
  );

  // Postgres rejects NUL in text (22021) — without the pipe this is a 500.
  it('returns 400 for an id containing NUL', async () => {
    await request(app.getHttpServer()).get('/api/v1/accounts/acc%00').expect(400);
  });
});
