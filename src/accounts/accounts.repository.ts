import { Inject, Injectable } from '@nestjs/common';
import type { Kysely } from 'kysely';
import { KYSELY } from '../db/database.module';
import type { DB } from '../db/db.types';

@Injectable()
export class AccountsRepository {
  constructor(@Inject(KYSELY) private readonly db: Kysely<DB>) {}

  findById(id: string): Promise<{ id: string; balance: number } | undefined> {
    return this.db
      .selectFrom('accounts')
      .select(['id', 'balance'])
      .where('id', '=', id)
      .executeTakeFirst();
  }
}
