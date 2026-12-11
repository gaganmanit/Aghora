import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq, isNull } from 'drizzle-orm';
import { verifyPassword } from '../auth/password.js';
import type { Db } from '../db/client.js';
import { auditLog } from '../db/schema/documents.js';
import { sessions, users } from '../db/schema/identity.js';
import { seed } from '../db/seed.js';
import { createTestDb } from '../test/helpers.js';
import { createOwner, linkSsoOwner, resetPassword, resetTotp, revokeAllSessions } from './commands.js';

let t: Awaited<ReturnType<typeof createTestDb>>;
let db: Db;

beforeAll(async () => {
  t = await createTestDb();
  db = t.db;
  await seed(db);
});

afterAll(async () => {
  await t.drop();
});

async function userByPhone(phone: string) {
  const [u] = await db.select().from(users).where(eq(users.phone, phone));
  return u!;
}

async function liveSession(userId: string, n: number) {
  await db.insert(sessions).values({
    userId,
    refreshHash: `hash-${userId}-${n}-${Math.random()}`,
    device: 'test',
    expiresAt: new Date(Date.now() + 86_400_000),
  });
}

async function auditFor(userId: string) {
  return db.select().from(auditLog).where(eq(auditLog.entityId, userId)).orderBy(auditLog.id);
}

describe('createOwner', () => {
  it('creates an active owner with a hashed password and a system audit row', async () => {
    const created = await createOwner(db, { phone: '9811111111', name: 'Gaggan Sharma', password: 'first-pass-1' });
    const u = await userByPhone('9811111111');
    expect(created.id).toBe(u.id);
    expect(u).toMatchObject({ name: 'Gaggan Sharma', role: 'owner', active: true, totpEnabled: false });
    expect(await verifyPassword(u.passwordHash, 'first-pass-1')).toBe(true);
    const audit = await auditFor(u.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: null, role: 'system', action: 'create', entity: 'users', device: 'cli' });
    expect(JSON.stringify(audit[0]!.after)).not.toContain('first-pass-1');
  });

  it('refuses a phone that is already taken', async () => {
    await expect(createOwner(db, { phone: '9811111111', name: 'Again', password: 'another-pass' })).rejects.toMatchObject({
      code: 'PHONE_TAKEN',
    });
  });

  it('validates phone, name and password', async () => {
    await expect(createOwner(db, { phone: '12', name: 'X', password: 'long-enough' })).rejects.toThrow(/Phone/);
    await expect(createOwner(db, { phone: '9822222222', name: ' ', password: 'long-enough' })).rejects.toThrow();
    await expect(createOwner(db, { phone: '9822222222', name: 'X', password: 'short' })).rejects.toThrow(/8 characters/);
    expect(await db.select().from(users).where(eq(users.phone, '9822222222'))).toEqual([]);
  });
});

describe('resetPassword and resetTotp', () => {
  let userId: string;

  beforeEach(async () => {
    const phone = `98${Math.floor(10_000_000 + Math.random() * 89_999_999)}`;
    userId = (await createOwner(db, { phone, name: 'Owner Two', password: 'old-password' })).id;
    await db.update(users).set({ totpSecret: 'JBSWY3DPEHPK3PXP', totpEnabled: true }).where(eq(users.id, userId));
    await liveSession(userId, 1);
    await liveSession(userId, 2);
  });

  async function phoneOf(id: string) {
    const [u] = await db.select().from(users).where(eq(users.id, id));
    return u!.phone!;
  }

  it('resetPassword sets the new password, revokes every session and audits as system', async () => {
    const result = await resetPassword(db, { phone: await phoneOf(userId), password: 'new-password-1' });
    expect(result).toEqual({ revoked: 2 });
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    expect(await verifyPassword(u!.passwordHash, 'new-password-1')).toBe(true);
    expect(await verifyPassword(u!.passwordHash, 'old-password')).toBe(false);
    expect(u!.totpEnabled).toBe(true);
    const live = (await db.select().from(sessions).where(eq(sessions.userId, userId))).filter((s) => !s.revokedAt);
    expect(live).toEqual([]);
    const audit = await auditFor(userId);
    expect(audit.at(-1)).toMatchObject({ actorId: null, role: 'system', action: 'password.reset', device: 'cli', after: { revoked: 2 } });
  });

  it('resetPassword rejects a short password', async () => {
    await expect(resetPassword(db, { phone: await phoneOf(userId), password: 'short' })).rejects.toThrow(/8 characters/);
  });

  it('resetTotp clears the secret, revokes every session and audits as system', async () => {
    const result = await resetTotp(db, { phone: await phoneOf(userId) });
    expect(result).toEqual({ revoked: 2 });
    const [u] = await db.select().from(users).where(eq(users.id, userId));
    expect(u).toMatchObject({ totpSecret: null, totpEnabled: false });
    expect(await verifyPassword(u!.passwordHash, 'old-password')).toBe(true);
    const live = (await db.select().from(sessions).where(eq(sessions.userId, userId))).filter((s) => !s.revokedAt);
    expect(live).toEqual([]);
    const audit = await auditFor(userId);
    expect(audit.at(-1)).toMatchObject({ actorId: null, role: 'system', action: 'totp.reset', device: 'cli', after: { revoked: 2 } });
  });

  it('both report an unknown phone', async () => {
    await expect(resetTotp(db, { phone: '9899999999' })).rejects.toMatchObject({ code: 'USER_NOT_FOUND' });
    await expect(resetPassword(db, { phone: '9899999999', password: 'long-enough' })).rejects.toMatchObject({
      code: 'USER_NOT_FOUND',
    });
  });
});

