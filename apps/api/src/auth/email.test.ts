import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { TOTP } from 'otpauth';
import { linkSsoOwner } from '../admin/commands.js';
import type { Db } from '../db/client.js';
import { auditLog } from '../db/schema/documents.js';
import { users } from '../db/schema/identity.js';
import { seed } from '../db/seed.js';
import type { Mail } from '../mail.js';
import { testApp } from '../test/helpers.js';
import { EmailCodeStore, MAX_TRIES } from './email.js';
import { startSession } from './session.js';

const PASSWORD = 'owner-pass-1';
let ctx: Awaited<ReturnType<typeof testApp>>;
let app: FastifyInstance;
let db: Db;
let staffId: string;
let ssoId: string;
let mails: Mail[] = [];
let failSend = false;
let ip = 0;

beforeAll(async () => {
  ctx = await testApp({}, async (m) => {
    if (failSend) throw new Error('smtp down');
    mails.push(m);
  });
  ({ app, db } = ctx);
  await seed(db, { ownerPhone: '9800000001', ownerPassword: PASSWORD });
  staffId = (await db.select().from(users))[0]!.id;
  ssoId = (await linkSsoOwner(db, { ssoUsername: 'gagan', name: 'Gaggan' })).id;
});
beforeEach(async () => {
  mails = [];
  failSend = false;
  await db.update(users).set({ email: null, active: true, totpEnabled: false, totpSecret: null });
});
afterAll(async () => {
  await ctx.close();
});

const post = (url: string, payload: object, token?: string, remoteAddress = `10.3.0.${++ip}`) =>
  app.inject({ method: 'POST', url, payload, remoteAddress, headers: token ? { authorization: `Bearer ${token}` } : {} });
const codeIn = (m: Mail) => /\b\d{6}\b/.exec(m.text)![0];
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');
const setEmail = (id: string, email: string) => db.update(users).set({ email }).where(eq(users.id, id));
const verify = (body: object) => post('/api/auth/email/verify', { device: 'phone', ...body });

async function ask(email: string) {
  const res = await post('/api/auth/email/code', { email });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().requestId as string;
}
async function tokenOf(id: string) {
  const [u] = await db.select().from(users).where(eq(users.id, id));
  return (await startSession(app, u!, { device: 'test', ip: '1.1.1.1' })).accessToken;
}

