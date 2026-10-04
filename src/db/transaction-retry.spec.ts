import { withTransactionRetry } from './transaction-retry';

const pgError = (code: string): Error => Object.assign(new Error(code), { code });
const noSleep = (): Promise<void> => Promise.resolve();

/** Fails with the given errors in order, then resolves 'ok'. Counts calls. */
function sequence(...errors: Error[]): { fn: () => Promise<string>; calls: () => number } {
  let calls = 0;
  return {
    fn: () => {
      const error = errors[calls];
      calls += 1;
      return error === undefined ? Promise.resolve('ok') : Promise.reject(error);
    },
    calls: () => calls,
  };
}

describe('withTransactionRetry', () => {
  it('retries a deadlock and returns the eventual result', async () => {
    const { fn, calls } = sequence(pgError('40P01'), pgError('40001'));
    const warnings: string[] = [];
    const logger = { warn: (message: string) => void warnings.push(message) };

    await expect(withTransactionRetry(fn, { sleep: noSleep, logger })).resolves.toBe('ok');
    expect(calls()).toBe(3);
    expect(warnings).toHaveLength(2);
  });

  it('gives up after 3 attempts and rethrows the last error', async () => {
    const { fn, calls } = sequence(
      pgError('40P01'),
      pgError('40P01'),
      pgError('40P01'),
      pgError('40P01'),
    );
    await expect(withTransactionRetry(fn, { sleep: noSleep })).rejects.toMatchObject({
      code: '40P01',
    });
    expect(calls()).toBe(3);
  });

  it.each(['55P03', '57014', '23514'])('does not retry %s', async (code) => {
    const { fn, calls } = sequence(pgError(code));
    await expect(withTransactionRetry(fn, { sleep: noSleep })).rejects.toMatchObject({ code });
    expect(calls()).toBe(1);
  });

  it('waits 10–50 ms between attempts', async () => {
    const delays: number[] = [];
    const sleep = (ms: number): Promise<void> => {
      delays.push(ms);
      return Promise.resolve();
    };
    const { fn } = sequence(pgError('40P01'));
    await withTransactionRetry(fn, { sleep, random: () => 0.999 });
    expect(delays).toEqual([50]);
  });
});
