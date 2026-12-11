import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

const base = {
  DATABASE_URL: 'postgres://x@localhost/db',
  JWT_SECRET: 'a'.repeat(32),
  FILES_DIR: '/tmp/files',
};

describe('loadConfig', () => {
  it('leaves TRUST_PROXY and LOG_LEVEL unset by default', () => {
    const c = loadConfig({ ...base });
    expect(c.TRUST_PROXY).toBeUndefined();
    expect(c.LOG_LEVEL).toBeUndefined();
    expect(c.PORT).toBe(3000);
  });

  it.each([
    ['true', true],
    ['false', false],
    ['', false],
    ['10.0.0.0/8', ['10.0.0.0/8']],
    ['127.0.0.1, 172.16.0.0/12', ['127.0.0.1', '172.16.0.0/12']],
  ])('parses TRUST_PROXY=%j', (raw, expected) => {
    expect(loadConfig({ ...base, TRUST_PROXY: raw }).TRUST_PROXY).toEqual(expected);
  });

  it('accepts a pino log level and rejects anything else', () => {
    expect(loadConfig({ ...base, LOG_LEVEL: 'info' }).LOG_LEVEL).toBe('info');
    expect(loadConfig({ ...base, LOG_LEVEL: '' }).LOG_LEVEL).toBeUndefined();
    expect(() => loadConfig({ ...base, LOG_LEVEL: 'loud' })).toThrow();
  });

  it('rejects a short JWT_SECRET', () => {
    expect(() => loadConfig({ ...base, JWT_SECRET: 'short' })).toThrow(/at least 32/);
  });
});
