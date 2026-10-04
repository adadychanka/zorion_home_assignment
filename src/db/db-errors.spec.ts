import { isRetryableTransactionError, isTemporaryDatabaseFailure } from './db-errors';

const pgError = (code: string): Error => Object.assign(new Error(code), { code });

describe('db-errors', () => {
  it.each(['40P01', '40001'])('%s is retryable', (code) => {
    expect(isRetryableTransactionError(pgError(code))).toBe(true);
  });

  it.each(['55P03', '57014', '23514', '23505'])('%s is not retryable', (code) => {
    expect(isRetryableTransactionError(pgError(code))).toBe(false);
  });

  it.each([
    ['lock_timeout', pgError('55P03')],
    ['statement_timeout', pgError('57014')],
    ['connection refused', pgError('ECONNREFUSED')],
    ['connection reset', pgError('ECONNRESET')],
    ['pool acquire timeout', new Error('timeout exceeded when trying to connect')],
    ['connection terminated', new Error('Connection terminated unexpectedly')],
    ['admin shutdown', pgError('57P01')],
    ['crash shutdown', pgError('57P02')],
    ['cannot connect now (starting / failover)', pgError('57P03')],
    ['too many connections', pgError('53300')],
    ['connection failure', pgError('08006')],
    ['connection does not exist', pgError('08003')],
    [
      'ROLLBACK on a broken client',
      new Error('Client has encountered a connection error and is not queryable'),
    ],
    ['query on a closed client', new Error('Client was closed and is not queryable')],
  ])('%s is a temporary failure', (_name, error) => {
    expect(isTemporaryDatabaseFailure(error)).toBe(true);
  });

  it.each([pgError('23514'), pgError('42501'), new Error('boom'), 'not an error'])(
    '%p is not a temporary failure',
    (error) => {
      expect(isTemporaryDatabaseFailure(error)).toBe(false);
    },
  );
});
