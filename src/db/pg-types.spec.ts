import { parseInt8 } from './pg-types';

describe('parseInt8', () => {
  it('parses int8 text into a number', () => {
    expect(parseInt8('1000')).toBe(1000);
    expect(parseInt8('0')).toBe(0);
    expect(parseInt8('-5')).toBe(-5);
  });

  it('accepts Number.MAX_SAFE_INTEGER', () => {
    expect(parseInt8('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('throws instead of silently losing precision', () => {
    expect(() => parseInt8('9007199254740993')).toThrow(RangeError);
  });
});
