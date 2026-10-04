import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { configureApp } from '../src/app.setup';
import { createDb } from '../src/db/create-db';
import type { DB } from '../src/db/db.types';
import { migrateToLatest } from '../src/db/migrator';
import { seedAccounts } from '../src/db/seed';
import { startPostgres } from './support/postgres';

// The task defines account ids only as non-empty strings; acc_N is just the seed format.
const UNUSUAL_ID = 'user@mail.com/счёт 1';

describe('GET /api/v1/accounts/:id', () => {
  let container: StartedPostgreSqlContainer;
  let app: INestApplication;

  beforeAll(async () => {
    container = await startPostgres();
    const url = container.getConnectionUri();

    const db = createDb<DB>({ connectionString: url, poolMax: 1 });
    await migrateToLatest(db);
    await seedAccounts(db);
    await db.insertInto('accounts').values({ id: UNUSUAL_ID, balance: 500 }).execute();
    await db.destroy();

    // ConfigModule.forRoot validates env when app.module is evaluated,
    // so the env must be set before the module is imported.
    // `require`, not `await import()`: under module=nodenext TS keeps import() native,
    // which Jest's CommonJS runtime rejects without --experimental-vm-modules.
    process.env.DATABASE_URL = url;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('../src/app.module') as typeof import('../src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await container.stop();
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
