export interface SentTransfer {
  from_account_id: string;
  to_account_id: string;
  amount: number;
  httpStatus: number;
}

/**
 * The reconciliation invariant: final = initial − Σ successful debits + Σ successful credits.
 * Only a 200 moves money; any other answer must have moved none.
 */
export function expectedBalances(
  initial: ReadonlyMap<string, number>,
  sent: readonly SentTransfer[],
): Map<string, number> {
  const expected = new Map(initial);
  for (const t of sent) {
    if (t.httpStatus !== 200) continue;
    expected.set(t.from_account_id, (expected.get(t.from_account_id) ?? 0) - t.amount);
    expected.set(t.to_account_id, (expected.get(t.to_account_id) ?? 0) + t.amount);
  }
  return expected;
}
