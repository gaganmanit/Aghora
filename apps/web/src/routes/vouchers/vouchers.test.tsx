import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ACCOUNTS, newId, PARTIES, PROJECT, user } from '../../test-fixtures';
import { renderApp, renderWithQuery } from '../../test-utils';
import type { VoucherDetail } from './types';
import { VoucherForm } from './VoucherForm';

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/accounts', () => HttpResponse.json(Object.values(ACCOUNTS))),
    http.get('/api/parties', () => HttpResponse.json(Object.values(PARTIES))),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
  );
});

/** Captures the body of POST /api/vouchers. */
function capturePost() {
  const posted: { body?: { type: string; lines: Array<Record<string, unknown>> } } = {};
  server.use(
    http.post('/api/vouchers', async ({ request }) => {
      posted.body = (await request.json()) as never;
      return HttpResponse.json({ id: newId(), lines: [] }, { status: 201 });
    }),
  );
  return posted;
}

describe('Payment form', () => {
  it('produces exactly one cash/bank credit line and one debit line to the party control account', async () => {
    const posted = capturePost();
    const onSaved = vi.fn();
    renderWithQuery(<VoucherForm type="payment" onSaved={onSaved} />);
    await userEvent.selectOptions(await screen.findByLabelText('Paid from'), ACCOUNTS.bank.id);
    await userEvent.selectOptions(screen.getByLabelText('Party'), PARTIES.vendor.id);
    await userEvent.type(screen.getByLabelText(/^Amount/), '1,500.50');
    await userEvent.type(screen.getByLabelText('Narration'), 'Cement advance');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const body = posted.body!;
    expect(body.type).toBe('payment');
    const cashIds = new Set([ACCOUNTS.cash.id, ACCOUNTS.bank.id]);
    const cashLines = body.lines.filter((l) => cashIds.has(l.accountId as string));
    expect(cashLines).toEqual([{ accountId: ACCOUNTS.bank.id, creditPaise: 150050 }]);
    expect(body.lines).toHaveLength(2);
    expect(body.lines).toContainEqual({ accountId: ACCOUNTS.creditors.id, partyId: PARTIES.vendor.id, debitPaise: 150050 });
  });

  it('posts a labour advance to Labour Advances when "Advance" is ticked', async () => {
    const posted = capturePost();
    renderWithQuery(<VoucherForm type="payment" onSaved={() => {}} />);
    await userEvent.selectOptions(await screen.findByLabelText('Paid from'), ACCOUNTS.cash.id);
    await userEvent.selectOptions(screen.getByLabelText('Party'), PARTIES.labour.id);
    await userEvent.click(screen.getByLabelText(/Advance/));
    await userEvent.type(screen.getByLabelText(/^Amount/), '500');
    await userEvent.type(screen.getByLabelText('Narration'), 'Advance to Ramesh');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(posted.body).toBeDefined());
    expect(posted.body!.lines[0]).toEqual({ accountId: ACCOUNTS.labourAdv.id, partyId: PARTIES.labour.id, debitPaise: 50000 });
  });

  it('requires a project for a project-cost expense and does not post without one', async () => {
    const posted = capturePost();
    renderWithQuery(<VoucherForm type="payment" onSaved={() => {}} />);
    await userEvent.selectOptions(await screen.findByLabelText('Paid from'), ACCOUNTS.cash.id);
    await userEvent.click(screen.getByLabelText(/An expense or other account/));
    await userEvent.selectOptions(screen.getByLabelText('Account'), ACCOUNTS.materials.id);
    await userEvent.type(screen.getByLabelText(/^Amount/), '200');
    await userEvent.type(screen.getByLabelText('Narration'), 'Sand');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(await screen.findByText('Materials needs a project')).toBeTruthy();
    expect(posted.body).toBeUndefined();

    await userEvent.selectOptions(screen.getByLabelText(/^Project/), PROJECT.id);
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(posted.body).toBeDefined());
    expect(posted.body).toMatchObject({ projectId: PROJECT.id });
    expect(posted.body!.lines[0]).toEqual({ accountId: ACCOUNTS.materials.id, projectId: PROJECT.id, debitPaise: 20000 });
  });
});

