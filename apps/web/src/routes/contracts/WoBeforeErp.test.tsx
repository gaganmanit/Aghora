import { TDS_SECTION_393_NOTE, tdsSectionLabel, WORK_BEFORE_ERP_NOTE } from '@aghora/shared';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { issuedOrder } from './test-wo';
import type { WoDetail } from './types';
import { WoBeforeErp } from './WoBeforeErp';

/** Pass 11, 3.4: work settled before the ERP on a work order. Names are fictional. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const plain = issuedOrder();
const wo = { ...plain, items: plain.items.map((i) => ({ ...i, beforeErpQty: '16.000' })) };
const item = wo.items[0]!;
const statementId = newId();
const settled = {
  lines: [{ woItemId: item.id, lineNo: 1, description: item.description, uom: item.uom, qty: '16.000', settledPaise: 720_000, tdsPaise: 7_200, statementDocumentId: statementId, statementTitle: 'Signed statement (fictional)', note: null }],
  settledPaise: 720_000,
  tdsPaise: 7_200,
  text: 'Settled before the ERP: ₹7,200, TDS deducted then ₹72',
  tdsLabel: tdsSectionLabel('194C-IND'),
};

beforeEach(() => setTokens({ accessToken: 't', refreshToken: 'r' }));

const mount = (order: WoDetail = wo) =>
  render(
    <QueryClientProvider client={testQueryClient()}>
      <WoBeforeErp wo={order} canEnter />
    </QueryClientProvider>,
  );

it('TDS shows the 393 note', async () => {
  server.use(http.get(`/api/work-orders/${wo.id}/before-erp`, () => HttpResponse.json(settled)));
  mount();
  expect(await screen.findByText(settled.text)).toBeTruthy();
  const card = screen.getByLabelText('Work settled before the ERP');
  expect(within(card).getByText(/16 cum before the ERP/)).toBeTruthy();
  expect(within(card).getByText(`TDS: ${tdsSectionLabel('194C-IND')}`).textContent).toContain(TDS_SECTION_393_NOTE);
  expect(within(card).getByText(WORK_BEFORE_ERP_NOTE)).toBeTruthy();
  expectEachMessageOnce(document.body);
});

it('the office enters a line with the signed statement', async () => {
  let sent: Record<string, unknown> | undefined;
  server.use(
    http.get('/api/dms/documents', () => HttpResponse.json([{ id: statementId, title: 'Signed statement (fictional)' }])),
    http.post(`/api/work-orders/${wo.id}/before-erp`, async ({ request }) => {
      sent = (await request.json()) as Record<string, unknown>;
      return HttpResponse.json(settled, { status: 201 });
    }),
  );
  mount(plain);
  await userEvent.click(await screen.findByRole('button', { name: 'Enter work before the ERP' }));
  const dialog = await screen.findByRole('dialog');
  await userEvent.type(within(dialog).getByLabelText(`${item.description}: quantity done`), '16');
  await userEvent.type(within(dialog).getByLabelText(`${item.description}: paid for it`), '7200');
  await userEvent.type(within(dialog).getByLabelText(`${item.description}: TDS deducted then`), '72');
  const statement = within(dialog).getByLabelText('Signed statement in Documents');
  await waitFor(() => expect(statement.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(statement, statementId);
  expectEachMessageOnce(document.body);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(sent).toBeDefined());
  expect(sent).toEqual({ lines: [{ woItemId: item.id, qty: '16', settledPaise: 720_000, tdsPaise: 7_200 }], statementDocumentId: statementId });
});
