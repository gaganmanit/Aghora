import { PERMISSIONS } from '@aghora/shared';
import { and, inArray, sql, type SQL } from 'drizzle-orm';
import { escalationTickets as tickets, notifications as notes } from '../db/schema/alerts.js';
import { measurementBooks } from '../db/schema/contracts.js';
import { users, userProjects } from '../db/schema/identity.js';
import { assetVerifications, assetWriteoffs, stockAudits, stockTransfers, wastageLogs } from '../db/schema/inventory.js';
import { grns, indents } from '../db/schema/procurement.js';
import { dlpTickets, handovers, qaInspections, rectifications, snags, warranties } from '../db/schema/quality.js';
import { attendanceDays, dailyReports } from '../db/schema/site.js';
import { notificationScope as documentScope, ticketScope } from '../dms/visibility.js';

/**
 * Sources that name money. They carry no project, so supervisors never see them; they are also
 * left out by name, in case one is ever tagged with a site (Pass 8, 4.9).
 */
// Pass 9, 4.7: stages ready to demand are client money too.
// Pass 10, 4.10: MSME bills before 31 March and retention falling due are money too.
// Pass 12, 4.10: the two works reminders (2.5) are the office's billing work, never a supervisor's.
// Pass 13, 2.4 and 2.5: a client's broken promise to pay, and cheques to deposit, are money too;
// 2.6: an ask for a referral names a client, so it is the office's sales work.
const MONEY_SOURCES = ['demand_overdue', 'itc_180_days', 'jv_tranche_due', 'statutory_due', 'demand_not_raised', 'msme_year_end', 'retention_due', 'works_measured_not_billed', 'works_final_account_due', 'promise_to_pay_due', 'cheque_to_deposit', 'after_job_follow_up'];

/** A ticket a supervisor may see: a document they can open, or one of their sites, never money. */
function supervisorTicket(assigned: SQL) {
  return sql`(${tickets.entityType} = 'dms_document' or
    (${tickets.entityType} not in ('gst_recon_item', 'bank_statement_line') and ${tickets.source} not in (${sql.join(MONEY_SOURCES.map((s) => sql`${s}`), sql`, `)})
      and ${tickets.projectId} in (${assigned})))`;
}

/**
 * Escalation tickets a user may see in a summary: office roles see every ticket, supervisors
 * those of `supervisorTicket`. Document tickets also follow the document's own access.
 */
export function ticketVisibility(userId: string) {
  const assigned = sql`select ${userProjects.projectId} from ${userProjects} where ${userProjects.userId} = ${userId}`;
  return and(ticketScope(userId), sql`exists (select 1 from ${users} where ${users.id} = ${userId} and ${users.active}
    and (${users.role} <> 'supervisor' or ${supervisorTicket(assigned)}))`);
}

/**
 * Delivery is historical. A supervisor's site access is checked again on every
 * inbox operation, including counts and bulk updates. Keep the original row
 * untouched if it is hidden. Office-only approvals cannot follow a role change.
 */
export function notificationScope(userId: string) {
  const entity = sql`case when ${notes.entityId} ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    then ${notes.entityId}::uuid end`;
  const currentSite = sql`case ${notes.entityType}
    when 'indent' then (select ${indents.projectId} from ${indents} where ${indents.id} = ${entity})
    when 'grn' then (select ${grns.projectId} from ${grns} where ${grns.id} = ${entity})
    when 'measurement' then (select ${measurementBooks.projectId} from ${measurementBooks} where ${measurementBooks.id} = ${entity})
    when 'dpr' then (select ${dailyReports.projectId} from ${dailyReports} where ${dailyReports.id} = ${entity})
    when 'attendance_day' then (select ${attendanceDays.projectId} from ${attendanceDays} where ${attendanceDays.id} = ${entity})
    when 'stock_audit' then (select ${stockAudits.projectId} from ${stockAudits} where ${stockAudits.id} = ${entity})
    when 'stock_transfer' then (select ${stockTransfers.fromProjectId} from ${stockTransfers} where ${stockTransfers.id} = ${entity})
    when 'wastage' then (select ${wastageLogs.projectId} from ${wastageLogs} where ${wastageLogs.id} = ${entity})
    when 'asset_verification' then (select ${assetVerifications.projectId} from ${assetVerifications} where ${assetVerifications.id} = ${entity})
    when 'asset_writeoff' then (select ${assetWriteoffs.projectId} from ${assetWriteoffs} where ${assetWriteoffs.id} = ${entity})
    when 'qa_inspection' then (select ${qaInspections.projectId} from ${qaInspections} where ${qaInspections.id} = ${entity})
    when 'snag' then (select ${snags.projectId} from ${snags} where ${snags.id} = ${entity})
    when 'rectification' then (select ${rectifications.projectId} from ${rectifications} where ${rectifications.id} = ${entity})
    when 'handover' then (select ${handovers.projectId} from ${handovers} where ${handovers.id} = ${entity})
    when 'dlp_ticket' then (select ${dlpTickets.projectId} from ${dlpTickets} where ${dlpTickets.id} = ${entity})
    when 'warranty' then (select ${warranties.projectId} from ${warranties} where ${warranties.id} = ${entity})
  end`;
  const assigned = sql`select ${userProjects.projectId} from ${userProjects} where ${userProjects.userId} = ${userId}`;
  return and(documentScope(userId), sql`exists (select 1 from ${users} where ${users.id} = ${userId} and ${users.active} and
    (case when ${notes.kind} in ('gst', 'bank') or ${notes.entityType} in ('gst_recon_item', 'bank_statement_line')
      then ${inArray(users.role, [...PERMISSIONS['reports.view']])} else true end) and
    (${users.role} <> 'supervisor' or case
      when ${notes.entityType} = 'escalation_ticket' then exists (select 1 from ${tickets} where ${tickets.id} = ${entity}
        and ${supervisorTicket(assigned)})
      when ${notes.kind} = 'approval_request' then false
      when ${notes.kind} = 'approval_decision' then (${currentSite}) in (${assigned})
      else true end))`);
}
