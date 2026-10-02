import { validateEnv } from './env.schema';

describe('validateEnv', () => {
  const base = { DATABASE_URL: 'postgres://app:app@localhost:5432/zorion' };

  it('applies defaults', () => {
    expect(validateEnv(base)).toEqual({
      NODE_ENV: 'development',
      PORT: 3000,
      DATABASE_URL: base.DATABASE_URL,
      DB_POOL_MAX: 10,
      LOG_QUERIES: false,
    });
  });

  it('coerces numeric and boolean strings', () => {
    const env = validateEnv({ ...base, PORT: '8080', DB_POOL_MAX: '20', LOG_QUERIES: 'true' });
    expect(env.PORT).toBe(8080);
    expect(env.DB_POOL_MAX).toBe(20);
    expect(env.LOG_QUERIES).toBe(true);
  });

  it('drops unrelated variables', () => {
    expect(validateEnv({ ...base, HOME: '/root' })).not.toHaveProperty('HOME');
  });

  it('fails fast when DATABASE_URL is missing', () => {
    expect(() => validateEnv({})).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-postgres DATABASE_URL', () => {
    expect(() => validateEnv({ DATABASE_URL: 'mysql://u:p@localhost/db' })).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-numeric PORT', () => {
    expect(() => validateEnv({ ...base, PORT: 'abc' })).toThrow(/PORT/);
  });
});
