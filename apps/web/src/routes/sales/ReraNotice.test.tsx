import { RERA_NOTE, RERA_RECEIPT_NOTICE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';
import { ReraAccountCard } from '../jv/ReraAccountCard';
import { ProjectForm } from '../masters/ProjectForm';
import type { BookingDetail } from './types';

// Pass 8, 2.5: the RERA 70% account on a development project.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const bankGroup = { ...ACCOUNTS.assets, id: newId(), code: '1120', systemKey: '1120', name: 'Bank Accounts' };
const rera = { ...ACCOUNTS.bank, id: newId(), code: '1122', name: 'Fictional RERA account', parentId: bankGroup.id };

function booking(): BookingDetail {
  return {
    id: newId(), bookingNo: 'BK/26-27/011', kind: 'turnkey', projectId: PROJECT.id,
    unitId: null, clientPartyId: newId(), leadId: null, quotationId: null, tier: null,
    channelPartnerId: null, stage: 'booked', bookingDate: todayIst(), holdUntil: null,
    agreementDate: todayIst(), agreementValuePaise: 100_000_000, gstBps: 0,
    tokenAmountPaise: null, registeredOn: null, notes: null, cancelledAt: null,
    cancelReason: null, createdAt: '2026-12-12T05:00:00.000Z',
    client: { id: newId(), name: 'Fictional allottee', phone: null, address: null, gstin: null, pan: null, stateCode: '23' },
    project: { ...PROJECT, type: 'development', siteAddress: 'Fictional site', stateCode: '23', reraAccountId: rera.id },
    unit: null, lead: null, quotation: null, channelPartner: null, receipts: [], commission: null, stages: [],
    money: { agreementValuePaise: 100_000_000, gstPaise: 0, contractTotalPaise: 100_000_000,
      demandedPaise: 0, receivedPaise: 0, advanceHeldPaise: 0, adjustedPaise: 0, outstandingPaise: 0, collectedPaise: 0 },
  };
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/accounts', () => HttpResponse.json([ACCOUNTS.cash, ACCOUNTS.bank, bankGroup, rera])),
  );
});

it('the receipt dialog says once that 70% belongs in the RERA account', async () => {
  const b = booking();
  server.use(http.get('/api/bookings/' + b.id, () => HttpResponse.json(b)));
  renderApp('/bookings/' + b.id);
  await userEvent.click(await screen.findByRole('button', { name: 'Record receipt' }));
  const dialog = await screen.findByRole('dialog', { name: 'Record money received' });
  const into = within(dialog).getAllByRole('combobox').find((s) => within(s).queryByRole('option', { name: /Fictional RERA account/ }))!;
  await userEvent.selectOptions(into, rera.id);
  expect(within(dialog).queryByText(RERA_RECEIPT_NOTICE)).toBeNull();
  await userEvent.selectOptions(into, ACCOUNTS.bank.id);
  expect(within(dialog).getAllByText(RERA_RECEIPT_NOTICE)).toHaveLength(1);
  expectEachMessageOnce(document.body);
});

it('the RERA card shows the shortfall and the CA note', async () => {
  const projectId = newId();
  server.use(
    http.get(`/api/projects/${projectId}/rera-account`, () =>
      HttpResponse.json({
        reraNo: 'P-BPL-26-1234', accountName: 'Fictional RERA account', collectionsPaise: 1_000_000_000, requiredPaise: 700_000_000,
        paidInPaise: 600_000_000, takenOutPaise: 0, balancePaise: 600_000_000, shortPaise: 100_000_000, note: RERA_NOTE,
      }),
    ),
  );
  renderWithQuery(<ReraAccountCard projectId={projectId} />);
  const card = await screen.findByRole('region', { name: 'RERA account' });
  expect(await within(card).findByText('Short ₹10,00,000')).toBeTruthy();
  expect(within(card).getByText('P-BPL-26-1234')).toBeTruthy();
  expect(within(card).getByText(RERA_NOTE)).toBeTruthy();
  expect(within(card).getByText('₹70,00,000.00')).toBeTruthy();
});

it('only the owner chooses the RERA bank account of a development project', async () => {
  let sent: unknown = null;
  const project = { ...PROJECT, type: 'development' as const, reraNo: null, reraAccountId: null };
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.put(`/api/projects/${PROJECT.id}/rera`, async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({ ...project, ...(sent as object) });
    }),
  );
  renderWithQuery(<ProjectForm project={project} onDone={() => {}} />);
  const section = await screen.findByRole('region', { name: 'RERA account' });
  await userEvent.type(within(section).getByLabelText('RERA registration number'), 'P-BPL-26-1234');
  const select = within(section).getByLabelText('RERA bank account');
  expect(within(select).queryByRole('option', { name: /Cash in Hand/ })).toBeNull();
  await userEvent.selectOptions(select, rera.id);
  await userEvent.click(within(section).getByRole('button', { name: 'Save RERA account' }));
  await waitFor(() => expect(sent).toEqual({ reraNo: 'P-BPL-26-1234', reraAccountId: rera.id }));
  expectEachMessageOnce(document.body);
});

it('a manager does not see the RERA settings', async () => {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/parties', () => HttpResponse.json([])),
  );
  renderWithQuery(<ProjectForm project={{ ...PROJECT, type: 'development' }} onDone={() => {}} />);
  await screen.findByLabelText('Project code');
  await new Promise((r) => setTimeout(r, 50));
  expect(screen.queryByRole('region', { name: 'RERA account' })).toBeNull();
});
