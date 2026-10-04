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

  it('rejects a balance above Number.MAX_SAFE_INTEGER at the database level', async () => {
    await sql`INSERT INTO accounts (id, balance) VALUES ('max', 9007199254740991)`.execute(
      migrator,
    );
    await expect(
      sql`UPDATE accounts SET balance = balance + 1 WHERE id = 'max'`.execute(migrator),
    ).rejects.toMatchObject({ code: '23514', constraint: 'accounts_balance_max_safe_integer' });
  });

  it('does not let the app role change the schema', async () => {
    await expect(sql`CREATE TABLE hack (id int)`.execute(app)).rejects.toMatchObject({
      code: '42501',
    });
  });

  describe('transfers grants for the app role', () => {
    const row = sql`('k-grants', 'acc_a', 'acc_b', 10, 'completed', NULL)`;

    it('allows inserting and reading transfers', async () => {
      await sql`INSERT INTO transfers (idempotency_key, from_account_id, to_account_id, amount, status, reason) VALUES ${row}`.execute(
        app,
      );
      const { rows } = await sql<{ n: string }>`SELECT count(*)::text AS n FROM transfers`.execute(
        app,
      );
      expect(rows[0]?.n).toBe('1');
    });

    it.each([
      ['UPDATE transfers', sql`UPDATE transfers SET amount = 1`],
      ['DELETE transfers', sql`DELETE FROM transfers`],
      ['INSERT accounts', sql`INSERT INTO accounts (id, balance) VALUES ('x', 1)`],
      ['DELETE accounts', sql`DELETE FROM accounts`],
    ])('denies %s', async (_name, statement) => {
      await expect(statement.execute(app)).rejects.toMatchObject({ code: '42501' });
    });

    it('rejects a reason that does not match the status', async () => {
      await expect(
        sql`INSERT INTO transfers (idempotency_key, from_account_id, to_account_id, amount, status, reason) VALUES ('k-bad', 'a', 'b', 1, 'completed', 'oops')`.execute(
          app,
        ),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });
});