describe('Journal grid', () => {
  it('keeps Save disabled until the lines balance, then posts the lines', async () => {
    const posted = capturePost();
    renderWithQuery(<VoucherForm type="journal" onSaved={() => {}} />);
    await userEvent.type(await screen.findByLabelText('Narration'), 'Reclass');
    await userEvent.selectOptions(screen.getByLabelText('Line 1 account'), ACCOUNTS.office.id);
    await userEvent.type(screen.getByLabelText('Line 1 debit'), '100');
    await userEvent.selectOptions(screen.getByLabelText('Line 2 account'), ACCOUNTS.otherIncome.id);
    await userEvent.type(screen.getByLabelText('Line 2 credit'), '50');

    const save = screen.getByRole('button', { name: 'Save draft' });
    expect(save).toHaveProperty('disabled', true);
    expect(screen.getByText(/differ by ₹50\.00/)).toBeTruthy();
    await userEvent.click(save);
    expect(posted.body).toBeUndefined();

    await userEvent.clear(screen.getByLabelText('Line 2 credit'));
    await userEvent.type(screen.getByLabelText('Line 2 credit'), '100');
    expect(save).toHaveProperty('disabled', false);
    await userEvent.click(save);
    await waitFor(() => expect(posted.body).toBeDefined());
    expect(posted.body).toMatchObject({
      type: 'journal',
      lines: [
        { accountId: ACCOUNTS.office.id, debitPaise: 10000 },
        { accountId: ACCOUNTS.otherIncome.id, creditPaise: 10000 },
      ],
    });
  });

  it('counts only lines with an account; an amount on a line without one is an error and blocks Save', async () => {
    const posted = capturePost();
    renderWithQuery(<VoucherForm type="journal" onSaved={() => {}} />);
    await userEvent.type(await screen.findByLabelText('Narration'), 'Reclass');
    await userEvent.selectOptions(screen.getByLabelText('Line 1 account'), ACCOUNTS.office.id);
    await userEvent.type(screen.getByLabelText('Line 1 debit'), '100');
    await userEvent.selectOptions(screen.getByLabelText('Line 2 account'), ACCOUNTS.otherIncome.id);
    await userEvent.type(screen.getByLabelText('Line 2 credit'), '100');
    await userEvent.click(screen.getByRole('button', { name: 'Add line' }));
    await userEvent.type(screen.getByLabelText('Line 3 debit'), '40');

    expect(screen.getByText('Choose an account for this amount')).toBeTruthy();
    expect(screen.getByText('Total debit').nextElementSibling!.textContent).toBe('₹100.00');
    const save = screen.getByRole('button', { name: 'Save draft' });
    expect(save).toHaveProperty('disabled', true);
    await userEvent.click(save);
    expect(posted.body).toBeUndefined();

    await userEvent.clear(screen.getByLabelText('Line 3 debit'));
    expect(screen.queryByText('Choose an account for this amount')).toBeNull();
    expect(save).toHaveProperty('disabled', false);
  });

  it('offers no cash or bank accounts', async () => {
    renderWithQuery(<VoucherForm type="journal" onSaved={() => {}} />);
    const select = await screen.findByLabelText('Line 1 account');
    const values = Array.from((select as HTMLSelectElement).options).map((o) => o.value);
    expect(values).not.toContain(ACCOUNTS.cash.id);
    expect(values).not.toContain(ACCOUNTS.assets.id);
  });
});

