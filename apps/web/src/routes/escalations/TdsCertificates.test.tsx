import { TDS_CERTIFICATE_FORM_NOTE, TDS_SECTION_393_NOTE } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

// Pass 10, 4.6 (research A5): the certificates to give for a quarter, one per deductee.
const server = setupServer();
let me: SessionUser, given: unknown[];
const docId = newId();
const rows = () => [
  { id: newId(), quarter: '2026-Q3', partyId: newId(), deductee: 'Ram Civil Works', pan: 'AAAPR1234C', tdsPaise: 200_000, dueOn: '2027-02-15', givenOn: null, documentId: null, documentTitle: null, givenByName: null, sections: ['194C'] },
  { id: newId(), quarter: '2026-Q3', partyId: newId(), deductee: 'Shyam Design', pan: 'AAAPS1234C', tdsPaise: 500_000, dueOn: '2027-02-15', givenOn: '2027-01-20', documentId: docId, documentTitle: 'Form 16A Shyam Q3', givenByName: 'accountant user', sections: ['194J', '194C'] },
];
let list: ReturnType<typeof rows>;
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  given = [];
  list = rows();
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/tds-certificates', ({ request }) =>
      HttpResponse.json({
        quarter: new URL(request.url).searchParams.get('quarter'),
        dueOn: '2027-02-15',
        note: TDS_CERTIFICATE_FORM_NOTE,
        statementFiled: { filedOn: '2027-01-10', reference: 'TOKEN-123456' },
        rows: list,
      }),
    ),
    http.get('/api/dms/documents', () => HttpResponse.json([{ id: docId, title: 'Form 16A Ram Q3', folder: 'TDS' }])),
    http.post('/api/tds-certificates/:id/given', async ({ request, params }) => {
      given.push({ id: params.id, ...((await request.json()) as object) });
      return HttpResponse.json({});
    }),
  );
});

it('every row carries the 393 note', async () => {
  me = user('accountant');
  const { container } = renderApp('/escalations/tds-certificates?quarter=2026-Q3');
  const ram = within(await screen.findByRole('listitem', { name: 'Ram Civil Works' }));
  expect(ram.getByText(new RegExp(`194C \\(${TDS_SECTION_393_NOTE}\\)`))).toBeTruthy();
  const shyam = within(screen.getByRole('listitem', { name: 'Shyam Design' }));
  expect(shyam.getAllByText(new RegExp(TDS_SECTION_393_NOTE.replace(/[()]/g, '\\$&')))).toHaveLength(2);
  expect(shyam.getByText(/Given 20 Jan 2027/)).toBeTruthy();
  expect(shyam.queryByRole('button', { name: /Mark/ })).toBeNull();
  await userEvent.click(ram.getByRole('button', { name: 'Mark the certificate to Ram Civil Works given' }));
  const dialog = within(await screen.findByRole('dialog'));
  await userEvent.type(dialog.getByLabelText(/Given on/), '2027-01-21');
  await userEvent.selectOptions(await dialog.findByLabelText(/Certificate in Documents/), docId);
  await userEvent.click(dialog.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(given).toEqual([{ id: list[0]!.id, givenOn: '2027-01-21', documentId: docId }]));
  expectEachMessageOnce(container);
});

it('the form note shows once', async () => {
  me = user('owner');
  const { container } = renderApp('/escalations/tds-certificates?quarter=2026-Q3');
  await screen.findByRole('listitem', { name: 'Ram Civil Works' });
  expect(screen.getAllByText(TDS_CERTIFICATE_FORM_NOTE)).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Make certificate list' })).toBeTruthy();
  expectEachMessageOnce(container);
});