describe('sign-in with an emailed code', () => {
  it('signs in the SSO owner, once per code, and audits it', async () => {
    await setEmail(ssoId, 'a1@x.in');
    const requestId = await ask(' A1@X.in ');
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe('a1@x.in');
    const code = codeIn(mails[0]!);
    const res = await verify({ requestId, code: `${code.slice(0, 3)} ${code.slice(3)}` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().user).toMatchObject({ id: ssoId, ssoUsername: 'gagan' });
    const me = await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${res.json().accessToken}` } });
    expect(me.json().id).toBe(ssoId);
    expect((await verify({ requestId, code })).statusCode).toBe(401);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, 'auth.email_login'));
    expect(rows.at(-1)).toMatchObject({ actorId: ssoId, entityId: ssoId, after: { email: 'a1@x.in' } });
    expect(JSON.stringify(rows)).not.toContain(code);
  });

  it('gives one session when the same code arrives twice at once', async () => {
    await setEmail(ssoId, 'a2@x.in');
    const requestId = await ask('a2@x.in');
    const code = codeIn(mails[0]!);
    const both = await Promise.all([verify({ requestId, code }), verify({ requestId, code })]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 401]);
  });

  it('answers alike for unknown, inactive and ambiguous emails, and sends nothing', async () => {
    await setEmail(staffId, 'a3@x.in');
    await db.update(users).set({ active: false }).where(eq(users.id, staffId));
    await ask('a3@x.in');
    await ask('nobody@x.in');
    await db.update(users).set({ active: true });
    await setEmail(ssoId, 'A3@x.in');
    await ask('a3@x.in');
    expect(mails).toEqual([]);
  });

  it('stops a code after too many wrong tries', async () => {
    await setEmail(staffId, 'a4@x.in');
    const requestId = await ask('a4@x.in');
    const code = codeIn(mails[0]!);
    for (let i = 0; i < MAX_TRIES; i++) expect((await verify({ requestId, code: wrong(code) })).statusCode).toBe(401);
    expect((await verify({ requestId, code })).json()).toMatchObject({ code: 'INVALID_CODE' });
  });

  it('refuses a code from another request, or after the account was deactivated or moved to another email', async () => {
    await setEmail(staffId, 'a5@x.in');
    const requestId = await ask('a5@x.in');
    const code = codeIn(mails[0]!);
    expect((await verify({ requestId: await ask('someone@x.in'), code })).statusCode).toBe(401);
    await db.update(users).set({ active: false }).where(eq(users.id, staffId));
    expect((await verify({ requestId, code })).statusCode).toBe(401);
    await db.update(users).set({ active: true, email: 'a5-new@x.in' }).where(eq(users.id, staffId));
    expect((await verify({ requestId, code })).statusCode).toBe(401);
  });

  it('still asks for the authenticator code when two-step sign-in is on', async () => {
    const totpSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    await db.update(users).set({ email: 'a6@x.in', totpEnabled: true, totpSecret }).where(eq(users.id, staffId));
    const requestId = await ask('a6@x.in');
    const code = codeIn(mails[0]!);
    expect((await verify({ requestId, code })).json()).toMatchObject({ code: 'TOTP_REQUIRED' });
    const totp = new TOTP({ secret: totpSecret }).generate();
    expect((await verify({ requestId, code, totp: wrong(totp) })).json()).toMatchObject({ code: 'TOTP_INVALID' });
    expect((await verify({ requestId, code, totp })).statusCode).toBe(200);
  });

  it('limits codes per email, known or not', async () => {
    for (let i = 0; i < 5; i++) await ask('flood@x.in');
    expect((await post('/api/auth/email/code', { email: 'flood@x.in' })).statusCode).toBe(429);
  });

  it('does not reveal a failed send, and leaves password sign-in closed to the SSO owner', async () => {
    await setEmail(ssoId, 'a7@x.in');
    failSend = true;
    await ask('a7@x.in');
    const res = await post('/api/auth/login', { phone: 'a7@x.in', password: 'x', device: 't' });
    expect(res.statusCode).toBe(401);
  });

  it('expires codes', () => {
    let t = 0;
    const store = new EmailCodeStore<string>(1000, () => t);
    const { requestId, code } = store.create('x');
    t = 999;
    expect(store.check(requestId, code)).toBe('x');
    t = 1000;
    expect(store.check(requestId, code)).toBeNull();
  });
});

describe('setting the email on My account', () => {
  it('saves the SSO owner email only after the code sent to it, and tells the old address', async () => {
    await setEmail(ssoId, 'old@x.in');
    const token = await tokenOf(ssoId);
    const { requestId } = (await post('/api/auth/email/change', { email: 'New@x.in' }, token)).json();
    const code = codeIn(mails[0]!);
    expect(mails[0]!.to).toBe('new@x.in');
    const bad = await post('/api/auth/email/confirm', { requestId, code: wrong(code) }, token);
    expect(bad.statusCode).toBe(400);
    // Another signed-in user cannot use it, and it is not a sign-in code.
    expect((await post('/api/auth/email/confirm', { requestId, code }, await tokenOf(staffId))).statusCode).toBe(400);
    expect((await verify({ requestId, code })).statusCode).toBe(401);
    const ok = await post('/api/auth/email/confirm', { requestId, code }, token);
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json().email).toBe('new@x.in');
    expect(mails.at(-1)!.to).toBe('old@x.in');
  });

  it('needs the password from a user who has one', async () => {
    const token = await tokenOf(staffId);
    for (const password of [undefined, 'nope']) {
      const res = await post('/api/auth/email/change', { email: 'b1@x.in', password }, token);
      expect(res.json()).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    }
    expect(mails).toEqual([]);
    expect((await post('/api/auth/email/change', { email: 'b1@x.in', password: PASSWORD }, token)).statusCode).toBe(200);
  });

  it('refuses an email another user has, whatever its case', async () => {
    await setEmail(staffId, 'Taken@x.in');
    const token = await tokenOf(ssoId);
    const { requestId } = (await post('/api/auth/email/change', { email: 'taken@x.in' }, token)).json();
    const res = await post('/api/auth/email/confirm', { requestId, code: codeIn(mails[0]!) }, token);
    expect(res.json()).toMatchObject({ code: 'EMAIL_TAKEN' });
  });

  it('says so when the code could not be sent', async () => {
    failSend = true;
    const res = await post('/api/auth/email/change', { email: 'b2@x.in' }, await tokenOf(ssoId));
    expect(res.json()).toMatchObject({ code: 'EMAIL_NOT_SENT' });
  });
});

it('is off without the SMTP settings', async () => {
  const off = await testApp();
  try {
    expect((await off.app.inject('/api/auth/email/enabled')).json()).toEqual({ enabled: false });
    const res = await off.app.inject({ method: 'POST', url: '/api/auth/email/code', payload: { email: 'a@x.in' } });
    expect(res.statusCode).toBe(404);
  } finally {
    await off.close();
  }
});
