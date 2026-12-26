import { http, HttpResponse } from 'msw';
import type { SetupServer } from 'msw/node';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import type { JobRow, JobScope, JobSheet, JobSheetRow } from './types';

/** Pass 12, Group 1: a fictional painting and flooring job for the works screen tests. */
export const NOW = '2026-12-25T06:00:00.000Z';
export const BOOKING_ID = newId();
export const PAINT_LINE = newId();
export const TILE_LINE = newId();

export const SCOPE: JobScope = {
  bookingId: BOOKING_ID,
  bookingNo: 'BK/26-27/00012',
  stage: 'booked',
  clientName: 'Mrs A. Sharma (fictional)',
  projectId: PROJECT.id,
  projectCode: 'JOB-1201',
  projectName: 'Sharma house painting',
  siteAddress: '14 Kolar Road, Bhopal',
  lines: [
    { jobLineId: PAINT_LINE, lineNo: 1, trade: 'painting', description: 'Interior paint', unit: 'sqft', agreedQty: '1450.000', measuredQty: '900.000', waitingQty: '0.000', lastMeasuredOn: '2026-12-20', places: ['Hall', 'Bedroom 1'], fromReportsQty: '300.000' },
    { jobLineId: TILE_LINE, lineNo: 2, trade: 'flooring_tiling', description: 'Vitrified tiles, laying only', unit: 'sqft', agreedQty: '400.000', measuredQty: '0.000', waitingQty: '0.000', lastMeasuredOn: null, places: [], fromReportsQty: '0.000' },
  ],
  extras: [{ extraNo: 1, description: 'Extra coat on the balcony wall' }],
};

export const JOB: JobRow = {
  bookingId: BOOKING_ID,
  bookingNo: SCOPE.bookingNo,
  bookingDate: '2026-12-10',
  clientName: SCOPE.clientName,
  projectId: PROJECT.id,
  projectCode: SCOPE.projectCode,
  projectName: SCOPE.projectName,
  siteAddress: SCOPE.siteAddress,
  trades: ['painting', 'flooring_tiling'],
  lines: 2,
  measuredLines: 1,
};

export const SHEET_ROWS: JobSheetRow[] = [
  { id: newId(), docNo: 'JM/26-27/00001', measuredOn: '2026-12-20', status: 'posted', signed: false, createdBy: newId(), createdAt: NOW, rowCount: 2, summary: 'Interior paint 900 sqft' },
];

export function sheet(p: Partial<JobSheet> = {}): JobSheet {
  return {
    id: newId(),
    docNo: null,
    bookingId: BOOKING_ID,
    bookingNo: SCOPE.bookingNo,
    projectId: PROJECT.id,
    projectCode: SCOPE.projectCode,
    projectName: SCOPE.projectName,
    siteAddress: SCOPE.siteAddress,
    clientName: SCOPE.clientName,
    measuredOn: '2026-12-24',
    note: null,
    status: 'draft',
    verifiedAt: null,
    signedDocumentId: null,
    signedDocumentTitle: null,
    signedBy: null,
    signedAt: null,
    createdBy: newId(),
    createdAt: NOW,
    updatedAt: NOW,
    rows: [
      { rowNo: 1, jobLineId: PAINT_LINE, lineNo: 1, place: 'Bedroom 2', nos: '1.000', length: '20.000', breadth: null, height: '10.000', qty: '200.000', deduction: false },
      { rowNo: 2, jobLineId: PAINT_LINE, lineNo: 1, place: 'Bedroom 2 door', nos: '1.000', length: '3.000', breadth: null, height: '7.000', qty: '-21.000', deduction: true },
    ],
    lines: [
      { jobLineId: PAINT_LINE, lineNo: 1, trade: 'painting', description: 'Interior paint', unit: 'sqft', agreedQty: '1450.000', previousQty: '900.000', thisQty: '179.000', toDateQty: '1079.000', over: false },
    ],
    attachments: [],
    history: [],
    ...p,
  };
}

/** The shell's calls, for a supervisor on the job's site unless another role is given. */
export function serveShell(server: SetupServer, role: 'owner' | 'manager' | 'accountant' | 'supervisor' = 'supervisor', id = newId()) {
  const me = { ...user(role, id), projectIds: role === 'supervisor' ? [PROJECT.id] : [] };
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ approvals: 0, tickets: 0, total: 0 })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/jobs', () => HttpResponse.json([JOB])),
    http.get('/api/jobs/:id/scope', () => HttpResponse.json(SCOPE)),
    http.get('/api/bookings/:id/job-measurements', () => HttpResponse.json(SHEET_ROWS)),
    http.get('/api/bookings/:id/job-measurements/start-rows', () => HttpResponse.json([])),
  );
  return me;
}
