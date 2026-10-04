/** Spec strings — returned to clients verbatim. */
export const REJECTION = {
  INSUFFICIENT_FUNDS: 'insufficient funds',
  SELF_TRANSFER: 'self-transfer not allowed',
  ACCOUNT_NOT_FOUND: 'account not found',
} as const;

export type Outcome =
  { status: 'completed'; reason: null } | { status: 'rejected'; reason: string };

/**
 * Called while both account rows are locked FOR UPDATE, so `fromBalance` cannot change
 * before COMMIT. The CHECK (balance >= 0) stays as a backstop, not the main path.
 */
export function decideOutcome(
  lockedAccounts: number,
  fromBalance: number | undefined,
  amount: number,
): Outcome {
  if (lockedAccounts < 2 || fromBalance === undefined) {
    return { status: 'rejected', reason: REJECTION.ACCOUNT_NOT_FOUND };
  }
  if (fromBalance < amount) {
    return { status: 'rejected', reason: REJECTION.INSUFFICIENT_FUNDS };
  }
  return { status: 'completed', reason: null };
}
