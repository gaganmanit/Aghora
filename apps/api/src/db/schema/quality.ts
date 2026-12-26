import { sql } from 'drizzle-orm';
import { TRADES } from '@aghora/shared';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users } from './identity.js';
import { dmsDocuments } from './dms.js';
import { bookings } from './sales.js';
import { workOrders } from './contracts.js';
import { parties, projects } from './masters.js';
import { grnLines } from './procurement.js';
import { DOC_STATUSES } from './vouchers.js';

const at = (name: string) => timestamp(name, { withTimezone: true });
const siteStatusCheck = (name: string, col: unknown) => check(name, sql`${col} in ('draft', 'submitted', 'posted', 'cancelled')`);

export const QA_STAGES = [
  'excavation',
  'pcc',
  'rcc_footing',
  'rcc_column',
  'rcc_slab',
  'brickwork',
  'plaster',
  'plumbing',
  'electrical',
  'waterproofing',
  'flooring',
  'finishing',
  'other',
] as const;
export const QA_ITEM_RESULTS = ['pass', 'fail', 'na'] as const;
export const QA_RESULTS = ['pass', 'fail'] as const;
export const SNAG_CATEGORIES = ['civil', 'plaster', 'plumbing', 'electrical', 'carpentry', 'painting', 'tiling', 'waterproofing', 'fixtures', 'other'] as const;
export const SEVERITIES = ['minor', 'major', 'critical'] as const;
export const DEFECT_STATUSES = ['open', 'fixed', 'closed'] as const;
export const ASSIGNEE_TYPES = ['user', 'contractor'] as const;
export const RECTIFICATION_SUBJECTS = ['snag', 'dlp_ticket'] as const;
export const WARRANTY_CATEGORIES = ['lift', 'pump', 'waterproofing', 'solar', 'electrical_panel', 'dg_set', 'fittings', 'appliances', 'structure', 'other'] as const;

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/** A stage checklist (template); inspections copy its checks when they start. */
export const qaTemplates = pgTable(
  'qa_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull().unique(),
    name: text('name').notNull(),
    stage: text('stage', { enum: QA_STAGES }).notNull(),
    description: text('description'),
    active: boolean('active').notNull().default(true),
    /** Pass 12, 3.10 (0150): the trade it checks; null for a whole-house check. */
    trade: text('trade', { enum: TRADES }),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('qa_templates_stage_check', sql`${t.stage} in (${inList(QA_STAGES)})`),
    check('qa_templates_trade_check', sql`${t.trade} is null or ${t.trade} in (${inList(TRADES)})`),
  ],
);

export const qaTemplateItems = pgTable(
  'qa_template_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    templateId: uuid('template_id')
      .notNull()
      .references(() => qaTemplates.id),
    lineNo: integer('line_no').notNull(),
    text: text('text').notNull(),
    critical: boolean('critical').notNull().default(false),
    hint: text('hint'),
  },
  (t) => [unique('qa_template_items_line_unique').on(t.templateId, t.lineNo)],
);


/**
 * Pass 11, 4.4 (0129): one name for each place on a site ("Ground floor, Kitchen"), picked on
 * snags and inspections. A picked place also fills the typed location with its name.
 */
export const projectPlaces = pgTable(
  'project_places',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    name: text('name').notNull(),
    floor: text('floor'),
    sort: integer('sort').notNull().default(0),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [
    check('project_places_name_check', sql`length(btrim(${t.name})) between 2 and 80`),
    uniqueIndex('project_places_name_unique').on(t.projectId, sql`lower(btrim(${t.name}))`),
  ],
);
/**
 * A QA/QC inspection of a stage at a place on site, from a checklist. Filled at site (draft,
 * photos), submitted (QI number, outcome), signed off by an owner or manager (posted). A
 * signed-off fail holds billing of its milestone until a re-inspection passes (resolved_by).
 */
