import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { ProjectForm } from '../masters/ProjectForm';
import { ReraAccountCard } from './ReraAccountCard';

// Pass 9, 2.6: the RERA account counts money from the day it was designated.
const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const bankGroup = { ...ACCOUNTS.assets, id: newId(), code: '1120', systemKey: '1120', name: 'Bank Accounts' };
const rera = { ...ACCOUNTS.bank, id: newId(), code: '1124', name: 'Fictional RERA account', parentId: bankGroup.id };

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 'test', refreshToken: 'test' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('owner'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/parties', () => HttpResponse.json([])),
    http.get('/api/accounts', () => HttpResponse.json([ACCOUNTS.cash, ACCOUNTS.bank, bankGroup, rera])),
  );
});

it('the card counts from the date and shows the money before it on its own line', async () => {
  const projectId = newId();
  server.use(
    http.get(`/api/projects/${projectId}/rera-account`, () =>
      HttpResponse.json({
        reraNo: 'P-BPL-27-0009', accountName: 'Fictional RERA account', accountFrom: '2027-01-10', beforePaise: 100_000_000,
        collectionsPaise: 100_000_000, requiredPaise: 70_000_000, paidInPaise: 70_000_000, takenOutPaise: 0, balancePaise: 70_000_000, shortPaise: 0,
        note: "Withdrawals need the engineer's, architect's and CA's certificate. CA to confirm whether GST and TDS count in collections.",
      }),
    ),
  );
  const { container } = renderWithQuery(<ReraAccountCard projectId={projectId} />);
  expect(await screen.findByText('Counted from 10 Jan 2027')).toBeTruthy();
  expect(screen.getByText('In the account before 10 Jan 2027: ₹10,00,000 (not counted; CA to confirm)')).toBeTruthy();
  expect(screen.getByText('The 70% is held.')).toBeTruthy();
  expectEachMessageOnce(container);
});

it('no "before" line when nothing was in the account', async () => {
  const projectId = newId();
  server.use(
    http.get(`/api/projects/${projectId}/rera-account`, () =>
      HttpResponse.json({ reraNo: null, accountName: 'Fictional RERA account', accountFrom: '2027-01-10', beforePaise: 0, collectionsPaise: 0, requiredPaise: 0, paidInPaise: 0, takenOutPaise: 0, balancePaise: 0, shortPaise: 0, note: 'CA to confirm.' }),
    ),
  );
  renderWithQuery(<ReraAccountCard projectId={projectId} />);
  expect(await screen.findByText('Counted from 10 Jan 2027')).toBeTruthy();
  expect(screen.queryByText(/In the account before/)).toBeNull();
});

it('the owner changes the date with a reason', async () => {
  let sent: unknown = null;
  const project = { ...PROJECT, type: 'development' as const, reraNo: 'P-BPL-27-0009', reraAccountId: rera.id, reraAccountFrom: '2027-01-20' };
  server.use(
    http.put(`/api/projects/${PROJECT.id}/rera`, async ({ request }) => {
      sent = await request.json();
      return HttpResponse.json({ ...project, ...(sent as object) });
    }),
  );
  renderWithQuery(<ProjectForm project={project} onDone={() => {}} />);
  const section = await screen.findByRole('region', { name: 'RERA account' });
  const from = within(section).getByLabelText('Counted from') as HTMLInputElement;
  expect(from.value).toBe('2027-01-20');
  expect(within(section).queryByLabelText('Why does the date change?')).toBeNull();
  await userEvent.clear(from);
  await userEvent.type(from, '2027-01-10');
  const save = within(section).getByRole('button', { name: 'Save RERA account' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  await userEvent.type(within(section).getByLabelText('Why does the date change?'), 'Bank letter of designation is dated 10 Jan');
  await userEvent.click(save);
  await waitFor(() => expect(sent).toEqual({ reraNo: 'P-BPL-27-0009', reraAccountId: rera.id, reraAccountFrom: '2027-01-10', reason: 'Bank letter of designation is dated 10 Jan' }));
});
