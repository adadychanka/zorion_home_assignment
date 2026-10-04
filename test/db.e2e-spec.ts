import { sql, type Kysely } from 'kysely';
import { createDb } from '../src/db/create-db';
import { migrateToLatest } from '../src/db/migrator';
import { startPostgres, type TestDatabase } from './support/postgres';

describe('migrations', () => {
  let pg: TestDatabase;
  let migrator: Kysely<unknown>;
  let app: Kysely<unknown>;

  beforeAll(async () => {
    pg = await startPostgres();
    migrator = createDb<unknown>({ connectionString: pg.migratorUrl, poolMax: 2 });
    app = createDb<unknown>({ connectionString: pg.appUrl, poolMax: 2 });
    await migrateToLatest(migrator);
  });

  afterAll(async () => {
    await app.destroy();
    await migrator.destroy();
    await pg.container.stop();
  });

  it('is a no-op when already up to date', async () => {
    await expect(migrateToLatest(migrator)).resolves.toBeUndefined();
  });

  it('rejects a negative balance at the database level', async () => {
    await sql`INSERT INTO accounts (id, balance) VALUES ('neg', 0)`.execute(migrator);
    await expect(
      sql`UPDATE accounts SET balance = -1 WHERE id = 'neg'`.execute(migrator),
    ).rejects.toMatchObject({ code: '23514', constraint: 'accounts_balance_non_negative' });
  });

  it('does not let the app role change the schema', async () => {
    await expect(sql`CREATE TABLE hack (id int)`.execute(app)).rejects.toMatchObject({
      code: '42501',
    });
  });
});
