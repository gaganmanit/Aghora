import { newId, PROJECT, user } from '../../test-fixtures';
import type { WoDetail } from './types';

/** Test data: an issued work order shaped like GET /api/work-orders/:id for the office (Pass 9, Group 3). */
export const WO_AT = '2026-12-20T06:00:00.000Z';
export const WO_OWNER = user('owner');

export function issuedOrder(over: Partial<WoDetail> = {}): WoDetail {
  const id = over.id ?? newId();
  return {
    id,
    docNo: 'WO/26-27/00007',
    contractorId: newId(),
    contractorName: 'Verma Constructions (fictional)',
    projectId: PROJECT.id,
    projectCode: PROJECT.code,
    projectName: PROJECT.name,
    rateCardId: newId(),
    rateCardTitle: 'Fictional rates 2026',
    contractModel: 'labour_only',
    title: 'Fictional slab and beams',
    scope: null,
    woDate: '2026-12-01',
    startDate: '2026-12-05',
    endDate: '2027-01-31',
    retentionBps: 500,
    advancePaise: 5_000_000,
    advanceRecoveryBps: 1000,
    tdsSection: '194C-IND',
    terms: null,
    valuePaise: 1_800_000,
    status: 'posted',
    workStatus: 'open',
    closeReason: null,
    closedAt: null,
    issuedAt: WO_AT,
    createdBy: WO_OWNER.id,
    createdAt: WO_AT,
    updatedAt: WO_AT,
    contractor: { name: 'Verma Constructions (fictional)', gstin: null, pan: 'ABCPV1234K', stateCode: '23', phone: '9826012345', address: null },
    site: { code: PROJECT.code, name: PROJECT.name, siteAddress: null, stateCode: '23' },
    items: [
      {
        id: newId(), lineNo: 1, rateItemId: newId(), description: 'Fictional brickwork 230 mm', uom: 'cum', measureType: 'volume', qty: '40.000', ratePaise: 45_000, gstBps: 0, sac: null,
        normId: null, normName: null, amountPaise: 1_800_000, verifiedQty: '0.000', pendingQty: '0.000', billedQty: '0.000', reportedQty: '0.000', unbilledQty: '0.000', exceeds: false,
      },
    ],
    milestones: [],
    measurements: [],
    raBills: [],
    retentionHeldPaise: 0,
    verifiedValuePaise: 0,
    advanceRecoveredPaise: 0,
    advanceOutstandingPaise: 5_000_000,
    advancePaidPaise: 0,
    variations: [],
    attachments: [],
    history: [],
    ...over,
  } as WoDetail;
}
