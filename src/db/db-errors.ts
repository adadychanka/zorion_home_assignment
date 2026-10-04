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
// Server-side outages: shutdown / restart / failover (57P0x), connection limit (53300).
const OUTAGE_SQLSTATES = new Set(['57P01', '57P02', '57P03', '53300']);
// pg / pg-pool errors that carry no code. A backend killed mid-transaction surfaces as one
// of these, not as 57P01: Kysely runs ROLLBACK on the dead client and rethrows the
// ROLLBACK's error ("Connection terminated unexpectedly" in the e2e test; "not queryable"
// if the client was already marked broken when ROLLBACK was sent).
const DRIVER_UNAVAILABLE_MESSAGES = [
  'timeout exceeded when trying to connect',
  'Connection terminated unexpectedly',
  'Connection terminated due to connection timeout',
  'Client has encountered a connection error and is not queryable',
  'Client was closed and is not queryable',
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
  // 08xxx: SQLSTATE class "connection exception".
  if (code !== undefined && (OUTAGE_SQLSTATES.has(code) || code.startsWith('08'))) return true;
  if (code !== undefined && NETWORK_ERROR_CODES.has(code)) return true;
  return (
    error instanceof Error && DRIVER_UNAVAILABLE_MESSAGES.some((m) => error.message.includes(m))
  );
}
