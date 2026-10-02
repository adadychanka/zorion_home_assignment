import { Migrator, type Kysely, type Migration } from 'kysely';
import * as createAccounts from './migrations/2026_10_02_001_create_accounts';

// Explicit list instead of reading a folder: identical behaviour in ts-jest and in dist/.
const migrations: Record<string, Migration> = {
  '2026_10_02_001_create_accounts': createAccounts,
};

// The migrator is schema-agnostic and must accept Kysely<DB> as well as an untyped instance.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function migrateToLatest(db: Kysely<any>): Promise<void> {
  const migrator = new Migrator({
    db,
    provider: { getMigrations: () => Promise.resolve(migrations) },
    // Pre-created by docker/postgres/init/01-roles.sh; Kysely creates it when missing (tests).
    migrationTableSchema: 'migrations',
  });
  const { error, results } = await migrator.migrateToLatest();
  for (const result of results ?? []) {
    console.info(`migration ${result.migrationName}: ${result.status}`);
  }
  if (error !== undefined) {
    throw error instanceof Error ? error : new Error('migration failed', { cause: error });
  }
}