export const qaInspections = pgTable(
  'qa_inspections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    templateId: uuid('template_id')
      .notNull()
      .references(() => qaTemplates.id),
    templateName: text('template_name').notNull(),
    stage: text('stage', { enum: QA_STAGES }).notNull(),
    inspectionDate: date('inspection_date').notNull(),
    location: text('location').notNull(),
    /** Pass 11, 4.4 (0129): the place picked from the site's list; null for typed text (Other). */
    placeId: uuid('place_id').references(() => projectPlaces.id),
    milestone: text('milestone'),
    /** `milestone` normalised (lower case, single spaces) for matching billing milestones. */
    milestoneKey: text('milestone_key'),
    /**
     * Whose work failed: a failure holds only this work order's bills and stages. Null with
     * `project_wide` false is an older inspection: it holds a contractor only when no other
     * contractor on the project has a stage of the same name.
     */
    workOrderId: uuid('work_order_id').references(() => workOrders.id),
    /** The failure concerns every contractor working on this stage of the project. */
    projectWide: boolean('project_wide').notNull().default(false),
    reinspectionOf: uuid('reinspection_of').references((): AnyPgColumn => qaInspections.id),
    /** Set on a failed inspection when its re-inspection passes sign-off. */
    resolvedBy: uuid('resolved_by').references((): AnyPgColumn => qaInspections.id),
    result: text('result', { enum: QA_RESULTS }),
    note: text('note'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    postedAt: at('posted_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    siteStatusCheck('qa_inspections_status_check', t.status),
    check('qa_inspections_numbered_check', sql`${t.status} in ('draft', 'cancelled') or ${t.docNo} is not null`),
    check('qa_inspections_result_check', sql`${t.result} is null or ${t.result} in ('pass', 'fail')`),
    check('qa_inspections_judged_check', sql`${t.status} not in ('submitted', 'posted') or ${t.result} is not null`),
    check('qa_inspections_stage_check', sql`${t.stage} in (${inList(QA_STAGES)})`),
    index('qa_inspections_project_idx').on(t.projectId, t.milestoneKey),
    index('qa_inspections_work_order_idx').on(t.workOrderId),
    check('qa_inspections_scope_check', sql`not (${t.projectWide} and ${t.workOrderId} is not null)`),
  ],
);

/**
 * Pass 11, 4.5 (0130): the checks planned for a site, in build order. Starting an inspection
 * with a planned checklist links the row; a row with an inspection is never removed.
 */
export const projectInspectionPlan = pgTable(
  'project_inspection_plan',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    templateId: uuid('template_id')
      .notNull()
      .references(() => qaTemplates.id),
    seq: integer('seq').notNull(),
    /** The client stage it is tied to, if wanted. */
    stageName: text('stage_name'),
    inspectionId: uuid('inspection_id').references(() => qaInspections.id),
    removedAt: at('removed_at'),
    removedBy: uuid('removed_by').references(() => users.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('project_inspection_plan_live_unique').on(t.projectId, t.templateId).where(sql`${t.removedAt} is null`)],
);

export const qaInspectionItems = pgTable(
  'qa_inspection_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    inspectionId: uuid('inspection_id')
      .notNull()
      .references(() => qaInspections.id),
    lineNo: integer('line_no').notNull(),
    text: text('text').notNull(),
    critical: boolean('critical').notNull().default(false),
    hint: text('hint'),
    result: text('result', { enum: QA_ITEM_RESULTS }),
    remark: text('remark'),
  },
  (t) => [
    unique('qa_inspection_items_line_unique').on(t.inspectionId, t.lineNo),
    check('qa_inspection_items_result_check', sql`${t.result} is null or ${t.result} in ('pass', 'fail', 'na')`),
  ],
);

