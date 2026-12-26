import { http, HttpResponse } from 'msw';
import type { SetupServer } from 'msw/node';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import type { RunningBillPlan, WorksBookingDetail, WorksFinalAccountData, WorksFinalFigures, WorksFinalLine } from './billTypes';

/** Pass 12, Group 2: a fictional painting job billed by measurement, for the booking and bill screen tests. */
export const BILL_NOW = '2026-12-25T06:00:00.000Z';

export function worksBooking(p: Partial<WorksBookingDetail> = {}): WorksBookingDetail {
  const id = newId();
  return {
    id, bookingNo: 'BK/26-27/00031', kind: 'turnkey', projectId: PROJECT.id,
    unitId: null, clientPartyId: newId(), leadId: null, quotationId: newId(), tier: null,
    channelPartnerId: null, stage: 'pre_booking', bookingDate: '2026-12-15', holdUntil: null,
    agreementDate: null, agreementValuePaise: 1_200_000, gstBps: 1800,
    tokenAmountPaise: null, registeredOn: null, notes: null, cancelledAt: null,
    cancelReason: null, createdAt: BILL_NOW,
    client: { id: newId(), name: 'Mrs A. Sharma (fictional)', phone: '9826000000', address: null, gstin: null, pan: null, stateCode: '23' },
    project: { ...PROJECT, siteAddress: '14 Kolar Road, Bhopal', stateCode: '23' },
    unit: null, lead: null,
    quotation: { id: newId(), docNo: 'QT/26-27/00031', version: 1, builtUpSqft: '0.000', kind: 'works' },
    channelPartner: null, receipts: [], commission: null,
    stages: [
      { id: newId(), lineNo: 1, name: 'Start of work', bps: 5000, amountPaise: 600_000, gstPaise: 108_000, dueDate: null, demandedAt: null, invoiceId: null, invoiceNo: null, invoiceStatus: null, invoiceDate: null, invoiceTotalPaise: null, state: 'pending', siteDone: { source: 'attendance', date: '2026-12-20' }, siteMilestones: null, worksTrigger: 'start_of_work' },
      { id: newId(), lineNo: 2, name: 'On completion', bps: 5000, amountPaise: 600_000, gstPaise: 108_000, dueDate: null, demandedAt: null, invoiceId: null, invoiceNo: null, invoiceStatus: null, invoiceDate: null, invoiceTotalPaise: null, state: 'pending', siteDone: null, siteMilestones: null, worksTrigger: 'all_measured' },
    ],
    money: { agreementValuePaise: 1_200_000, gstPaise: 216_000, contractTotalPaise: 1_416_000, demandedPaise: 0, receivedPaise: 0, advanceHeldPaise: 0, adjustedPaise: 0, outstandingPaise: 0, collectedPaise: 0 },
    billing: { mode: 'measurement', canChange: true, lockedBy: null },
    worksBills: [],
    ...p,
  };
}

/** The shell's calls and the booking, for an office role. */
export function serveBookingShell(server: SetupServer, b: WorksBookingDetail, role: 'owner' | 'manager' | 'accountant' = 'accountant') {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get(`/api/bookings/${b.id}`, () => HttpResponse.json(b)),
    http.get(`/api/bookings/${b.id}/choices`, () => HttpResponse.json([])),
    http.get(`/api/bookings/${b.id}/handover-papers`, () => HttpResponse.json(null)),
    http.get(`/api/projects/${b.projectId}/setup`, () => HttpResponse.json({ steps: [], done: 0, total: 0 })),
  );
}

