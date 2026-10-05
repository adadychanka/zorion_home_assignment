import { sql } from 'kysely';
import { seedAccounts } from '../../src/db/seed';
import { useTestEnv } from '../support/env';

describe('seedAccounts', () => {
  const env = useTestEnv({ instances: 0 });

  beforeEach(async () => {
    await sql`TRUNCATE accounts`.execute(env.admin);
  });

  it('creates acc_1..acc_10 with 1000 each (total 10000) as JS numbers', async () => {
    await seedAccounts(env.admin);
    const rows = await env.admin.selectFrom('accounts').select(['id', 'balance']).execute();

    expect(rows.map((r) => r.id).sort()).toEqual(
      Array.from({ length: 10 }, (_, i) => `acc_${String(i + 1)}`).sort(),
    );
    expect(rows.every((r) => typeof r.balance === 'number')).toBe(true);
    expect(rows.reduce((sum, r) => sum + r.balance, 0)).toBe(10_000);
  });

  it('does not reset balances when run again', async () => {
    await seedAccounts(env.admin);
    await env.admin
      .updateTable('accounts')
      .set({ balance: 900 })
      .where('id', '=', 'acc_1')
      .execute();

    await seedAccounts(env.admin);

    const acc1 = await env.admin
      .selectFrom('accounts')
      .select('balance')
      .where('id', '=', 'acc_1')
      .executeTakeFirstOrThrow();
    expect(acc1.balance).toBe(900);
  });
});
