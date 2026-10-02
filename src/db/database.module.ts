import {
  Global,
  Inject,
  Module,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql, type Kysely } from 'kysely';
import type { Env } from '../config/env.schema';
import { createDb } from './create-db';
import type { DB } from './db.types';

export const KYSELY = Symbol('KYSELY');

@Global()
@Module({
  providers: [
    {
      provide: KYSELY,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>): Kysely<DB> =>
        createDb<DB>({
          connectionString: config.get('DATABASE_URL', { infer: true }),
          poolMax: config.get('DB_POOL_MAX', { infer: true }),
          logQueries: config.get('LOG_QUERIES', { infer: true }),
        }),
    },
  ],
  exports: [KYSELY],
})
export class DatabaseModule implements OnModuleInit, OnApplicationShutdown {
  constructor(
    @Inject(KYSELY) private readonly db: Kysely<DB>,
    private readonly config: ConfigService<Env, true>,
  ) {}

  // Fail at startup, not on the first request: a wrong password or an unreachable
  // host would otherwise leave a "running" app that answers every request with 500.
  async onModuleInit(): Promise<void> {
    try {
      await sql`select 1`.execute(this.db);
    } catch (error) {
      const url = new URL(this.config.get('DATABASE_URL', { infer: true }));
      const reason = error instanceof Error ? error.message : 'unknown error';
      throw new Error(
        `Cannot connect to the database at ${url.host} as ${decodeURIComponent(url.username)}: ${reason}`,
        { cause: error },
      );
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.db.destroy();
  }
}
