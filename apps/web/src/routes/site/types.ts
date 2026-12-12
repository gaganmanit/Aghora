import type { AlignmentFlag, DocStatus, HindranceCategory, Weather } from '@aghora/shared';
import type { Attachment, DocCreator, HistoryStep } from '../../workflow';

export const DPR_PATH: string = '/dpr';
export const TASKS_PATH: string = '/labour/tasks';

export const DPR_LISTS_KEY = ['docs', 'dpr'] as const;
export const dprKey = (id: string) => ['doc', 'dpr', id] as const;
export const DPR_SUMMARY_KEY = ['dpr', 'summary'] as const;
export const dprContextKey = (projectId: string, date: string) => ['dpr-context', projectId, date] as const;
export const tasksKey = (projectId: string) => ['tasks', projectId] as const;

export interface DprSummaryRow extends DocCreator {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  reportDate: string;
  weather: Weather;
  status: DocStatus;
  createdAt: string;
  headcount: number;
  workCount: number;
  activities: string | null;
  openHindrances: number;
  flaggedAlignments: number;
  photoCount: number;
}

export interface DprManpowerRow {
  source: 'direct' | 'contractor';
  contractorId: string | null;
  contractorName: string | null;
  trade: string;
  headcount: number;
  note: string | null;
  /** Direct labour read live from attendance (a draft). */
  live: boolean;
}

export interface DprWorkRow {
  lineNo: number;
  activity: string;
  location: string | null;
  qty: string | null;
  uom: string | null;
  pctComplete: number | null;
  woItemId: string | null;
  woItemDescription: string | null;
  woNo: string | null;
  contractorId: string | null;
  contractorName: string | null;
  normId: string | null;
  normName: string | null;
}

export interface DprMaterialRow {
  lineNo: number;
  itemId: string;
  itemName: string;
  uom: string;
  qty: string;
  contractorId: string | null;
  contractorName: string | null;
  note: string | null;
}

export interface DprHindrance {
  id: string;
  lineNo: number;
  category: HindranceCategory;
  description: string;
  hoursLost: string | null;
  status: 'open' | 'resolved';
  resolvedAt: string | null;
  resolutionNote: string | null;
}

export interface DprAlignment {
  contractorId: string | null;
  contractorName: string | null;
  itemId: string;
  itemName: string;
  uom: string;
  normNames: string;
  workQty: string;
  expectedQty: string;
  actualQty: string;
  varianceBps: number | null;
  toleranceBps: number;
  flag: AlignmentFlag;
  live: boolean;
}

export interface Receipt {
  grnId: string;
  grnNo: string | null;
  vendorName: string;
  itemId: string;
  itemName: string;
  uom: string;
  acceptedQty: string;
  rejectedQty: string;
}

export interface Issue {
  itemId: string;
  itemName: string;
  uom: string;
  qty: string;
}

export interface DprDetail extends DocCreator {
  id: string;
  docNo: string | null;
  projectId: string;
  projectCode: string;
  projectName: string;
  reportDate: string;
  weather: Weather;
  weatherNote: string | null;
  machinery: string | null;
  notes: string | null;
  status: DocStatus;
  submittedAt: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
  manpower: DprManpowerRow[];
  totalHeadcount: number;
  work: DprWorkRow[];
  materials: DprMaterialRow[];
  hindrances: DprHindrance[];
  alignment: DprAlignment[];
  received: Receipt[];
  issued: Issue[];
  attachments: Attachment[];
  history: HistoryStep[];
}

export interface OpenHindrance {
  id: string;
  dprId: string;
  reportDate: string;
  category: HindranceCategory;
  description: string;
  hoursLost: string | null;
}

/** GET /api/projects/:id/dpr-context/:date. */
export interface DprContext {
  projectId: string;
  date: string;
  existing: { id: string; status: DocStatus } | null;
  direct: Array<{ trade: string; headcount: number }>;
  received: Receipt[];
  issued: Issue[];
  openHindrances: OpenHindrance[];
  woItems: Array<{
    id: string;
    description: string;
    uom: string;
    normId: string | null;
    workOrderId: string;
    woNo: string | null;
    woTitle: string;
    contractorId: string;
    contractorName: string;
  }>;
}

/** GET /api/dpr/summary. */
export interface DprKpis {
  asOf: string;
  since: string;
  activeProjects: number;
  submittedToday: number;
  missingToday: number;
  awaitingReview: number;
  openBlockers: number;
  hoursLostOpen: number;
  variances7Days: number;
  projects: Array<{
    projectId: string;
    code: string;
    name: string;
    today: { id: string; status: DocStatus; docNo: string | null } | null;
    submittedToday: boolean;
    lastReportDate: string | null;
    reportsLast7Days: number;
    openBlockers: number;
    variances7Days: number;
  }>;
  blockers: Array<OpenHindrance & { projectId: string; projectCode: string }>;
  variances: Array<{
    dprId: string;
    projectId: string;
    projectCode: string;
    reportDate: string;
    contractorId: string | null;
    contractorName: string | null;
    itemName: string;
    uom: string;
    normNames: string | null;
    expectedQty: string;
    actualQty: string;
    varianceBps: number | null;
    flag: AlignmentFlag;
  }>;
}

export interface ProjectTask {
  id: string;
  projectId: string;
  code: string | null;
  name: string;
  active: boolean;
  createdAt: string;
  labourDays: string;
  lastWorked: string | null;
}

export interface TaskCosts {
  projectId: string;
  from: string;
  to: string;
  tasks: Array<{
    taskId: string | null;
    taskName: string;
    labourers: number;
    days: string;
    otHours: string;
    costPaise: number;
  }>;
  totalPaise: number;
}

export interface AttendanceDayRecord {
  id: string;
  projectId: string;
  date: string;
  lat: number | null;
  lng: number | null;
  note: string | null;
  open: boolean;
  attachments: Attachment[];
}
