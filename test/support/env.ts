import type { INestApplication } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { createDb } from '../../src/db/create-db';
import type { DB } from '../../src/db/db.types';
import { migrateToLatest } from '../../src/db/migrator';
import { seedAccounts } from '../../src/db/seed';
import { createTestApp } from './app';
import { startPostgres, type TestDatabase } from './postgres';

/**
 * Timeouts for tests that park requests on purpose. The production defaults (lock 2 s,
 * connect 2 s, statement 5 s) would turn a deliberate wait into a 503. Lock waits count
 * toward statement_timeout, so it stays above lock_timeout; both stay above the 5 s
 * budget of waitForLockWaiters.
 */
export const PATIENT_TIMEOUTS = {
  DB_LOCK_TIMEOUT_MS: '10000',
  DB_CONNECT_TIMEOUT_MS: '10000',
  DB_STATEMENT_TIMEOUT_MS: '20000',
} as const;

export interface TestEnvOptions {
  /** Nest app instances connected as the `app` role; 0 = database only. Default 1. */
  instances?: number;
  /** Extra env for every instance, e.g. PATIENT_TIMEOUTS. */
  appEnv?: Record<string, string>;
  /** Run seedAccounts (acc_1..acc_10, 1000 each) before the apps start. */
  seed?: boolean;
}

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('test env read before its beforeAll ran');
  return value;
}

/** One migrated Postgres container per test file, plus the requested app instances. */
export class TestEnv {
  #pg?: TestDatabase;
  #admin?: Kysely<DB>;
  #superuser?: Kysely<DB>;
  readonly #apps: INestApplication[] = [];

  get pg(): TestDatabase {
    return required(this.#pg);
  }

  /** `migrator` role: arranges data and reads balances behind the API's back. */
  get admin(): Kysely<DB> {
    return required(this.#admin);
  }

  /** Superuser: only it may pg_terminate_backend() the `app` role's connections. */
  get superuser(): Kysely<DB> {
    return required(this.#superuser);
  }

  /** The first app instance. */
  get app(): INestApplication {
    return required(this.#apps[0]);
  }

  get apps(): readonly INestApplication[] {
    return this.#apps;
  }

  async start(options: TestEnvOptions): Promise<void> {
    this.#pg = await startPostgres();
    this.#admin = createDb<DB>({ connectionString: this.#pg.migratorUrl, poolMax: 4 });
    // pg connects lazily: this pool opens a connection only if a test uses it.
    this.#superuser = createDb<DB>({
      connectionString: this.#pg.container.getConnectionUri(),
      poolMax: 1,
    });
    await migrateToLatest(this.#admin);
    if (options.seed === true) await seedAccounts(this.#admin);

    const appEnv = { DATABASE_URL: this.#pg.appUrl, ...options.appEnv };
    for (let i = 0; i < (options.instances ?? 1); i += 1) {
      // Separate Nest containers → separate pools, no shared memory: like separate pods.
      this.#apps.push(await createTestApp(appEnv));
    }
  }

  async stop(): Promise<void> {
    await Promise.all(this.#apps.map((app) => app.close()));
    await this.#superuser?.destroy();
    await this.#admin?.destroy();
    await this.#pg?.container.stop();
  }
}

/**
 * Registers beforeAll/afterAll for a TestEnv. Call it first inside `describe`, so the env
 * is ready before the file's own beforeAll; read its fields only inside hooks and tests.
 */
export function useTestEnv(options: TestEnvOptions = {}): TestEnv {
  const env = new TestEnv();
  beforeAll(async () => {
    await env.start(options);
  });
  afterAll(async () => {
    await env.stop();
  });
  return env;
}