/** A defect found before handover, assigned to a person or a contractor; closed when its fix is accepted. */
export const snags = pgTable(
  'snags',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').notNull().unique(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    unit: text('unit').notNull(),
    unitKey: text('unit_key').notNull(),
    location: text('location').notNull(),
    /** Pass 11, 4.4 (0129): the place picked from the site's list; null for typed text (Other). */
    placeId: uuid('place_id').references(() => projectPlaces.id),
    description: text('description').notNull(),
    category: text('category', { enum: SNAG_CATEGORIES }).notNull(),
    severity: text('severity', { enum: SEVERITIES }).notNull(),
    assigneeType: text('assignee_type', { enum: ASSIGNEE_TYPES }).notNull(),
    assigneeUserId: uuid('assignee_user_id').references(() => users.id),
    assigneeContractorId: uuid('assignee_contractor_id').references(() => parties.id),
    dueDate: date('due_date'),
    status: text('status', { enum: DEFECT_STATUSES }).notNull().default('open'),
    closedAt: at('closed_at'),
    /** Pass 8, 4.4: last sent to the contractor on WhatsApp (the button was pressed), and by whom. */
    notifiedAt: at('notified_at'),
    notifiedBy: uuid('notified_by').references(() => users.id),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('snags_status_check', sql`${t.status} in ('open', 'fixed', 'closed')`),
    check('snags_severity_check', sql`${t.severity} in ('minor', 'major', 'critical')`),
    check('snags_category_check', sql`${t.category} in (${inList(SNAG_CATEGORIES)})`),
    check(
      'snags_assignee_check',
      sql`(${t.assigneeType} = 'user' and ${t.assigneeUserId} is not null and ${t.assigneeContractorId} is null) or (${t.assigneeType} = 'contractor' and ${t.assigneeContractorId} is not null and ${t.assigneeUserId} is null)`,
    ),
    check('snags_closed_check', sql`(${t.status} = 'closed') = (${t.closedAt} is not null)`),
    index('snags_project_unit_idx').on(t.projectId, t.unitKey),
  ],
);

// These printed fields come from mutable registers. The other terms are locked on issue.
export interface CertificateSnapshot {
  version: 1;
  projectCode: string;
  projectName: string;
  siteAddress: string;
  clientName: string | null;
  clientAddress: string | null;
  company: { name: string; address: string; gstin: string | null };
  closedSnags: number;
  warranties: Array<{
    id: string; item: string; category: (typeof WARRANTY_CATEGORIES)[number]; vendorName: string | null;
    startDate: string; endsOn: string; reference: string | null;
  }>;
  /** Pass 10, 4.1: the agreement the defect repair months came from (absent before Pass 10). */
  dlpAgreementNo?: string | null;
}

/**
 * The handover of a unit to its client: drafted (keys and papers checklist), submitted once
 * every snag of the unit is closed, issued (posted, HC number) by an owner or manager. The
 * defect liability period runs from the handover date to `dlp_ends_on`.
 */
export const handovers = pgTable(
  'handovers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').unique(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    unit: text('unit').notNull(),
    unitKey: text('unit_key').notNull(),
    handoverDate: date('handover_date').notNull(),
    receivedBy: text('received_by').notNull(),
    dlpMonths: integer('dlp_months').notNull(),
    dlpEndsOn: date('dlp_ends_on').notNull(),
    checklist: jsonb('checklist').notNull().$type<Array<{ label: string; handed: boolean; note?: string | null }>>(),
    notes: text('notes'),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    issuedAt: at('issued_at'),
    certificateSnapshot: jsonb('certificate_snapshot').$type<CertificateSnapshot>(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
    /** Pass 9, 4.3 (migration 0089): the owner's acknowledgement of money due at handover. */
    duesAckPaise: bigint('dues_ack_paise', { mode: 'number' }),
    duesAckNote: text('dues_ack_note'),
    duesAckBy: uuid('dues_ack_by').references(() => users.id),
    /** Pass 9 review I-2 (migration 0091): the booking chosen when the unit matches no single booking. */
    bookingId: uuid('booking_id').references((): AnyPgColumn => bookings.id),
    /** Pass 9 review I-2 (migration 0091): the owner's reason when the handover is for no booking. */
    noBookingReason: text('no_booking_reason'),
    /** Pass 10, 4.1 (migration 0110): where the defect repair months came from, and the reason for fewer. */
    dlpSource: text('dlp_source', { enum: ['agreement', 'development', 'setting', 'quotation'] }),
    dlpReason: text('dlp_reason'),
    dlpAgreementNo: text('dlp_agreement_no'),
    /** Pass 10, 4.3 (migration 0110): the signed certificate and the test records, filed in Documents. */
    signedCertificateDocumentId: uuid('signed_certificate_document_id').references((): AnyPgColumn => dmsDocuments.id),
    testRecordsDocumentId: uuid('test_records_document_id').references((): AnyPgColumn => dmsDocuments.id),
    /** Pass 10, 4.5 (migration 0110): the joint inspection at the end of the defect repair period. */
    dlpEndInspectedOn: date('dlp_end_inspected_on'),
    dlpEndNote: text('dlp_end_note'),
    /** Pass 12, 3.11 (0151): 'unit' (as before) or 'works', a works job's completion note. */
    kind: text('kind', { enum: ['unit', 'works'] }).notNull().default('unit'),
  },
  (t) => [
    siteStatusCheck('handovers_status_check', t.status),
    check('handovers_dlp_source_check', sql`${t.dlpSource} is null or ${t.dlpSource} in ('agreement','development','setting','quotation')`),
    check('handovers_kind_check', sql`${t.kind} in ('unit','works')`),
    check('handovers_dues_ack_check', sql`(${t.duesAckPaise} is null and ${t.duesAckNote} is null and ${t.duesAckBy} is null) or (${t.duesAckPaise} > 0 and length(btrim(coalesce(${t.duesAckNote}, ''))) > 0 and ${t.duesAckBy} is not null)`),
    check('handovers_numbered_check', sql`${t.status} <> 'posted' or ${t.docNo} is not null`),
    check('handovers_dlp_check', sql`${t.dlpMonths} >= 0 and ${t.dlpEndsOn} >= ${t.handoverDate} - 1`),
    // One live handover per unit.
    uniqueIndex('handovers_unit_unique').on(t.projectId, t.unitKey).where(sql`${t.status} <> 'cancelled'`),
  ],
);

