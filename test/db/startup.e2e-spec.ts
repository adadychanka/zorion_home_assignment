import { Test } from '@nestjs/testing';

describe('startup', () => {
  it('fails with a readable error when the database is unreachable', async () => {
    // Nothing listens on port 1: the connection is refused at once.
    process.env.DATABASE_URL = 'postgres://app:secret@127.0.0.1:1/zorion';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('../../src/app.module') as typeof import('../../src/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication();

    const error: unknown = await app.init().then(
      () => undefined,
      (e: unknown) => e,
    );

    expect(error).toBeInstanceOf(Error);
    const { message } = error as Error;
    expect(message).toMatch(/Cannot connect to the database at 127\.0\.0\.1:1 as app/);
    expect(message).not.toContain('secret');
  });
});
