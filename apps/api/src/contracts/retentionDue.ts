import type { FastifyInstance } from 'fastify';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  ERROR_MESSAGES,
  RELEASE_REASON_MIN,
  RETENTION_PAYABLE_ACCOUNT,
  retentionReleaseSchema,
  voucherCreateSchema,
  type RetentionHeldRow,
  type RetentionRelease,
} from '@aghora/shared';
import type { Actor } from '../accounting/posting.js';
import { systemAccount } from '../accounting/accounts.js';
import { retentionBalance } from '../accounting/retention.js';
import { rupeesText } from '../alerts/text.js';
import { todayIst, withPeople } from '../approvals/workflow.js';
import { requirePermission, requireRole } from '../auth/guard.js';
import type { DbOrTx, Tx } from '../db/client.js';
import { accounts } from '../db/schema/accounting.js';
import { parties, projects } from '../db/schema/masters.js';
import { voucherLines, vouchers } from '../db/schema/vouchers.js';
import { DomainError } from '../errors.js';
import { createVoucher, type VoucherDetail } from '../vouchers/service.js';
import { actorAndAudit, type AuditInfo } from './common.js';

/**
 * Pass 8, 3.6: retention held from contractors, per contractor and site, with when it falls due.
 * Due means every one of the contractor's issued orders on the site is closed; the due date is
 * then the later of the last closing and the latest DLP end of the site's issued handovers.
 * Release is still guarded at submit and approval by the handover and defects gate
 * (`quality/handovers.ts`) and the balance check in the posting engine.
 */
