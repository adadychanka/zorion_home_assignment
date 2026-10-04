/** SQLSTATE codes the service handles explicitly (see docs: errors, retries, timeouts). */
export const PG = {
  DEADLOCK_DETECTED: '40P01',
  SERIALIZATION_FAILURE: '40001',
  LOCK_NOT_AVAILABLE: '55P03', // lock_timeout
  QUERY_CANCELED: '57014', // statement_timeout
  CHECK_VIOLATION: '23514',
} as const;

// Node socket errors raised by the pg driver when the server is unreachable.
const NETWORK_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
]);
// pg / pg-pool errors that carry no code.
const DRIVER_UNAVAILABLE_MESSAGES = [
  'timeout exceeded when trying to connect',
  'Connection terminated unexpectedly',
  'Connection terminated due to connection timeout',
];

export function errorCode(error: unknown): string | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
  ) {
    return error.code;
  }
  return undefined;
}

/** Safe to retry the whole transaction: Postgres rolled it back and nothing was applied. */
export function isRetryableTransactionError(error: unknown): boolean {
  const code = errorCode(error);
  return code === PG.DEADLOCK_DETECTED || code === PG.SERIALIZATION_FAILURE;
}

/** Overload or outage: answer 503 at once; retrying inside the server would add load. */
export function isTemporaryDatabaseFailure(error: unknown): boolean {
  const code = errorCode(error);
  if (code === PG.LOCK_NOT_AVAILABLE || code === PG.QUERY_CANCELED) return true;
  if (code !== undefined && NETWORK_ERROR_CODES.has(code)) return true;
  return (
    error instanceof Error && DRIVER_UNAVAILABLE_MESSAGES.some((m) => error.message.includes(m))
  );
}