describe('Voucher detail', () => {
  const me = user('accountant');
  const draft: VoucherDetail = {
    id: newId(),
    type: 'payment',
    date: '2026-12-10',
    narration: 'Cement',
    projectId: null,
    status: 'draft',
    docNo: null,
    journalEntryId: null,
    createdBy: me.id,
    createdAt: '2026-12-10T05:00:00Z',
    updatedAt: '2026-12-10T05:00:00Z',
    amountPaise: 100000,
    lines: [
      { accountId: ACCOUNTS.creditors.id, partyId: PARTIES.vendor.id, projectId: null, debitPaise: 100000, creditPaise: 0, narration: null },
      { accountId: ACCOUNTS.cash.id, partyId: null, projectId: null, debitPaise: 0, creditPaise: 100000, narration: null },
    ],
    attachments: [],
    history: [],
  };

  beforeEach(() => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(me)),
      http.get('/api/settings/:key', () => HttpResponse.json({ key: 'approval.owner_self_approve', value: true })),
      http.get(`/api/vouchers/${draft.id}`, () => HttpResponse.json(draft)),
    );
  });

  it('keeps both projects, line notes and cash party on a custom retention draft', async () => {
    const retention = { ...ACCOUNTS.creditors, id: newId(), code: '2150', systemKey: '2150', name: 'Retention Payable', controlPartyType: null };
    const closed = { ...PROJECT, id: newId(), code: 'FIN', status: 'closed' };
    const custom = {
      ...draft,
      lines: [
        { ...draft.lines[0]!, accountId: retention.id, partyId: PARTIES.contractor.id, projectId: closed.id, narration: 'Final release' },
        { ...draft.lines[1]!, projectId: PROJECT.id, partyId: PARTIES.vendor.id, narration: 'Paid from site' },
      ],
    };
    let patch: unknown;
    server.use(
      http.get('/api/accounts', () => HttpResponse.json([...Object.values(ACCOUNTS), retention])),
      http.get('/api/projects', () => HttpResponse.json([PROJECT, closed])),
      http.get('/api/parties', () => HttpResponse.json([{ ...PARTIES.vendor, active: false }, PARTIES.contractor])),
      http.patch(`/api/vouchers/${draft.id}`, async ({ request }) => {
        patch = await request.json();
        return HttpResponse.json(custom);
      }),
    );
    renderWithQuery(<VoucherForm type="payment" voucher={custom} onSaved={() => {}} />);
    expect(await screen.findByLabelText('Line 1 project')).toHaveProperty('value', closed.id);
    expect(screen.getByLabelText('Line 2 project')).toHaveProperty('value', PROJECT.id);
    expect(screen.getByLabelText('Line 2 party')).toHaveProperty('value', PARTIES.vendor.id);
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(patch).toMatchObject({ projectId: null, lines: [
      { accountId: retention.id, partyId: PARTIES.contractor.id, projectId: closed.id, debitPaise: 100000, narration: 'Final release' },
      { accountId: ACCOUNTS.cash.id, partyId: PARTIES.vendor.id, projectId: PROJECT.id, creditPaise: 100000, narration: 'Paid from site' },
    ] }));
  });

  it('explains ATTACHMENT_REQUIRED when submit is refused', async () => {
    server.use(
      http.post(`/api/vouchers/${draft.id}/submit`, () =>
        HttpResponse.json({ code: 'ATTACHMENT_REQUIRED', message: 'Attach the bill or receipt before submitting a payment voucher' }, { status: 422 }),
      ),
    );
    renderApp(`/vouchers/${draft.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Submit' }));
    expect(await screen.findByText('Attach the bill or receipt first.')).toBeTruthy();
    expect(screen.getByText('Add a photo or PDF', { selector: 'label.inline-flex' }).getAttribute('for')).toBe(`voucher-file-${draft.id}`);
  });

  it('offers a manager Verify from the voucher’s creator role (no inbox lookup) and names the actors', async () => {
    const manager = user('manager');
    const submitted: VoucherDetail = {
      ...draft,
      id: newId(),
      status: 'submitted',
      createdByName: 'Asha',
      createdByRole: 'accountant',
      history: [
        { action: 'submit', fromStatus: 'draft', toStatus: 'submitted', actorId: me.id, actorName: 'Asha', actorRole: 'accountant', comment: null, at: '2026-12-10T06:00:00Z' },
      ],
    };
    const inbox = vi.fn(() => HttpResponse.json([]));
    server.use(
      http.get('/api/me', () => HttpResponse.json(manager)),
      http.get('/api/approvals/inbox', inbox),
      http.get(`/api/vouchers/${submitted.id}`, () => HttpResponse.json(submitted)),
    );
    renderApp(`/vouchers/${submitted.id}`);
    expect(await screen.findByRole('button', { name: 'Verify' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.getByText(/· Asha \(accountant\)/)).toBeTruthy();
    expect(screen.getByText('Asha (accountant)')).toBeTruthy();
    // The app shell asks the inbox for its nav badge, but the inbox lists nothing here: Verify
    // comes from the voucher's creator role, not from an inbox lookup.
    await waitFor(() => expect(inbox).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Verify' })).toBeTruthy();
  });

  it('uploads a file with docType and docId before the file part', async () => {
    // jsdom's File cannot be streamed through Node's fetch, so the multipart body is inspected as FormData.
    let form: FormData | undefined;
    const realFetch = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/files')) {
        form = init?.body as FormData;
        return HttpResponse.json({ id: newId() }, { status: 201 });
      }
      return realFetch(input, init);
    });
    try {
      renderApp(`/vouchers/${draft.id}`);
      const input = await screen.findByLabelText('Add a photo or PDF', { selector: 'input' });
      expect(input.getAttribute('accept')).toBe('image/*,application/pdf');
      expect(input.getAttribute('capture')).toBe('environment');
      await userEvent.upload(input, new File(['%PDF-1.4'], 'bill.pdf', { type: 'application/pdf' }));
      await waitFor(() => expect(form).toBeDefined());
      expect([...form!.keys()]).toEqual(['docType', 'docId', 'file']);
      expect(form!.get('docType')).toBe('voucher');
      expect(form!.get('docId')).toBe(draft.id);
      expect((form!.get('file') as File).name).toBe('bill.pdf');
    } finally {
      spy.mockRestore();
    }
  });
});

describe('Contractor retention release', () => {
  // The system ledger can move if a different account already owns the usual display code.
  const retention = { ...ACCOUNTS.creditors, id: newId(), systemKey: '2150', code: '2198', name: 'Retention Payable', controlPartyType: null };
  const other = { ...PARTIES.contractor, id: newId(), name: 'Second contractor' };
  const gate = { heldPaise: 100_000, availablePaise: 60_000, blocked: false, reasons: [] };
  beforeEach(() => {
    server.use(
      http.get('/api/accounts', () => HttpResponse.json([...Object.values(ACCOUNTS), retention])),
      http.get('/api/parties', () => HttpResponse.json([...Object.values(PARTIES), other])),
      http.get('/api/dlp/retention-gate', () => HttpResponse.json(gate)),
    );
  });

  async function start() {
    renderWithQuery(<VoucherForm type="payment" onSaved={() => {}} />);
    await userEvent.selectOptions(await screen.findByLabelText('Paid from'), ACCOUNTS.cash.id);
    await userEvent.selectOptions(screen.getByLabelText('Party'), PARTIES.contractor.id);
    await userEvent.click(screen.getByLabelText('Release retention'));
  }

  it('distinguishes unassigned direct ledger entries from a contractor release', async () => {
    renderWithQuery(<VoucherForm type="payment" onSaved={() => {}} />);
    await userEvent.click(await screen.findByLabelText(/An expense or other account/));
    await userEvent.selectOptions(screen.getByLabelText('Account'), retention.id);
    expect(screen.getByText(/uses only unassigned retention/)).toBeTruthy();
    expect(screen.queryByLabelText('Retention check')).toBeNull();
  });

  it('can release against a completed project after the defect period', async () => {
    const posted = capturePost();
    server.use(http.get('/api/projects', () => HttpResponse.json([{ ...PROJECT, status: 'closed' }])));
    await start();
    await userEvent.selectOptions(screen.getByLabelText(/^Project/), PROJECT.id);
    expect(await screen.findByText('₹600.00')).toBeTruthy();
    expect(screen.getByRole('option', { name: /closed/i })).toHaveProperty('selected', true);
    await userEvent.type(screen.getByLabelText(/^Amount/), '450');
    await userEvent.type(screen.getByLabelText('Narration'), 'After handover');
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }));
    await waitFor(() => expect(posted.body?.lines[0]).toMatchObject({
      accountId: retention.id, partyId: PARTIES.contractor.id, projectId: PROJECT.id, debitPaise: 45000,
    }));
  });

  it('checks the project, displays what is available and saves the exact tagged ledger line', async () => {
    const posted = capturePost();
    await start();
    await userEvent.type(screen.getByLabelText(/^Amount/), '700');
    await userEvent.type(screen.getByLabelText('Narration'), 'Part release');
    const save = screen.getByRole('button', { name: 'Save draft' });
    await userEvent.click(save);
    expect(await screen.findByText('Retention Payable needs a project')).toBeTruthy();
    expect(posted.body).toBeUndefined();
    await userEvent.selectOptions(screen.getByLabelText(/^Project/), PROJECT.id);
    expect(await screen.findByText('Exceeds available retention')).toBeTruthy();
    expect(screen.getByText('₹1,000.00')).toBeTruthy();
    expect(screen.getByText('₹600.00')).toBeTruthy();
    await userEvent.clear(screen.getByLabelText(/^Amount/));
    await userEvent.type(screen.getByLabelText(/^Amount/), '300');
    expect(screen.queryByText('Exceeds available retention')).toBeNull();
    await userEvent.click(save);
    await waitFor(() => expect(posted.body).toBeDefined());
    expect(posted.body!.lines[0]).toEqual({ accountId: retention.id, partyId: PARTIES.contractor.id, projectId: PROJECT.id, debitPaise: 30000 });
  });

  it('refreshes the gate on date change and drops the release choice when the party changes', async () => {
    const queries: string[] = [];
    server.use(http.get('/api/dlp/retention-gate', ({ request }) => {
      const q = new URL(request.url).searchParams;
      queries.push([q.get('projectId'), q.get('contractorId'), q.get('asOf')].join('/'));
      return HttpResponse.json(q.get('asOf') === '2025-11-30'
        ? { ...gate, blocked: true, availablePaise: 0, reasons: ['One defect still needs review'] }
        : gate);
    }));
    await start();
    await userEvent.selectOptions(screen.getByLabelText(/^Project/), PROJECT.id);
    await screen.findByText('₹600.00');
    await userEvent.clear(screen.getByLabelText('Date'));
    await userEvent.type(screen.getByLabelText('Date'), '2025-11-30');
    expect(await screen.findByText('One defect still needs review')).toBeTruthy();
    expect(queries).toContain([PROJECT.id, PARTIES.contractor.id, '2025-11-30'].join('/'));
    expect(screen.queryByText('₹600.00')).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText('Party'), other.id);
    expect(screen.getByLabelText('Release retention')).toHaveProperty('checked', false);
    expect(screen.queryByText('One defect still needs review')).toBeNull();
    expect(screen.getByText(/Posts to 2110/)).toBeTruthy();
  });

  it('lets a failed preview be retried without losing the typed amount or saving anything', async () => {
    const posted = capturePost();
    server.use(http.get('/api/dlp/retention-gate', () => new HttpResponse(null, { status: 503 })));
    await start();
    await userEvent.type(screen.getByLabelText(/^Amount/), '250');
    await userEvent.selectOptions(screen.getByLabelText(/^Project/), PROJECT.id);
    const retry = await screen.findByRole('button', { name: 'Retry check' });
    server.use(http.get('/api/dlp/retention-gate', () => HttpResponse.json(gate)));
    await userEvent.click(retry);
    expect(await screen.findByText('₹600.00')).toBeTruthy();
    expect(screen.getByLabelText(/^Amount/)).toHaveProperty('value', '250.00');
    expect(posted.body).toBeUndefined();
  });
});

describe('Payment waiting for the party (M-1)', () => {
  it('says what is already waiting for the supplier', async () => {
    server.use(http.get(`/api/parties/${PARTIES.vendor.id}/payments-waiting`, () => HttpResponse.json({ waitingPaise: 3_400_000 })));
    renderWithQuery(<VoucherForm type="payment" onSaved={() => {}} />);
    await userEvent.selectOptions(await screen.findByLabelText('Party'), PARTIES.vendor.id);
    expect(await screen.findByText('₹34,000.00 is already waiting for approval for this party. Check it is not the same bill before you pay again.')).toBeTruthy();
  });
});
