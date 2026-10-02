import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql, type Kysely } from 'kysely';
import { createDb } from '../src/db/create-db';
import { migrateToLatest } from '../src/db/migrator';
import { startPostgres } from './support/postgres';

describe('migrations', () => {
  let container: StartedPostgreSqlContainer;
  let db: Kysely<unknown>;

  beforeAll(async () => {
    container = await startPostgres();
    db = createDb<unknown>({ connectionString: container.getConnectionUri(), poolMax: 2 });
    await migrateToLatest(db);
  });

  afterAll(async () => {
    await db.destroy();
    await container.stop();
  });

  it('is a no-op when already up to date', async () => {
    await expect(migrateToLatest(db)).resolves.toBeUndefined();
  });

  it('rejects a negative balance at the database level', async () => {
    await sql`INSERT INTO accounts (id, balance) VALUES ('neg', 0)`.execute(db);
    await expect(
      sql`UPDATE accounts SET balance = -1 WHERE id = 'neg'`.execute(db),
    ).rejects.toMatchObject({ code: '23514', constraint: 'accounts_balance_non_negative' });
  });
});
