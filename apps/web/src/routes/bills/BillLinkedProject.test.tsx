import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { BillForm } from './BillForm';
import type { BillDetail } from './types';
const server = setupServer(),
  owner = user('owner'),
  second = { ...PROJECT, id: newId(), code: 'P002', name: 'Fictional second site' },
  poId = newId(),
  poLineId = newId(),
  billId = newId(),
  grni = {
    ...ACCOUNTS.creditors,
    id: newId(),
    systemKey: '2170',
    code: '2170',
    name: 'Goods received not invoiced',
    controlPartyType: null,
  };
let bill: BillDetail,
  readStatus = 200,
  patches: any[];
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterAll(() => server.close());
afterEach(() => server.resetHandlers());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'linked-project-fixture', refreshToken: 'r' });
  readStatus = 200;
  patches = [];
  bill = {
    id: billId,
    partyId: PARTIES.vendor.id,
    partyName: PARTIES.vendor.name,
    billNo: 'FICTIONAL-LINK-1',
    billDate: '2026-12-13',
    fy: '26-27',
    projectId: PROJECT.id,
    placeOfSupply: '23',
    interState: false,
    tdsSection: null,
    notes: null,
    openGrnNote: null,
    purchaseOrderId: poId,
    status: 'draft',
    docNo: null,
    createdBy: owner.id,
    createdAt: '2026-12-13T00:00:00Z',
    updatedAt: '2026-12-13T00:00:00Z',
    history: [],
    lines: [
      {
        lineNo: 1,
        description: 'Fictional linked cement',
        hsnSac: '2523',
        accountId: grni.id,
        projectId: null,
        qty: '10.000',
        unit: 'bag',
        ratePaise: 35000,
        gstBps: 1800,
        itcEligible: true,
        poLineId,
      },
      {
        lineNo: 2,
        description: 'Fictional unlinked service',
        hsnSac: null,
        accountId: ACCOUNTS.office.id,
        projectId: null,
        qty: '1.000',
        unit: 'job',
        ratePaise: 50000,
        gstBps: 0,
        itcEligible: true,
        poLineId: null,
      },
    ],
  };
  server.use(
    http.get('/api/accounts', () => HttpResponse.json([...Object.values(ACCOUNTS), grni])),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT, second])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/purchase-orders', () =>
      HttpResponse.json([
        {
          id: poId,
          docNo: 'PO/FICTIONAL/1',
          projectId: PROJECT.id,
          projectCode: PROJECT.code,
          projectName: PROJECT.name,
          vendorId: PARTIES.vendor.id,
          status: 'posted',
          placeOfSupply: '23',
        },
      ]),
    ),
    http.get('/api/purchase-orders/' + poId + '/billable', () =>
      readStatus === 200
        ? HttpResponse.json({
            purchaseOrderId: poId,
            docNo: 'PO/FICTIONAL/1',
            vendorId: PARTIES.vendor.id,
            projectId: PROJECT.id,
            status: 'posted',
            lines: [
              {
                poLineId,
                itemId: newId(),
                description: 'Fictional linked cement',
                unit: 'bag',
                ratePaise: 35000,
                gstBps: 1800,
                orderedQty: '10.000',
                receivedQty: '10.000',
                billedQty: '0.000',
                billableQty: '10.000',
              },
            ],
          })
        : HttpResponse.json({ code: 'UNAVAILABLE', message: 'Order check unavailable' }, { status: readStatus }),
    ),
    http.patch('/api/purchase-bills/' + billId, async ({ request }) => {
      patches.push(await request.json());
      return HttpResponse.json({ ...bill, ...patches.at(-1) });
    }),
  );
});
function mount() {
  const qc = testQueryClient(),
    onSaved = vi.fn();
  render(
    <QueryClientProvider client={qc}>
      <BillForm bill={bill} onSaved={onSaved} />
    </QueryClientProvider>,
  );
  return { qc, onSaved };
}
it('locks linked rows to their order project while retaining independent mixed-bill project choices', async () => {
  const v = mount();
  await screen.findByLabelText('Line 1 description');
  await waitFor(() => expect(screen.queryByLabelText('Line 1 project')).toBeNull());
  await screen.findByText('Posts to ' + PROJECT.code + ' ' + PROJECT.name);
  await userEvent.selectOptions(screen.getByLabelText('Line 2 project'), second.id);
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledOnce());
  expect(patches[0].projectId).toBe(PROJECT.id);
  expect(patches[0].lines[0].projectId || patches[0].projectId).toBe(PROJECT.id);
  expect(patches[0].lines[1].projectId).toBe(second.id);
});
it('identifies a legacy conflicting linked row and changes it only after explicit correction', async () => {
  bill.lines[0]!.projectId = second.id;
  const v = mount();
  await screen.findByLabelText('Line 1 description');
  fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Retained negotiation note' } });
  await screen.findByRole('button', { name: 'Use order project for line 1' });
  expect(screen.getByText('Current project: ' + second.code + ' ' + second.name)).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true);
  expect(patches).toEqual([]);
  await userEvent.click(screen.getByRole('button', { name: 'Use order project for line 1' }));
  expect(screen.getByLabelText('Notes')).toHaveProperty('value', 'Retained negotiation note');
  expect(patches).toEqual([]);
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledOnce());
  expect(patches[0].lines[0].projectId).toBe(PROJECT.id);
});
it('corrects a legacy bill header deliberately while preserving unlinked inherited projects', async () => {
  bill.projectId = second.id;
  const v = mount();
  await userEvent.click(await screen.findByRole('button', { name: 'Use order project for bill' }));
  expect(patches).toEqual([]);
  expect(screen.getByLabelText('Line 2 project')).toHaveProperty('value', second.id);
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledOnce());
  expect(patches[0].projectId).toBe(PROJECT.id);
  expect(patches[0].lines[0].projectId || patches[0].projectId).toBe(PROJECT.id);
  expect(patches[0].lines[1].projectId).toBe(second.id);
});
it('retains local notes and prevents a linked save after the order project read fails', async () => {
  const v = mount();
  await screen.findByText(/PO: ordered/);
  fireEvent.change(screen.getByLabelText('Notes'), { target: { value: 'Retained after interrupted order check' } });
  readStatus = 503;
  await act(async () => {
    await v.qc.refetchQueries({ queryKey: ['po-billable', poId] });
  });
  await screen.findByText('Order check unavailable'); expectEachMessageOnce(document.body);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(true));
  expect(screen.getByLabelText('Notes')).toHaveProperty('value', 'Retained after interrupted order check');
  expect(patches).toEqual([]);
  readStatus = 200;
  await userEvent.click(screen.getByRole('button', { name: 'Retry order check' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save draft' }).matches(':disabled')).toBe(false));
  expect(patches).toEqual([]);
});
it('previews inherited unlinked rows before correcting a legacy empty bill project', async () => {
  bill.projectId = null;
  const v = mount();
  await screen.findByText(
    'Unlinked line 2 (Fictional unlinked service) has no project and will inherit ' + PROJECT.code + ' ' + PROJECT.name + '.',
  );
  expect(patches).toEqual([]);
  await userEvent.selectOptions(screen.getByLabelText('Line 2 project'), second.id);
  await waitFor(() => expect(screen.queryByText(/Unlinked line 2 .* has no project/)).toBeNull());
  await userEvent.click(screen.getByRole('button', { name: 'Use order project for bill' }));
  await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(v.onSaved).toHaveBeenCalledOnce());
  expect(patches[0].lines[1].projectId).toBe(second.id);
});
it('keeps inherited manual rows and unfinished entries when picking an order for another project', async () => {
  bill.purchaseOrderId = null;
  bill.projectId = second.id;
  bill.lines[0] = { ...bill.lines[0]!, poLineId: null, accountId: ACCOUNTS.materials.id, description: 'Manual material before order' };
  bill.lines[1] = { ...bill.lines[1]!, description: '', qty: '3.000' };
  server.use(http.get('/api/purchase-bills/open-grns', () => HttpResponse.json([])));
  mount();
  await screen.findByLabelText('Line 1 description');
  await waitFor(() => expect(screen.getByRole('combobox', { name: 'Against purchase order' }).matches(':disabled')).toBe(false));
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Against purchase order' }), poId);
  await screen.findByLabelText('Line 2 description');
  expect(screen.getByLabelText('Line 2 description')).toHaveProperty('value', 'Manual material before order');
  expect(screen.getByLabelText('Line 2 project')).toHaveProperty('value', second.id);
  expect(screen.getByLabelText('Line 3 description')).toHaveProperty('value', '');
  expect(screen.getByLabelText('Line 3 quantity')).toHaveProperty('value', '3');
  expect(patches).toEqual([]);
});
it('keeps an unlinked row on its original site when switching to an order at another site', async () => {
  const nextId = newId();
  server.use(
    http.get('/api/purchase-orders', () =>
      HttpResponse.json([
        { id: poId, docNo: 'PO/FICTIONAL/1', projectId: PROJECT.id, projectCode: PROJECT.code, status: 'posted', placeOfSupply: '23' },
        { id: nextId, docNo: 'PO/FICTIONAL/2', projectId: second.id, projectCode: second.code, status: 'posted', placeOfSupply: '23' },
      ]),
    ),
    http.get('/api/purchase-orders/' + nextId + '/billable', () =>
      HttpResponse.json({
        purchaseOrderId: nextId,
        projectId: second.id,
        vendorId: PARTIES.vendor.id,
        status: 'posted',
        lines: [
          {
            poLineId: newId(),
            description: 'Other site goods',
            unit: 'bag',
            ratePaise: 35000,
            gstBps: 1800,
            orderedQty: '1.000',
            receivedQty: '1.000',
            billedQty: '0.000',
            billableQty: '1.000',
          },
        ],
      }),
    ),
  );
  mount();
  await screen.findByText(/PO: ordered/);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Against purchase order' }), nextId);
  await waitFor(() => expect(screen.getByLabelText('Line 1 description')).toHaveProperty('value', 'Other site goods'));
  expect(screen.getByLabelText('Line 2 project')).toHaveProperty('value', PROJECT.id);
  expect(patches).toEqual([]);
});