export async function retentionHeld(db: DbOrTx, today = todayIst()): Promise<RetentionHeldRow[]> {
  const retention = await systemAccount(db, RETENTION_PAYABLE_ACCOUNT);
  const pairs = await db.execute<{
    party_id: string; party_name: string; project_id: string; project_code: string;
    orders: number; open_orders: number; last_closed_on: string | null; dlp_ends_on: string | null; open_snags: number; open_dlp: number;
  }>(sql`
    with pairs as (
      select distinct jl.party_id, jl.project_id from journal_lines jl
      where jl.account_id = ${retention.id} and jl.party_id is not null and jl.project_id is not null
    )
    select p.party_id, pa.name as party_name, p.project_id, pr.code as project_code,
      (select count(*)::int from work_orders wo where wo.contractor_id = p.party_id and wo.project_id = p.project_id and wo.status = 'posted') as orders,
      (select count(*)::int from work_orders wo where wo.contractor_id = p.party_id and wo.project_id = p.project_id and wo.status = 'posted' and wo.work_status = 'open') as open_orders,
      (select max((wo.closed_at at time zone 'Asia/Kolkata')::date)::text from work_orders wo
        where wo.contractor_id = p.party_id and wo.project_id = p.project_id and wo.status = 'posted' and wo.work_status = 'closed') as last_closed_on,
      (select max(h.dlp_ends_on)::text from handovers h where h.project_id = p.project_id and h.status = 'posted') as dlp_ends_on,
      (select count(*)::int from snags s where s.project_id = p.project_id and s.assignee_contractor_id = p.party_id and s.status in ('open', 'fixed')) as open_snags,
      (select count(*)::int from dlp_tickets t where t.project_id = p.project_id and t.contractor_id = p.party_id and t.status in ('open', 'fixed')) as open_dlp
    from pairs p
    join parties pa on pa.id = p.party_id
    join projects pr on pr.id = p.project_id
    order by pa.name, pr.code
  `);
  const rows: RetentionHeldRow[] = [];
  for (const r of pairs.rows) {
    const { available } = await retentionBalance(db, retention.id, { projectId: r.project_id, partyId: r.party_id }, today);
    if (available <= 0n) continue;
    const allOrdersClosed = Number(r.open_orders) === 0;
    const dates = [r.last_closed_on, r.dlp_ends_on].filter((d): d is string => !!d).sort();
    rows.push({
      partyId: r.party_id,
      partyName: r.party_name,
      projectId: r.project_id,
      projectCode: r.project_code,
      heldPaise: Number(available),
      waitingPaise: await waitingReleases(db, retention.id, r.party_id, r.project_id),
      allOrdersClosed,
      lastClosedOn: allOrdersClosed ? r.last_closed_on : null,
      dlpEndsOn: r.dlp_ends_on,
      dueOn: allOrdersClosed ? (dates.at(-1) ?? null) : null,
      openSnags: Number(r.open_snags),
      openDlpTickets: Number(r.open_dlp),
    });
  }
  // Due first (earliest first), then those not yet due.
  return rows.sort((a, b) => (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999') || a.partyName.localeCompare(b.partyName));
}

/**
 * Review M-6: Dr 2150 for the contractor and site on payment vouchers not yet approved (draft,
 * submitted or verified), so a second release is refused when drafted, not only at approval.
 */
async function waitingReleases(db: DbOrTx, retentionId: string, partyId: string, projectId: string): Promise<number> {
  const [row] = await db
    .select({ paise: sql<number>`coalesce(sum(${voucherLines.debitPaise} - ${voucherLines.creditPaise}), 0)::bigint`.mapWith(Number) })
    .from(voucherLines)
    .innerJoin(vouchers, eq(vouchers.id, voucherLines.voucherId))
    .where(
      and(
        eq(vouchers.type, 'payment'),
        inArray(vouchers.status, ['draft', 'submitted', 'verified']),
        eq(voucherLines.accountId, retentionId),
        eq(voucherLines.partyId, partyId),
        sql`coalesce(${voucherLines.projectId}, ${vouchers.projectId}) = ${projectId}`,
      ),
    );
  return Math.max(0, row?.paise ?? 0);
}

/**
 * Drafts the release: a payment voucher, Dr 2150 for the contractor and site, Cr the cash or bank
 * account. With open snags or defect tickets of the contractor on the site, a reason of at least
 * five characters is needed; it goes into the narration.
 */
export async function draftRetentionRelease(tx: Tx, input: RetentionRelease, actor: Actor, audit: AuditInfo = {}): Promise<VoucherDetail> {
  const [party] = await tx.select({ id: parties.id, name: parties.name }).from(parties).where(eq(parties.id, input.partyId)).for('update');
  const [project] = await tx.select({ code: projects.code }).from(projects).where(eq(projects.id, input.projectId));
  if (!party || !project) throw new DomainError('NOT_FOUND', 404, 'Contractor or site not found');
  const [cash] = await tx.select({ isCashBank: accounts.isCashBank }).from(accounts).where(eq(accounts.id, input.cashBankAccountId));
  if (!cash?.isCashBank) throw new DomainError('PAYMENT_ACCOUNT', 422, ERROR_MESSAGES.WAGE_PAYMENT_ACCOUNT);
  const retention = await systemAccount(tx, RETENTION_PAYABLE_ACCOUNT);
  const { available } = await retentionBalance(tx, retention.id, { projectId: input.projectId, partyId: input.partyId }, input.date);
  if (BigInt(input.amountPaise) > available) throw new DomainError('RETENTION_RELEASE_MORE', 422, ERROR_MESSAGES.RETENTION_RELEASE_MORE(rupeesText(Number(available))));
  // The contractor row is locked above, so two releases drafted at once queue here.
  const waiting = await waitingReleases(tx, retention.id, input.partyId, input.projectId);
  if (input.amountPaise > Number(available) - waiting) {
    throw new DomainError('RETENTION_RELEASE_WAITING', 422, ERROR_MESSAGES.RETENTION_RELEASE_WAITING(rupeesText(Math.max(0, Number(available) - waiting)), rupeesText(waiting)));
  }
  const open = await tx.execute<{ n: number }>(sql`
    select (select count(*) from snags where project_id = ${input.projectId} and assignee_contractor_id = ${input.partyId} and status in ('open', 'fixed'))
         + (select count(*) from dlp_tickets where project_id = ${input.projectId} and contractor_id = ${input.partyId} and status in ('open', 'fixed')) as n
  `);
  const reason = input.reason?.trim() ?? '';
  if (Number(open.rows[0]!.n) > 0 && reason.length < RELEASE_REASON_MIN) throw new DomainError('OPEN_SNAGS_REASON', 422, ERROR_MESSAGES.OPEN_SNAGS_REASON);
  return createVoucher(
    tx,
    voucherCreateSchema.parse({
      type: 'payment',
      date: input.date,
      narration: `Retention released to ${party.name} on ${project.code}${reason ? `. ${reason}` : ''}`.slice(0, 500),
      projectId: input.projectId,
      instrumentRef: input.instrumentRef ?? null,
      lines: [
        { accountId: retention.id, partyId: input.partyId, projectId: input.projectId, debitPaise: input.amountPaise },
        { accountId: input.cashBankAccountId, creditPaise: input.amountPaise },
      ],
    }),
    actor,
    audit,
  );
}

export async function retentionDueRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/contracts/retention-held', { preHandler: [app.authenticate, requireRole('owner', 'manager', 'accountant')] }, async () => ({
    rows: await retentionHeld(app.db),
  }));

  app.post('/api/contracts/retention-held/release', { preHandler: [app.authenticate, requirePermission('vouchers.create')] }, async (req, reply) => {
    const body = retentionReleaseSchema.parse(req.body);
    const { actor, audit } = actorAndAudit(req);
    const voucher = await app.db.transaction((tx) => draftRetentionRelease(tx, body, actor, audit));
    return reply.status(201).send(await withPeople(app.db, voucher));
  });
}
