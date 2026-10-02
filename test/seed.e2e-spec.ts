import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql, type Kysely } from 'kysely';
import { createDb } from '../src/db/create-db';
import type { DB } from '../src/db/db.types';
import { migrateToLatest } from '../src/db/migrator';
import { seedAccounts } from '../src/db/seed';
import { startPostgres } from './support/postgres';

describe('seedAccounts', () => {
  let container: StartedPostgreSqlContainer;
  let db: Kysely<DB>;

  beforeAll(async () => {
    container = await startPostgres();
    db = createDb<DB>({ connectionString: container.getConnectionUri(), poolMax: 2 });
    await migrateToLatest(db);
  });

  beforeEach(async () => {
    await sql`TRUNCATE accounts`.execute(db);
  });

  afterAll(async () => {
    await db.destroy();
    await container.stop();
  });

  it('creates acc_1..acc_10 with 1000 each (total 10000) as JS numbers', async () => {
    await seedAccounts(db);
    const rows = await db.selectFrom('accounts').select(['id', 'balance']).execute();

    expect(rows.map((r) => r.id).sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `acc_${String(i + 1)}`).sort(),
    );
    expect(rows.every((r) => typeof r.balance === 'number')).toBe(true);
    expect(rows.reduce((sum, r) => sum + r.balance, 0)).toBe(10_000);
  });

  it('does not reset balances when run again', async () => {
    await seedAccounts(db);
    await db.updateTable('accounts').set({ balance: 900 }).where('id', '=', 'acc_1').execute();

    await seedAccounts(db);

    const acc1 = await db
      .selectFrom('accounts')
      .select('balance')
      .where('id', '=', 'acc_1')
      .executeTakeFirstOrThrow();
    expect(acc1.balance).toBe(900);
  });
});
