import * as path from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';

// Same image as docker-compose.yml, so tests run against the version that ships.
const POSTGRES_IMAGE = 'postgres:18.6-trixie';
// The same init script compose uses: tests see exactly the production grants.
const ROLES_SCRIPT = path.resolve(__dirname, '../../docker/postgres/init/01-roles.sh');

export interface TestDatabase {
  container: StartedPostgreSqlContainer;
  /** Owns the schema: run migrations and seed/arrange test data with it. */
  migratorUrl: string;
  /** DML only: the service connects with it, exactly as in docker-compose. */
  appUrl: string;
}

export async function startPostgres(): Promise<TestDatabase> {
  const container = await new PostgreSqlContainer(POSTGRES_IMAGE)
    .withDatabase('zorion')
    .withUsername('postgres')
    .withPassword('postgres')
    .withEnvironment({ MIGRATOR_DB_PASSWORD: 'migrator', APP_DB_PASSWORD: 'app' })
    .withCopyFilesToContainer([
      { source: ROLES_SCRIPT, target: '/docker-entrypoint-initdb.d/01-roles.sh', mode: 0o755 },
    ])
    .start();
  const url = (user: string, password: string): string =>
    `postgres://${user}:${password}@${container.getHost()}:${String(container.getPort())}/zorion`;
  return { container, migratorUrl: url('migrator', 'migrator'), appUrl: url('app', 'app') };
}
