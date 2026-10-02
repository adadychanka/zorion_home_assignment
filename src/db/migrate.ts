import { z } from 'zod';
import { createDb } from './create-db';
import type { DB } from './db.types';
import { migrateToLatest } from './migrator';
import { seedAccounts } from './seed';

const cliEnvSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  SEED: z.stringbool().default(false),
});

async function main(): Promise<void> {
  const env = cliEnvSchema.parse(process.env);
  const db = createDb<DB>({ connectionString: env.DATABASE_URL, poolMax: 1 });
  try {
    await migrateToLatest(db);
    if (env.SEED) {
      await seedAccounts(db);
      console.info('seed: accounts ensured');
    }
  } finally {
    await db.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