/** Interior paint (250 of 650 measured, 400 billed before) and floor tiles (100 of 170 measured, 70 over). */
export function runningBillPlan(p: Partial<RunningBillPlan> = {}): RunningBillPlan {
  return {
    bookingId: newId(),
    bookingNo: 'BK/26-27/00031',
    clientName: 'Mrs A. Sharma (fictional)',
    billingMode: 'measurement',
    billDate: '2026-12-24',
    billNo: 2,
    gstBps: 1800,
    lines: [
      { jobLineId: newId(), lineNo: 1, trade: 'painting', description: 'Interior paint', unit: 'sqft', sac: '9954', listGstBps: 1800, ratePaise: 1_200, agreedQty: '1000.000', measuredQty: '650.000', billedQty: '400.000', availableQty: '250.000', overQty: '0.000', thisQty: '250.000', lastMeasuredOn: '2026-12-22', amountPaise: 300_000, recoveredPaise: 75_000, taxablePaise: 225_000 },
      { jobLineId: newId(), lineNo: 2, trade: 'flooring_tiling', description: 'Floor tiles, laying only', unit: 'sqft', sac: '9954', listGstBps: 1800, ratePaise: 3_000, agreedQty: '100.000', measuredQty: '170.000', billedQty: '0.000', availableQty: '100.000', overQty: '70.000', thisQty: '100.000', lastMeasuredOn: '2026-12-23', amountPaise: 300_000, recoveredPaise: 75_000, taxablePaise: 225_000 },
    ],
    advance: { billedPaise: 600_000, recoveredBeforePaise: 200_000, thisBillPaise: 150_000 },
    grossPaise: 600_000,
    recoveredPaise: 150_000,
    taxablePaise: 450_000,
    gstPaise: 81_000,
    totalPaise: 531_000,
    sheets: [
      { id: newId(), docNo: 'JM/26-27/00001', measuredOn: '2026-12-20', signed: true },
      { id: newId(), docNo: 'JM/26-27/00002', measuredOn: '2026-12-22', signed: false },
    ],
    warnings: [],
    gstNote: 'GST at 18% on every line, as on the quotation: CA to confirm.',
    ...p,
  };
}

/** Pass 12, 2.4: paint 920 of 1,000 sq ft and tiles 600 of 600, at ₹12 and ₹45; billed by stages ₹39,000. */
export function worksFinalAccountData(p: Partial<WorksFinalAccountData> = {}, bookingId = newId()): WorksFinalAccountData {
  const lines: WorksFinalLine[] = [
    { jobLineId: newId(), lineNo: 1, source: 'quoted', trade: 'painting', description: 'Interior paint', unit: 'sqft', ratePaise: 1_200, agreedQty: '1000.000', measuredQty: '920.000', finalQty: '920.000', note: null, billedQty: '0.000', amountPaise: 1_104_000 },
    { jobLineId: newId(), lineNo: 2, source: 'quoted', trade: 'flooring_tiling', description: 'Floor tiles, laying only', unit: 'sqft', ratePaise: 4_500, agreedQty: '600.000', measuredQty: '600.000', finalQty: '600.000', note: null, billedQty: '0.000', amountPaise: 2_700_000 },
  ];
  const current: WorksFinalFigures = {
    lines, linesValuePaise: 3_804_000, extrasPaise: 0, creditsPaise: 0, beforeGstPaise: 3_804_000, gstBps: 1800, gstPaise: 684_720, totalPaise: 4_488_720,
    billedTaxablePaise: 3_900_000, billedPaise: 4_602_000, toBillPaise: -96_000, receivedPaise: 4_000_000, receivedBeforeErpPaise: 0, beforeErpOpeningNo: null, tdsPaise: 0,
    balancePaise: 488_720, agreedValuePaise: 3_900_000, gstNote: 'GST at 18% on every line, as on the quotation: CA to confirm. A credit note from the final account and its month: CA to confirm.',
  };
  return {
    booking: { id: bookingId, bookingNo: 'BK/26-27/00031', stage: 'booked', billingMode: 'stages', clientName: 'Mrs A. Sharma (fictional)', projectCode: 'TK-SHARMA', projectName: 'Sharma: painting, flooring', siteAddress: '14 Kolar Road, Bhopal' },
    id: null, status: 'draft', saved: false, note: null, signedOn: null, signedDocumentId: null, updatedAt: null,
    lines, current, snapshot: null, finalBill: null, creditNotes: [], settled: false,
    ...p,
  };
}
