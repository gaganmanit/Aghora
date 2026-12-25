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

  it('leaves SSO off when its variables are unset or empty, and rejects a short SSO_PROXY_SECRET', () => {
    const off = loadConfig({ ...base, SSO_OWNER_USERNAME: '', SSO_PROXY_SECRET: '' });
    expect(off.SSO_OWNER_USERNAME).toBeUndefined();
    expect(off.SSO_PROXY_SECRET).toBeUndefined();
    const on = loadConfig({ ...base, SSO_OWNER_USERNAME: 'gagan', SSO_PROXY_SECRET: 's'.repeat(32) });
    expect(on).toMatchObject({ SSO_OWNER_USERNAME: 'gagan', SSO_PROXY_SECRET: 's'.repeat(32) });
    expect(() => loadConfig({ ...base, SSO_PROXY_SECRET: 'short' })).toThrow(/at least 32/);
    for (const bad of ['a$b'.padEnd(40, 'x'), 'a"b'.padEnd(40, 'x'), 'a;b'.padEnd(40, 'x'), 'a b'.padEnd(40, 'x')]) {
      expect(() => loadConfig({ ...base, SSO_PROXY_SECRET: bad })).toThrow(/letters, digits/);
    }
    expect(loadConfig({ ...base, SSO_PROXY_SECRET: 'Ab_-'.repeat(10) }).SSO_PROXY_SECRET).toBe('Ab_-'.repeat(10));
  });

  it('takes only bare https addresses for APP_URL and SSO_URL, and a long WEBSITE_ENQUIRY_KEY', () => {
    expect(loadConfig({ ...base, APP_URL: '', SSO_URL: '', WEBSITE_ENQUIRY_KEY: '' })).toMatchObject({ APP_URL: undefined, SSO_URL: undefined, WEBSITE_ENQUIRY_KEY: undefined });
    expect(loadConfig({ ...base, APP_URL: 'https://erp.firm.example' }).APP_URL).toBe('https://erp.firm.example');
    for (const bad of ['http://erp.firm.example', 'https://erp.firm.example/', 'erp.firm.example']) expect(() => loadConfig({ ...base, APP_URL: bad })).toThrow(/https/);
    expect(() => loadConfig({ ...base, WEBSITE_ENQUIRY_KEY: 'short' })).toThrow(/at least 32/);
  });
});
