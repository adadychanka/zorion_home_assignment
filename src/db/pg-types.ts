import { TypeOverrides, types } from 'pg';

/** pg returns int8 as a string by default; balances fit in a safe JS integer. */
export function parseInt8(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError(`int8 value ${value} is outside the safe integer range`);
  }
  return parsed;
}

/** Per-pool parser overrides; pg's global type registry stays untouched. */
export const pgTypes = new TypeOverrides();
pgTypes.setTypeParser(types.builtins.INT8, parseInt8);
