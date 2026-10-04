import type { Logger } from '@nestjs/common';
import { errorCode, isRetryableTransactionError } from './db-errors';

export interface RetryOptions {
  attempts?: number;
  logger?: Pick<Logger, 'warn'>;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Re-runs the WHOLE transaction on deadlock / serialization failure. A single statement
 * cannot be retried: after an error the transaction is aborted. Ordered row locks make
 * deadlocks unexpected; this is defence in depth.
 */
export async function withTransactionRetry<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const attempts = options.attempts ?? 3;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;

  // No loop condition on purpose: every path either returns or throws.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      if (!isRetryableTransactionError(error) || attempt >= attempts) throw error;
      options.logger?.warn(
        `transaction failed with ${String(errorCode(error))}, retrying (attempt ${String(attempt + 1)}/${String(attempts)})`,
      );
      // 10–50 ms jitter so colliding transactions do not retry in lockstep.
      await sleep(10 + Math.floor(random() * 41));
    }
  }
}
