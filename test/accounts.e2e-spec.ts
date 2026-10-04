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

  it('returns 404 in the uniform error shape', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/accounts/acc_999').expect(404);
    expect(res.body).toEqual({ status: 'rejected', reason: 'account not found' });
  });

  it.each([["acc_1' OR '1'='1"], ['ACC_1'], ['x'.repeat(255)]])(
    'returns 404 (not 500) for unusual but valid id %#',
    async (id) => {
      await request(app.getHttpServer())
        .get(`/api/v1/accounts/${encodeURIComponent(id)}`)
        .expect(404);
    },
  );

  it('returns 400 in the uniform error shape for an id containing NUL', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/accounts/acc%00').expect(400);
    expect(res.body).toEqual({ status: 'rejected', reason: 'id: must not contain NUL characters' });
  });

  it('returns 400 for an id over 255 characters', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/v1/accounts/${'x'.repeat(256)}`)
      .expect(400);
    expect(res.body).toEqual({ status: 'rejected', reason: 'id: must be at most 255 characters' });
  });

  it('returns the uniform shape for an unknown route', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/nope').expect(404);
    expect(res.body).toMatchObject({ status: 'rejected' });
  });
});
