import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { FileMigrationProvider, Migrator, type Kysely } from 'kysely';

// The migrator is schema-agnostic and must accept Kysely<DB> as well as an untyped instance.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function migrateToLatest(db: Kysely<any>): Promise<void> {
  const migrator = new Migrator({
    db,
    // Every file in ./migrations is a migration: .ts under ts-jest/ts-node, .js in dist/
    // (.d.ts and .js.map are skipped). This works under Jest because Kysely 0.28's CommonJS
    // build loads the files with require(); an ESM-only Kysely (0.29+) would use import(),
    // which Jest rejects without --experimental-vm-modules.
    provider: new FileMigrationProvider({
      fs,
      path,
      migrationFolder: path.join(__dirname, 'migrations'),
    }),
    // Pre-created by docker/postgres/init/01-roles.sh; Kysely creates it when missing (tests).
    migrationTableSchema: 'migrations',
    // Postgres has transactional DDL, so Kysely runs all pending migrations in ONE
    // transaction: any failure rolls back the whole batch. Statements that cannot run in a
    // transaction — notably CREATE INDEX CONCURRENTLY, used to index a large table without
    // blocking writes — fail here; they need `disableTransactions: true`, which gives up
    // that all-or-nothing guarantee (ship such a migration on its own).
  });
  const { error, results } = await migrator.migrateToLatest();
  for (const result of results ?? []) {
    console.info(`migration ${result.migrationName}: ${result.status}`);
  }
  if (error !== undefined) {
    throw error instanceof Error ? error : new Error('migration failed', { cause: error });
  }
}
