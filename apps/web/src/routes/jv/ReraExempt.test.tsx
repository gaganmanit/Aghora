import { RERA_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { newId, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { ReraAccountCard } from './ReraAccountCard';

// Pass 11, 2.5 (research J1): a development project books units only with a RERA number or a
// recorded exemption. The owner records the exemption on the RERA card.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const projectId = newId();
const accountId = newId();
const paper = { id: newId(), title: 'Consultant note on the exemption (fictional)' };
const account = {
  reraNo: null as string | null,
  reraAccountId: accountId,
  exemptReason: null as string | null,
  exemptDocument: null as { id: string; title: string } | null,
  accountName: 'Fictional RERA account',
  accountFrom: '2026-12-01',
  beforePaise: 0,
  collectionsPaise: 0,
  requiredPaise: 0,
  paidInPaise: 0,
  takenOutPaise: 0,
  balancePaise: 0,
  shortPaise: 0,
  note: RERA_NOTE,
};

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
});

it('the card asks for a number or an exemption', async () => {
  let sent: unknown = null;
  let current = { ...account };
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get(`/api/projects/${projectId}/rera-account`, () => HttpResponse.json(current)),
    http.get('/api/dms/documents', () => HttpResponse.json([{ ...paper, projectId }])),
    http.put(`/api/projects/${projectId}/rera`, async ({ request }) => {
      sent = await request.json();
      const b = sent as { exemptReason: string };
      current = { ...current, exemptReason: b.exemptReason, exemptDocument: paper };
      return HttpResponse.json({ id: projectId });
    }),
  );
  renderWithQuery(<ReraAccountCard projectId={projectId} />);
  const card = await screen.findByRole('region', { name: 'RERA account' });
  expect(await within(card).findByText('Units can be booked once the project has a RERA number or a recorded exemption. CA or RERA consultant to confirm.')).toBeTruthy();
  expectEachMessageOnce(document.body);

  await userEvent.click(await within(card).findByRole('button', { name: 'Record an exemption' }));
  await userEvent.type(within(card).getByLabelText('Why the project is exempt'), 'Plot under 500 sq m, seven units in all');
  await userEvent.selectOptions(await within(card).findByLabelText('Paper in Documents'), paper.id);
  await userEvent.click(within(card).getByRole('button', { name: 'Save the exemption' }));
  await waitFor(() =>
    expect(sent).toEqual({ reraNo: null, reraAccountId: accountId, exemptReason: 'Plot under 500 sq m, seven units in all', exemptDocumentId: paper.id }),
  );
  expect(await within(card).findByText('Exempt from RERA registration: Plot under 500 sq m, seven units in all')).toBeTruthy();
  expect(within(card).getByText(`Paper: ${paper.title}`)).toBeTruthy();
  expect(within(card).queryByText(/Units can be booked once/)).toBeNull();
  expectEachMessageOnce(document.body);
});

it('a manager sees the gap but cannot record an exemption', async () => {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get(`/api/projects/${projectId}/rera-account`, () => HttpResponse.json(account)),
  );
  renderWithQuery(<ReraAccountCard projectId={projectId} />);
  const card = await screen.findByRole('region', { name: 'RERA account' });
  expect(await within(card).findByText(/Units can be booked once/)).toBeTruthy();
  expect(within(card).queryByRole('button', { name: 'Record an exemption' })).toBeNull();
});
