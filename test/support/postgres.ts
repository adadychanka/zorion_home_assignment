import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';

// Same image as docker-compose.yml, so tests run against the version that ships.
const POSTGRES_IMAGE = 'postgres:18.6-trixie';

export function startPostgres(): Promise<StartedPostgreSqlContainer> {
  return new PostgreSqlContainer(POSTGRES_IMAGE).start();
}
