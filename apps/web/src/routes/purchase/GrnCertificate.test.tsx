import { render, screen, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { ERROR_MESSAGES } from '@aghora/shared';
import { setTokens } from '../../api';
import { newId, PROJECT, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { GrnForm } from './GrnForm';
import type { PoDetail } from './types';

/** Pass 13, 1.6: a TMT delivery asks for brand, batch and the certificate (or why none), at 390 px. */
const server = setupServer();
const supervisor = { ...user('supervisor'), projectIds: [PROJECT.id] };
const id = newId(), lineId = newId(), draftId = newId(), certId = newId();
let quality: Array<Record<string, unknown>>, submits: number, uploads: number;
const order: PoDetail = {
  id, docNo: 'PO/26-27/00090', vendorId: newId(), vendorName: 'Fictional steel dealer', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name,
  poDate: '2026-12-13', expectedDate: '2026-12-18', placeOfSupply: '23', interState: false, terms: null, notes: null, status: 'posted', receiptStatus: 'open', shortCloseReason: null,
  issuedAt: '2026-12-13T04:00:00Z', createdAt: '2026-12-13T03:00:00Z', updatedAt: '2026-12-13T04:00:00Z', createdBy: newId(), vendor: { name: 'Fictional steel dealer', tradeName: null, phone: null },
  site: { code: PROJECT.code, name: PROJECT.name, siteAddress: 'Fictional site', stateCode: '23' },
  lines: [{ id: lineId, lineNo: 1, itemId: newId(), itemCode: 'TMT12', description: 'TMT bar 12 mm', hsnSac: null, unit: 'kg', qty: '1000.000', receivedQty: '0.000', rejectedQty: '0.000', gstBps: 1800, indentLineId: null, indentId: null, indentNo: null, needsCertificate: true }],
  receipts: [], history: [],
} as PoDetail;
const saved = (status = 'draft') => ({ id: draftId, purchaseOrderId: id, createdBy: supervisor.id, attachments: [], status, docNo: status === 'posted' ? 'GRN/26-27/00124' : null, grnDate: '2026-12-20', updatedAt: '2026-12-20T05:00:00Z', lines: [] });

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  window.innerWidth = 390;
  quality = []; submits = 0; uploads = 0;
  server.use(
    http.get('/api/me', () => HttpResponse.json(supervisor)),
    http.get('/api/grns/requests/:requestId', () => HttpResponse.json({ delivery: null })),
    http.get('/api/purchase-orders', () => HttpResponse.json([order])),
    http.get(`/api/purchase-orders/${id}`, () => HttpResponse.json(order)),
    http.post('/api/grns', () => HttpResponse.json(saved(), { status: 201 })),
    http.put(`/api/grns/${draftId}/lines/1/quality`, async ({ request }) => { quality.push(await request.json() as Record<string, unknown>); return HttpResponse.json({ lineNo: 1 }); }),
    http.post(`/api/grns/${draftId}/submit`, () => { submits++; return HttpResponse.json(saved('posted')); }),
    http.get(`/api/grns/${draftId}`, () => HttpResponse.json(saved())),
    http.post('/api/files', () => { uploads++; return HttpResponse.json({ id: certId, filename: 'mtc.jpg', mime: 'image/jpeg', size: 10, uploadedBy: supervisor.id, at: '2026-12-20T05:00:00Z' }, { status: 201 }); }),
  );
});

it('asks for the certificate or a reason once, then records with the brand and batch', async () => {
  const { container } = render(<QueryClientProvider client={testQueryClient()}><GrnForm poId={id} onDone={vi.fn()} /></QueryClientProvider>);
  await userEvent.type(await screen.findByLabelText('TMT bar 12 mm received now'), '500');
  await userEvent.type(screen.getByLabelText('Brand'), 'Fictional Steel');
  await userEvent.type(screen.getByLabelText('Grade'), 'Fe 500D');
  await userEvent.type(screen.getByLabelText('Batch or week'), 'H-2231');
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  expect(screen.getByText(ERROR_MESSAGES.CERTIFICATE_OR_REASON('TMT bar 12 mm'))).toBeTruthy();
  expectEachMessageOnce(container);
  expect(submits).toBe(0);

  await userEvent.click(screen.getByLabelText(/^Not given/));
  await userEvent.type(screen.getByLabelText('Why not'), 'Dealer will send it next week');
  await userEvent.click(screen.getByRole('button', { name: 'Record delivery' }));
  await waitFor(() => expect(submits).toBe(1));
  expect(quality).toEqual([{ brand: 'Fictional Steel', grade: 'Fe 500D', batch: 'H-2231', certificateFileId: null, noCertificateReason: 'Dealer will send it next week' }]);
  expect(uploads).toBe(0);
});
