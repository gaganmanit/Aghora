import { http, HttpResponse } from 'msw';
import type { SetupServer } from 'msw/node';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import type { WorksBookingDetail } from './billTypes';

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
