import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { renderApp, renderWithQuery } from '../../test-utils';
import { VoucherForm } from '../vouchers/VoucherForm';

/**
 * Review I-1: site cash (1160) is kept per site. The voucher forms ask for the site whenever
 * site cash is used, and the office sees cash on 1160 that names no site, with a link to a
 * correcting journal. M-8: the supervisor reads "Cash at site", never Dr/Cr or "imprest".
 */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const IMPREST = { ...ACCOUNTS.cash, id: newId(), code: '1160', systemKey: '1160', name: 'Site Imprest' };
const ACCOUNT_LIST = [...Object.values(ACCOUNTS), IMPREST];

let posted: { body?: { type: string; projectId?: string | null; lines: Array<Record<string, unknown>> } } = {};
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  posted = {};
  server.use(
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/accounts', () => HttpResponse.json(ACCOUNT_LIST)),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.post('/api/vouchers', async ({ request }) => {
      posted.body = (await request.json()) as never;
      return HttpResponse.json({ id: newId(), lines: [] }, { status: 201 });
    }),
  );
});

describe('voucher forms ask for the site of site cash', () => {
  it('a contra into site cash needs the site, and tags the site cash line', async () => {
    renderWithQuery(<VoucherForm type="contra" onSaved={() => {}} />);
    await userEvent.selectOptions(await screen.findByLabelText('From (cash or bank)'), ACCOUNTS.cash.id);
    await userEvent.selectOptions(screen.getByLabelText('To (cash or bank)'), IMPREST.id);
    await userEvent.type(screen.getByLabelText(/^Amount/), '5000');
    await userEvent.type(screen.getByLabelText('Narration'), 'Cash to site');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Choose the site this cash is for')).toBeTruthy();
    expect(posted.body).toBeUndefined();
    await userEvent.selectOptions(screen.getByLabelText(/^Site/), PROJECT.id);
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(posted.body).toBeDefined());
    expect(posted.body!.lines).toEqual([
      { accountId: IMPREST.id, projectId: PROJECT.id, debitPaise: 500000 },
      { accountId: ACCOUNTS.cash.id, creditPaise: 500000 },
    ]);
  });

  it('a contra between plain cash and bank asks for no site', async () => {
    renderWithQuery(<VoucherForm type="contra" onSaved={() => {}} />);
    await userEvent.selectOptions(await screen.findByLabelText('From (cash or bank)'), ACCOUNTS.cash.id);
    await userEvent.selectOptions(screen.getByLabelText('To (cash or bank)'), ACCOUNTS.bank.id);
    expect(screen.queryByLabelText(/^Site/)).toBeNull();
  });

  it('a payment from site cash needs the site', async () => {
    renderWithQuery(<VoucherForm type="payment" onSaved={() => {}} />);
    await userEvent.selectOptions(await screen.findByLabelText('Paid from'), IMPREST.id);
    await userEvent.click(screen.getByLabelText(/An expense or other account/));
    await userEvent.selectOptions(screen.getByLabelText('Account'), ACCOUNTS.office.id);
    await userEvent.type(screen.getByLabelText(/^Amount/), '200');
    await userEvent.type(screen.getByLabelText('Narration'), 'Tea');
    expect(screen.getByText('Required for site cash')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Choose the site this cash is for')).toBeTruthy();
    expect(posted.body).toBeUndefined();
  });

  it('a correcting journal moves unassigned site cash onto a site', async () => {
    renderWithQuery(<VoucherForm type="journal" siteCashToAssign={{ accountId: IMPREST.id, amountPaise: 30000, projectId: PROJECT.id }} onSaved={() => {}} />);
    expect(await screen.findByDisplayValue(/Site cash not assigned to a site/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(posted.body).toBeDefined());
    expect(posted.body).toMatchObject({ type: 'journal' });
    expect(posted.body!.lines).toEqual([
      expect.objectContaining({ accountId: IMPREST.id, projectId: PROJECT.id, debitPaise: 30000 }),
      expect.objectContaining({ accountId: IMPREST.id, creditPaise: 30000 }),
    ]);
    expect(posted.body!.lines[1]).not.toHaveProperty('projectId');
  });
});

describe('site cash page', () => {
  const ENTRY_ID = newId();
  const entry = {
    id: ENTRY_ID, docNo: 'SC/26-27/00001', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, date: '2026-12-20', kind: 'spend',
    accountId: newId(), headCode: '5500', headName: 'Site Expenses', labourPartyId: null, labourName: null, amountPaise: 120_000, note: 'Diesel',
    status: 'posted', journalEntryId: newId(), createdBy: 'me', createdAt: '2026-12-20T05:00:00Z', updatedAt: '2026-12-20T05:00:00Z', photoCount: 1,
    attachments: [], history: [],
  };
  const common = (role: 'owner' | 'supervisor', body: Record<string, unknown>) =>
    server.use(
      http.get('/api/me', () => HttpResponse.json({ ...user(role), projectIds: [PROJECT.id] })),
      http.get('/api/approvals/inbox', () => HttpResponse.json([])),
      http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
      http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
      http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
      http.get(`/api/projects/${PROJECT.id}/site-cash`, () => HttpResponse.json({ project: PROJECT, cashHeldPaise: 380_000, heads: [], entries: [entry], ...body })),
      http.get(`/api/site-cash/${ENTRY_ID}`, () => HttpResponse.json(entry)),
    );

  it('the office sees cash not assigned to a site, with a link to assign it', async () => {
    common('owner', { siteCashAccountId: IMPREST.id, unassignedPaise: 30_000 });
    renderApp('/site-cash');
    // The one site is chosen for the user.
    expect(await screen.findByText('Site cash not assigned to a site: ₹300')).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Assign it to a site' });
    expect(link.getAttribute('href')).toContain('assignSiteCash');
  });

  it('the supervisor sees "Cash at site" and no accounting words', async () => {
    common('supervisor', {});
    const { container } = renderApp('/site-cash');
    // The one site is chosen for the user.
    expect(await screen.findByText('Cash at site')).toBeTruthy();
    expect(screen.queryByText(/not assigned to a site/)).toBeNull();
    expect(container.textContent).not.toMatch(/imprest|\bDr\b|\bCr\b/i);
  });

  it('the supervisor reads an entry without Dr/Cr', async () => {
    common('supervisor', {});
    const { container } = renderApp(`/site-cash/${ENTRY_ID}`);
    const amount = await screen.findByText('From the site’s cash');
    expect(within(amount.closest('div')!.parentElement!).queryByText(/Dr /)).toBeNull();
    expect(container.textContent).not.toMatch(/imprest|\bDr\b|\bCr\b/i);
  });
});
