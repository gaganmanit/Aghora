import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { and, eq, sql } from 'drizzle-orm';
import { ERROR_MESSAGES, siteFloatSchema, SITE_IMPREST_ACCOUNT } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import { requirePermission } from '../auth/guard.js';
import { accounts } from '../db/schema/accounting.js';
import { projects } from '../db/schema/masters.js';
import { siteFloatRequests } from '../db/schema/site.js';
import { conflict, DomainError } from '../errors.js';
import { actorAndAudit } from '../procurement/common.js';
import { createVoucher, getVoucher } from '../vouchers/service.js';

/**
 * Pass 11, 3.7 (research R4, U11): a new site has no cash until the office gives it some, and
 * nothing said so. **Give site float** drafts a contra voucher, Dr Site Imprest (1160) for the site
 * and Cr the chosen cash or bank ledger, narrated "Site float for {code}". It goes through the voucher
 * workflow like any voucher (maker-checker, period lock, gapless number on approval) and posts only
 * through posting.ts. A retry with the same request id returns the first voucher; the same id with
 * other details is refused (SITE_FLOAT_REQUEST_CHANGED).
 */
export async function siteFloatRoutes(app: FastifyInstance): Promise<void> {
  // vouchers.create: the owner and the accountant (a supervisor or a manager gets 403).
  app.post('/api/site-cash/float', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const body = siteFloatSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ actorId: req.user.id.toLowerCase(), projectId: body.projectId, fromAccountId: body.fromAccountId, amountPaise: body.amountPaise, date: body.date }))
      .digest('hex');
    const out = await app.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('site_float_request'), hashtext(${`${req.user.id.toLowerCase()}:${body.requestId}`}))`);
      const [first] = await tx.select().from(siteFloatRequests).where(and(eq(siteFloatRequests.createdBy, req.user.id), eq(siteFloatRequests.requestId, body.requestId)));
      if (first) {
        if (first.requestFingerprint !== fingerprint) throw conflict('SITE_FLOAT_REQUEST_CHANGED');
        return { voucher: await getVoucher(tx, first.voucherId), replayed: true };
      }
      const [project] = await tx.select({ id: projects.id, code: projects.code, status: projects.status }).from(projects).where(eq(projects.id, body.projectId));
      if (!project) throw new DomainError('UNKNOWN_REFERENCE', 422, 'Unknown project');
      if (project.status !== 'active') throw new DomainError('PROJECT_CLOSED', 422, `${project.code} is closed`);
      const imprest = await systemAccount(tx, SITE_IMPREST_ACCOUNT);
      const [from] = await tx.select({ id: accounts.id, cashBank: accounts.isCashBank }).from(accounts).where(eq(accounts.id, body.fromAccountId));
      if (!from || !from.cashBank || from.id === imprest.id) throw new DomainError('SITE_FLOAT_FROM', 422, ERROR_MESSAGES.SITE_FLOAT_FROM);
      const voucher = await createVoucher(
        tx,
        {
          type: 'contra',
          date: body.date,
          narration: `Site float for ${project.code}`,
          projectId: project.id,
          lines: [
            { accountId: imprest.id, projectId: project.id, debitPaise: body.amountPaise },
            { accountId: from.id, creditPaise: body.amountPaise },
          ],
        },
        actor,
        audit,
      );
      await tx.insert(siteFloatRequests).values({ createdBy: req.user.id, requestId: body.requestId, requestFingerprint: fingerprint, voucherId: voucher.id });
      return { voucher, replayed: false };
    });
    return reply.status(out.replayed ? 200 : 201).send(out.voucher);
  });
}
