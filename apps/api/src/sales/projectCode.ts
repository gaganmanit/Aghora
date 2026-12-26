import type { FastifyInstance } from 'fastify';
import { and, desc, eq, like, or } from 'drizzle-orm';
import { z } from 'zod';
import { requirePermission } from '../auth/guard.js';
import type { DbOrTx } from '../db/client.js';
import { users, userProjects } from '../db/schema/identity.js';
import { projects } from '../db/schema/masters.js';
import { bookings, quotations } from '../db/schema/sales.js';

/** Project codes are up to 30 characters (leadConvertSchema). */
const CODE_MAX = 30;

/**
 * Pass 12, 2.6 (U2): the first free project code from `base`: `base` itself when free, else
 * `{base}-2`, `{base}-3` and so on. It is proposed, never applied silently: the convert route still
 * refuses a taken code, naming this one.
 */
export async function nextFreeProjectCode(db: DbOrTx, base: string): Promise<string> {
  const root = base.trim().toUpperCase().slice(0, CODE_MAX);
  const taken = new Set(
    (await db.select({ code: projects.code }).from(projects).where(or(eq(projects.code, root), like(projects.code, `${root.replace(/[\\%_]/g, (c) => `\\${c}`)}-%`)))).map((r) => r.code.toUpperCase()),
  );
  if (!taken.has(root)) return root;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const code = `${root.slice(0, CODE_MAX - suffix.length)}${suffix}`;
    // A code cut short to fit 30 characters is not among those read above, so it is looked up.
    if (code.startsWith(`${root}-`) ? !taken.has(code) : !(await codeTaken(db, code))) return code;
  }
}

async function codeTaken(db: DbOrTx, code: string): Promise<boolean> {
  const [r] = await db.select({ id: projects.id }).from(projects).where(eq(projects.code, code));
  return !!r;
}

/**
 * Pass 12, 2.6 (U5): the active supervisor on the most recently converted works project, or null.
 * The drawer offers this one to the owner.
 */
export async function usualWorksSupervisor(db: DbOrTx): Promise<string | null> {
  const [last] = await db
    .select({ projectId: bookings.projectId })
    .from(bookings)
    .innerJoin(quotations, eq(quotations.id, bookings.quotationId))
    .where(eq(quotations.kind, 'works'))
    .orderBy(desc(bookings.createdAt))
    .limit(1);
  if (!last) return null;
  const [sup] = await db
    .select({ id: users.id })
    .from(userProjects)
    .innerJoin(users, eq(users.id, userProjects.userId))
    .where(and(eq(userProjects.projectId, last.projectId), eq(users.role, 'supervisor'), eq(users.active, true)))
    .orderBy(users.name)
    .limit(1);
  return sup?.id ?? null;
}

/** An active supervisor, for assignment at conversion. */
export async function activeSupervisor(db: DbOrTx, userId: string): Promise<boolean> {
  const [u] = await db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), eq(users.role, 'supervisor'), eq(users.active, true)));
  return !!u;
}

const nextQuery = z.object({ base: z.string().trim().min(1).max(CODE_MAX) });

export async function projectCodeRoutes(app: FastifyInstance): Promise<void> {
  /** The code the convert drawer fills in, and the supervisor it offers the owner. */
  app.get('/api/project-codes/next', { preHandler: [app.authenticate, requirePermission('bookings.manage')] }, async (req) => {
    const { base } = nextQuery.parse(req.query);
    return { code: await nextFreeProjectCode(app.db, base), usualSupervisorId: await usualWorksSupervisor(app.db) };
  });
}
