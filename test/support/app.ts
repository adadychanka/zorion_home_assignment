import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { configureApp } from '../../src/app.setup';

/**
 * ConfigModule.forRoot validates env when app.module is evaluated, so the env must be
 * set before the module is loaded. `require`, not `await import()`: under module=nodenext
 * TS keeps import() native, which Jest's CommonJS runtime rejects.
 */
export async function createTestApp(env: Record<string, string>): Promise<INestApplication> {
  Object.assign(process.env, env);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { AppModule } = require('../../src/app.module') as typeof import('../../src/app.module');
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication();
  configureApp(app);
  // A listening server: supertest reuses it instead of binding one per request
  // (concurrent requests would otherwise pile listeners onto the same server).
  await app.listen(0, '127.0.0.1');
  return app;
}
