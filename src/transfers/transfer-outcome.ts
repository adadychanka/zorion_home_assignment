/** Spec strings (plus BALANCE_LIMIT, our addition) — returned to clients verbatim. */
export const REJECTION = {
  INSUFFICIENT_FUNDS: 'insufficient funds',
  SELF_TRANSFER: 'self-transfer not allowed',
  ACCOUNT_NOT_FOUND: 'account not found',
  /** The credit would push the recipient past Number.MAX_SAFE_INTEGER (int8 → JS number). */
  BALANCE_LIMIT: 'balance limit exceeded',
} as const;

export type Outcome =
  { status: 'completed'; reason: null } | { status: 'rejected'; reason: string };

export interface OutcomeInput {
  lockedAccounts: number;
  fromBalance: number | undefined;
  toBalance: number | undefined;
  amount: number;
}

/**
 * Called while both account rows are locked FOR UPDATE, so neither balance can change
 * before COMMIT. CHECK constraints (0 <= balance <= 2^53 − 1) stay as backstops.
 */
export function decideOutcome({
  lockedAccounts,
  fromBalance,
  toBalance,
  amount,
}: OutcomeInput): Outcome {
  if (lockedAccounts < 2 || fromBalance === undefined || toBalance === undefined) {
    return { status: 'rejected', reason: REJECTION.ACCOUNT_NOT_FOUND };
  }
  if (fromBalance < amount) {
    return { status: 'rejected', reason: REJECTION.INSUFFICIENT_FUNDS };
  }
  // Written as a subtraction so the comparison itself cannot exceed the safe range.
  if (toBalance > Number.MAX_SAFE_INTEGER - amount) {
    return { status: 'rejected', reason: REJECTION.BALANCE_LIMIT };
  }
  return { status: 'completed', reason: null };
}
