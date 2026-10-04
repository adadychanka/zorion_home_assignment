import { sql, type Kysely } from 'kysely';
import { createDb } from '../src/db/create-db';
import { startPostgres, type TestDatabase } from './support/postgres';

/**
 * A Postgres restart or failover drops connections that are checked out of the pool, e.g.
 * in the middle of a transfer transaction. pg-pool listens for 'error' only on idle
 * clients; an 'error' emitted with no listener is an uncaught exception that kills the
 * process. Here the dropped connection must fail only its own transaction.
 */
describe('connection loss', () => {
  let pg: TestDatabase;
  let db: Kysely<unknown>;
  let superuser: Kysely<unknown>;

  beforeAll(async () => {
    pg = await startPostgres();
    db = createDb<unknown>({ connectionString: pg.migratorUrl, poolMax: 2 });
    superuser = createDb<unknown>({
      connectionString: pg.container.getConnectionUri(),
      poolMax: 1,
    });
  });

  afterAll(async () => {
    await db.destroy();
    await superuser.destroy();
    await pg.container.stop();
  });

  it('fails only the transaction whose connection dropped between statements', async () => {
    const transaction = db.transaction().execute(async (trx) => {
      const { rows } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      // Restart / failover while the transaction is between statements (no active query).
      await sql`SELECT pg_terminate_backend(${rows[0]?.pid})`.execute(superuser);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await sql`SELECT 1`.execute(trx);
    });

    await expect(transaction).rejects.toThrow();
    // The pool replaced the dead client: the next query works.
    const { rows } = await sql<{ ok: number }>`SELECT 1 AS ok`.execute(db);
    expect(rows[0]?.ok).toBe(1);
  });
});
