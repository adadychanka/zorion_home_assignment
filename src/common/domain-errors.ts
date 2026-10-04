/** The idempotency key already belongs to a request with different from/to/amount. */
export class IdempotencyConflictError extends Error {
  constructor() {
    super('idempotency key reused with different parameters');
    this.name = 'IdempotencyConflictError';
  }
}