/** A defect the client reports during the DLP, routed to the contractor who must rectify it. */
export const dlpTickets = pgTable(
  'dlp_tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    docNo: text('doc_no').notNull().unique(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    handoverId: uuid('handover_id')
      .notNull()
      .references(() => handovers.id),
    reportedOn: date('reported_on').notNull(),
    reportedBy: text('reported_by').notNull(),
    contact: text('contact'),
    description: text('description').notNull(),
    category: text('category', { enum: SNAG_CATEGORIES }).notNull(),
    severity: text('severity', { enum: SEVERITIES }).notNull(),
    contractorId: uuid('contractor_id').references(() => parties.id),
    dueDate: date('due_date').notNull(),
    status: text('status', { enum: DEFECT_STATUSES }).notNull().default('open'),
    closedAt: at('closed_at'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('dlp_tickets_status_check', sql`${t.status} in ('open', 'fixed', 'closed')`),
    check('dlp_tickets_severity_check', sql`${t.severity} in ('minor', 'major', 'critical')`),
    check('dlp_tickets_category_check', sql`${t.category} in (${inList(SNAG_CATEGORIES)})`),
    check('dlp_tickets_closed_check', sql`(${t.status} = 'closed') = (${t.closedAt} is not null)`),
    index('dlp_tickets_project_idx').on(t.projectId, t.status),
    index('dlp_tickets_contractor_idx').on(t.contractorId, t.status),
  ],
);

/**
 * A fix of a snag or DLP ticket with after-photos: drafted by whoever did or saw the work,
 * submitted (the defect becomes `fixed`), accepted by an owner or manager (posted: the
 * defect is closed) or rejected back to draft (the defect is open again).
 */
export const rectifications = pgTable(
  'rectifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    subjectType: text('subject_type', { enum: RECTIFICATION_SUBJECTS }).notNull(),
    subjectId: uuid('subject_id').notNull(),
    /** The defect's number, set when the fix is accepted. */
    docNo: text('doc_no'),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    note: text('note').notNull(),
    status: text('status', { enum: DOC_STATUSES }).notNull().default('draft'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    siteStatusCheck('rectifications_status_check', t.status),
    check('rectifications_subject_check', sql`${t.subjectType} in ('snag', 'dlp_ticket')`),
    // At most one fix in progress (draft or submitted) per defect.
    uniqueIndex('rectifications_live_unique').on(t.subjectType, t.subjectId).where(sql`${t.status} in ('draft', 'submitted')`),
    index('rectifications_subject_idx').on(t.subjectType, t.subjectId),
  ],
);

