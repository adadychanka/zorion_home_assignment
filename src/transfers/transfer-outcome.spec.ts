import { decideOutcome, REJECTION } from './transfer-outcome';

const base = { lockedAccounts: 2, fromBalance: 1000, toBalance: 0, amount: 10 };

describe('decideOutcome', () => {
  it.each([
    ['one account locked', { lockedAccounts: 1 }],
    ['sender missing', { fromBalance: undefined }],
    ['recipient missing', { toBalance: undefined }],
  ])('rejects with account not found: %s', (_name, patch) => {
    expect(decideOutcome({ ...base, ...patch })).toEqual({
      status: 'rejected',
      reason: REJECTION.ACCOUNT_NOT_FOUND,
    });
  });

  it('rejects when funds are insufficient', () => {
    expect(decideOutcome({ ...base, fromBalance: 99, amount: 100 })).toEqual({
      status: 'rejected',
      reason: REJECTION.INSUFFICIENT_FUNDS,
    });
  });

  it('completes when the balance covers the amount exactly', () => {
    expect(decideOutcome({ ...base, fromBalance: 100, amount: 100 })).toEqual({
      status: 'completed',
      reason: null,
    });
  });

  it('rejects a credit that would exceed Number.MAX_SAFE_INTEGER', () => {
    expect(decideOutcome({ ...base, toBalance: Number.MAX_SAFE_INTEGER - 5, amount: 6 })).toEqual({
      status: 'rejected',
      reason: REJECTION.BALANCE_LIMIT,
    });
  });

  it('allows a credit that lands exactly on Number.MAX_SAFE_INTEGER', () => {
    expect(decideOutcome({ ...base, toBalance: Number.MAX_SAFE_INTEGER - 5, amount: 5 })).toEqual({
      status: 'completed',
      reason: null,
    });
  });

  it('checks funds before the recipient limit', () => {
    expect(
      decideOutcome({ ...base, fromBalance: 1, toBalance: Number.MAX_SAFE_INTEGER, amount: 2 }),
    ).toEqual({ status: 'rejected', reason: REJECTION.INSUFFICIENT_FUNDS });
  });
});
