import type { DocStatus, DocType } from '@aghora/shared';

/** A count of purchase orders (or bills) and their value. */
export interface Figure {
  count: number;
  valuePaise: number;
  /** Outstanding delivery value, available on open PO figures in newer responses. */
  remainingPaise?: number;
}

/** GET /api/dashboard/summary → procurement. */
export interface ProcurementSummary {
  openPos: Figure;
  dueThisWeek: Figure;
  overduePos: Figure;
  unverifiedVendors: number;
  pendingIndents: number;
  stockByProject: Array<{ projectId: string; projectCode: string; projectName: string; valuePaise: number }>;
  stockValuePaise: number;
  recentGrns: Array<{ id: string; docNo: string | null; grnDate: string; vendorName: string; projectCode: string; acceptedValuePaise: number; hasRejection: boolean }>;
  dueNext15: Figure;
  pipeline: {
    requested: number;
    approvedNotOrdered: number;
    awaitingApproval: Figure;
    issued: Figure;
    partReceived: Figure;
    receivedThisFy: Figure;
  };
  poValueByMonth: Array<{ month: string; valuePaise: number; count: number }>;
  topVendors: { totalVendors: number; totalValuePaise: number; top: Array<{ vendorId: string; name: string; valuePaise: number; orders: number; shareBps: number }> };
  delivery: { deliveries: number; onTimeBps: number | null; closedOrders: number; inFullBps: number | null; avgDaysToDeliver: number | null };
  vendorExceptions: Array<{
    vendorId: string;
    name: string;
    orders: number;
    lateDeliveries: number;
    overdueOrders: number;
    rejectedLines: number;
    orderedValuePaise: number;
    receivedValuePaise: number;
  }>;
  lowStock: Array<{ projectId: string; projectCode: string; itemId: string; itemName: string; uom: string; qty: string; reorderLevel: string | null }>;
  lowStockCount: number;
  payablesAging: Array<{ label: string; paise: number; count: number }>;
  billsDueNext7: Figure;
  billsOverdue: Figure;
}

/** GET /api/dashboard/summary (office roles). */
export interface DashboardSummary {
  asOf: string;
  fy: string;
  fyFrom: string;
  cashBankPaise: number;
  receivablesPaise: number;
  payablesPaise: number;
  recent: Array<{ entryId: string; entryNo: string; date: string; narration: string; sourceType: string; sourceId: string | null; amountPaise: number; reversal: boolean }>;
  openCounts: { draft: number; submitted: number; verified: number };
  open: Array<{ docType: DocType; id: string; status: DocStatus; date: string; amountPaise: number; narration: string; projectId: string | null }>;
  projects: Array<{ projectId: string; projectCode: string; projectName: string; costPaise: number; revenuePaise: number }>;
  procurement: ProcurementSummary;
}

/** GET/PUT /api/dashboard/design */
export interface DesignState {
  userDesign: string | null;
  companyDefault: string;
  effective: string;
  /** Pass 11, 4.13: no posted voucher names a project yet, so Getting started is the starting design. */
  setupRunning?: boolean;
}

export const DESIGN_KEY = ['dashboard', 'design'] as const;
export const SUMMARY_KEY = ['dashboard', 'summary'] as const;