/** Warranty register: equipment and systems installed at a project, with their cover. */
export const warranties = pgTable(
  'warranties',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    unit: text('unit'),
    item: text('item').notNull(),
    category: text('category', { enum: WARRANTY_CATEGORIES }).notNull(),
    vendorId: uuid('vendor_id').references(() => parties.id),
    vendorName: text('vendor_name'),
    contact: text('contact'),
    startDate: date('start_date').notNull(),
    periodMonths: integer('period_months').notNull(),
    endsOn: date('ends_on').notNull(),
    reference: text('reference'),
    notes: text('notes'),
    active: boolean('active').notNull().default(true),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('warranties_category_check', sql`${t.category} in (${inList(WARRANTY_CATEGORIES)})`),
    check('warranties_period_check', sql`${t.periodMonths} >= 1 and ${t.endsOn} >= ${t.startDate}`),
    check('warranties_vendor_check', sql`${t.vendorId} is not null or ${t.vendorName} is not null`),
    index('warranties_project_idx').on(t.projectId),
    index('warranties_ends_idx').on(t.endsOn),
  ],
);

/** Stages of a project that need a passed inspection before they are marked done or billed (Pass 7). */
export const qaBillingStages = pgTable(
  'qa_billing_stages',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    /** As `normalizeMilestone` gives it. */
    milestoneKey: text('milestone_key').notNull(),
    milestoneName: text('milestone_name').notNull(),
    requiredBy: uuid('required_by').references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ name: 'qa_billing_stages_pkey', columns: [t.projectId, t.milestoneKey] })],
);

/** Pass 8, 4.3: concrete cube samples (IS 456 clauses 15 and 16); each result is the average of three cubes. */
export const concreteCubeSamples = pgTable(
  'concrete_cube_samples',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id),
    inspectionId: uuid('inspection_id').references(() => qaInspections.id),
    castOn: date('cast_on').notNull(),
    element: text('element').notNull(),
    grade: text('grade', { enum: ['M15', 'M20', 'M25', 'M30'] }).notNull(),
    volumeCum: numeric('volume_cum', { precision: 10, scale: 2 }).notNull(),
    samples: integer('samples').notNull(),
    result7Mpa: numeric('result7_mpa', { precision: 5, scale: 1 }),
    result28Mpa: numeric('result28_mpa', { precision: 5, scale: 1 }),
    tested28On: date('tested28_on'),
    actionNote: text('action_note'),
    actionBy: uuid('action_by').references(() => users.id),
    actionAt: at('action_at'),
    /** Pass 13, 1.5: the cement, and the curing and props-out dates from Settings (null where not set). */
    cementKind: text('cement_kind', { enum: ['opc', 'ppc', 'psc', 'other'] }),
    curingUntil: date('curing_until'),
    propsOutAfter: date('props_out_after'),
    propsOutOn: date('props_out_on'),
    propsOutEngineer: text('props_out_engineer'),
    propsOutReason: text('props_out_reason'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: at('created_at').notNull().defaultNow(),
    updatedAt: at('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('concrete_cube_samples_cement_check', sql`${t.cementKind} is null or ${t.cementKind} in ('opc', 'ppc', 'psc', 'other')`),
    check('concrete_cube_samples_grade_check', sql`${t.grade} in ('M15', 'M20', 'M25', 'M30')`),
    check('concrete_cube_samples_volume_check', sql`${t.volumeCum} > 0`),
    check('concrete_cube_samples_samples_check', sql`${t.samples} >= 1`),
    check('concrete_cube_samples_action_check', sql`(${t.actionNote} is null) = (${t.actionAt} is null)`),
    index('concrete_cube_samples_project_idx').on(t.projectId, t.castOn),
  ],
);

/** Pass 13, 1.5: a day's curing done on a pour, by whom, with an optional photo. */
export const curingDays = pgTable(
  'curing_days',
  {
    sampleId: uuid('sample_id')
      .notNull()
      .references(() => concreteCubeSamples.id),
    date: date('date').notNull(),
    doneBy: uuid('done_by')
      .notNull()
      .references(() => users.id),
    fileId: uuid('file_id'),
    createdAt: at('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.sampleId, t.date] })],
);

/** Pass 13, 1.6: the delivery lines (cement, steel) a pour used, so a failed cube names their batches. */
export const pourGrnLines = pgTable(
  'pour_grn_lines',
  {
    sampleId: uuid('sample_id')
      .notNull()
      .references(() => concreteCubeSamples.id),
    grnLineId: uuid('grn_line_id')
      .notNull()
      .references(() => grnLines.id),
  },
  (t) => [primaryKey({ columns: [t.sampleId, t.grnLineId] })],
);
