import { decideOutcome, REJECTION } from './transfer-outcome';

describe('decideOutcome', () => {
  it('rejects when an account is missing', () => {
    expect(decideOutcome(1, 1000, 10)).toEqual({
      status: 'rejected',
      reason: REJECTION.ACCOUNT_NOT_FOUND,
    });
    expect(decideOutcome(2, undefined, 10)).toEqual({
      status: 'rejected',
      reason: REJECTION.ACCOUNT_NOT_FOUND,
    });
  });

  it('rejects when funds are insufficient', () => {
    expect(decideOutcome(2, 99, 100)).toEqual({
      status: 'rejected',
      reason: REJECTION.INSUFFICIENT_FUNDS,
    });
  });

  it('completes when the balance covers the amount exactly', () => {
    expect(decideOutcome(2, 100, 100)).toEqual({ status: 'completed', reason: null });
  });
});
