import { randomBytes } from 'node:crypto';
import { eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { normaliseIndianMobile } from '@aghora/shared';
import { writeAudit, type AuditEvent } from '../audit/audit.js';
import { hashPassword } from '../auth/password.js';
import type { Db } from '../db/client.js';
import { sessions, users } from '../db/schema/identity.js';
import { DomainError, isUniqueViolation } from '../errors.js';
import { passwordSchema, phoneSchema, publicUser, revokeUserSessions } from '../masters/users.js';

/**
 * Server-side admin commands, run from a shell on the server (see src/cli.ts), never over
 * HTTP. Each change is audited with the actor role "system" and device "cli".
 */
const SYSTEM: Pick<AuditEvent, 'actor' | 'device'> = { actor: { id: null, role: 'system' }, device: 'cli' };

const createOwnerInput = z.object({
  phone: phoneSchema,
  name: z.string().trim().min(1, 'Name is required').max(100),
  password: passwordSchema,
});

const userNotFound = (phone: string) => new DomainError('USER_NOT_FOUND', 404, `No user has the phone ${phone}`);

async function userIdByPhone(db: Db, phone: string): Promise<string> {
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.phone, normaliseIndianMobile(phone)));
  if (u) return u.id;
  const [asTyped] = await db.select({ id: users.id }).from(users).where(eq(users.phone, phone.trim()));
  if (!asTyped) throw userNotFound(phone);
  return asTyped.id;
}

/** Adds an owner (the first one on a fresh server, or another one later). */
export async function createOwner(
  db: Db,
  input: { phone: string; name: string; password: string },
): Promise<{ id: string }> {
  const { phone, name, password } = createOwnerInput.parse(input);
  const passwordHash = await hashPassword(password);
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx.insert(users).values({ name, phone, passwordHash, role: 'owner' }).returning();
      const user = publicUser(row!);
      await writeAudit(tx, { ...SYSTEM, action: 'create', entity: 'users', entityId: user.id, after: user });
      return { id: user.id };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'users_phone_unique')) {
      throw new DomainError('PHONE_TAKEN', 409, `A user with the phone ${phone} already exists`);
    }
    throw err;
  }
}

const linkSsoOwnerInput = z.object({
  ssoUsername: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._@-]{1,100}$/, 'SSO username: 1 to 100 letters, digits or . _ @ -'),
  name: z.string().trim().min(1, 'Name is required').max(100),
});

/**
 * Links an owner to the urjaai SSO, idempotently: if a user with that sso_username exists it is
 * reported, otherwise an active owner is created with no phone and an unusable password (the
 * argon2 hash of 32 random bytes nobody knows), who can sign in only through GET /api/auth/sso.
 */
export async function linkSsoOwner(
  db: Db,
  input: { ssoUsername: string; name: string },
): Promise<{ id: string; name: string; active: boolean; created: boolean }> {
  const { ssoUsername, name } = linkSsoOwnerInput.parse(input);
  const existing = async () => {
    const [u] = await db.select().from(users).where(eq(users.ssoUsername, ssoUsername));
    if (u && u.role !== 'owner') {
      throw new DomainError('SSO_TAKEN', 409, `SSO user ${ssoUsername} is linked to a ${u.role}, not an owner`);
    }
    return u && { id: u.id, name: u.name, active: u.active, created: false };
  };
  const found = await existing();
  if (found) return found;

  const passwordHash = await hashPassword(randomBytes(32).toString('base64url'));
  try {
    return await db.transaction(async (tx) => {
      const [row] = await tx
        .insert(users)
        .values({ name, phone: null, ssoUsername, passwordHash, role: 'owner' })
        .returning();
      const user = publicUser(row!);
      await writeAudit(tx, { ...SYSTEM, action: 'create', entity: 'users', entityId: user.id, after: user });
      return { id: user.id, name: user.name, active: user.active, created: true };
    });
  } catch (err) {
    // Run twice at once: the other run created it.
    if (isUniqueViolation(err, 'users_sso_username_unique')) {
      const raced = await existing();
      if (raced) return raced;
    }
    throw err;
  }
}

/** Sets a new password and signs the user out everywhere. */
export async function resetPassword(db: Db, input: { phone: string; password: string }): Promise<{ revoked: number }> {
  const password = passwordSchema.parse(input.password);
  const id = await userIdByPhone(db, input.phone);
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, id));
    const revoked = await revokeUserSessions(tx, id);
    await writeAudit(tx, { ...SYSTEM, action: 'password.reset', entity: 'users', entityId: id, after: { revoked } });
    return { revoked };
  });
}

/** Turns off two-step sign-in (lost phone) and signs the user out everywhere. */
export async function resetTotp(db: Db, input: { phone: string }): Promise<{ revoked: number }> {
  const id = await userIdByPhone(db, input.phone);
  return db.transaction(async (tx) => {
    await tx.update(users).set({ totpSecret: null, totpEnabled: false }).where(eq(users.id, id));
    const revoked = await revokeUserSessions(tx, id);
    await writeAudit(tx, { ...SYSTEM, action: 'totp.reset', entity: 'users', entityId: id, after: { revoked } });
    return { revoked };
  });
}

/**
 * Signs everyone out: revokes every open session (refresh token) of every user. Access tokens
 * already handed out stay valid until they expire (15 minutes) unless JWT_SECRET is changed too.
 */
export async function revokeAllSessions(db: Db): Promise<{ revoked: number }> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(isNull(sessions.revokedAt))
      .returning({ id: sessions.id });
    const revoked = rows.length;
    await writeAudit(tx, { ...SYSTEM, action: 'sessions.revoke_all', entity: 'sessions', after: { revoked } });
    return { revoked };
  });
}