describe('revokeAllSessions', () => {
  it('revokes every open session of every user, keeps old revocations, and audits once as system', async () => {
    const a = (await createOwner(db, { phone: '9833333331', name: 'Owner A', password: 'pass-word-a' })).id;
    const b = (await createOwner(db, { phone: '9833333332', name: 'Owner B', password: 'pass-word-b' })).id;
    await liveSession(a, 1);
    await liveSession(a, 2);
    await liveSession(b, 1);
    const earlier = new Date('2026-01-01T00:00:00Z');
    await db.insert(sessions).values({
      userId: b,
      refreshHash: `hash-old-${Math.random()}`,
      device: 'test',
      expiresAt: new Date(Date.now() + 86_400_000),
      revokedAt: earlier,
    });
    const open = (await db.select().from(sessions).where(isNull(sessions.revokedAt))).length;
    expect(open).toBeGreaterThanOrEqual(3);

    const result = await revokeAllSessions(db);

    expect(result).toEqual({ revoked: open });
    expect(await db.select().from(sessions).where(isNull(sessions.revokedAt))).toEqual([]);
    const [old] = await db.select().from(sessions).where(eq(sessions.revokedAt, earlier));
    expect(old!.userId).toBe(b);
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'sessions.revoke_all'));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorId: null,
      role: 'system',
      device: 'cli',
      entity: 'sessions',
      entityId: null,
      after: { revoked: open },
    });
  });

  it('reports zero when nobody is signed in', async () => {
    expect(await revokeAllSessions(db)).toEqual({ revoked: 0 });
  });
});

describe('linkSsoOwner', () => {
  it('creates an active owner with no phone and an unusable password, audited as system', async () => {
    const out = await linkSsoOwner(db, { ssoUsername: 'gagan', name: 'Gaggan Sharma' });
    expect(out).toMatchObject({ name: 'Gaggan Sharma', active: true, created: true });
    const [u] = await db.select().from(users).where(eq(users.ssoUsername, 'gagan'));
    expect(u).toMatchObject({ id: out.id, role: 'owner', phone: null, active: true, totpEnabled: false });
    expect(u!.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await verifyPassword(u!.passwordHash, '')).toBe(false);
    const audit = await auditFor(out.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: null, role: 'system', action: 'create', entity: 'users', device: 'cli' });
    expect(audit[0]!.after).toMatchObject({ ssoUsername: 'gagan', phone: null, role: 'owner' });
  });

  it('is idempotent: a second run reports the existing owner and changes nothing', async () => {
    const before = await db.select().from(users);
    const out = await linkSsoOwner(db, { ssoUsername: 'gagan', name: 'Someone Else' });
    expect(out).toMatchObject({ name: 'Gaggan Sharma', created: false });
    expect(await db.select().from(users)).toEqual(before);
    expect(await auditFor(out.id)).toHaveLength(1);
  });

  it('two runs at once still create one owner', async () => {
    const [a, b] = await Promise.all([
      linkSsoOwner(db, { ssoUsername: 'twice', name: 'Twice' }),
      linkSsoOwner(db, { ssoUsername: 'twice', name: 'Twice' }),
    ]);
    expect(a.id).toBe(b.id);
    expect([a.created, b.created].sort()).toEqual([false, true]);
  });

  it('refuses an SSO username linked to a non-owner and validates input', async () => {
    const id = (await linkSsoOwner(db, { ssoUsername: 'demoted', name: 'Demoted' })).id;
    await db.update(users).set({ role: 'manager' }).where(eq(users.id, id));
    await expect(linkSsoOwner(db, { ssoUsername: 'demoted', name: 'X' })).rejects.toMatchObject({ code: 'SSO_TAKEN' });
    await expect(linkSsoOwner(db, { ssoUsername: 'bad name', name: 'X' })).rejects.toThrow(/SSO username/);
    await expect(linkSsoOwner(db, { ssoUsername: 'ok', name: ' ' })).rejects.toThrow(/Name/);
  });

  it('the database refuses a user with neither a phone nor an SSO username', async () => {
    await expect(
      db.insert(users).values({ name: 'Nobody', passwordHash: 'x', role: 'manager' }),
    ).rejects.toMatchObject({ cause: { constraint: 'users_sign_in_check' } });
  });
});
