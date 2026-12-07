import { describe, expect, it } from 'vitest';
import { parseEnv } from '../config/env.ts';

describe('env validation', () => {
  const validBase = {
    DATABASE_URL: 'postgres://pos:pos@localhost:5432/pos_test',
  };

  it('parses minimal valid env with secure defaults', () => {
    const env = parseEnv(validBase);
    expect(env.NODE_ENV).toBe('development');
    expect(env.SESSION_COOKIE_SECURE).toBe(true);
    expect(env.SESSION_COOKIE_SAME_SITE).toBe('Lax');
    expect(env.TRUSTED_PROXY_IPS).toEqual([]);
    expect(env.API_PORT).toBe(3001);
  });

  it('rejects missing or invalid DATABASE_URL', () => {
    expect(() => parseEnv({})).toThrow();
    expect(() => parseEnv({ DATABASE_URL: 'mysql://localhost/db' })).toThrow();
  });

  it('rejects invalid SESSION_COOKIE_SECURE or TRUSTED_PROXY_IPS or API_PORT', () => {
    expect(() =>
      parseEnv({ ...validBase, SESSION_COOKIE_SECURE: 'yes' }),
    ).toThrow();
    expect(() =>
      parseEnv({ ...validBase, TRUSTED_PROXY_IPS: '127.0.0.1,not-an-ip' }),
    ).toThrow();
    expect(() => parseEnv({ ...validBase, API_PORT: '99999' })).toThrow();
  });

  it('parses valid TRUSTED_PROXY_IPS list', () => {
    const env = parseEnv({
      ...validBase,
      TRUSTED_PROXY_IPS: '127.0.0.1, ::1 , 10.0.0.5',
    });
    expect(env.TRUSTED_PROXY_IPS).toEqual(['127.0.0.1', '::1', '10.0.0.5']);
  });
});
