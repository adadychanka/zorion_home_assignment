import { Logger } from '@nestjs/common';

/** Runs `fn` and returns its result plus every Nest `warn` message logged meanwhile. */
export async function captureWarnings<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; warnings: string[] }> {
  const spy = jest.spyOn(Logger.prototype, 'warn');
  try {
    const result = await fn();
    // Read the calls before mockRestore() in `finally`, which clears them.
    return { result, warnings: spy.mock.calls.map(([message]) => String(message)) };
  } finally {
    spy.mockRestore();
  }
}
