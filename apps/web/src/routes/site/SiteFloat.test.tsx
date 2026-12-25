import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { todayIst } from '../../workflow';

// Pass 11, 3.7 (research R4, U11): the office gives a site its first cash; a spend past it says cash short.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

const today = todayIst();
const CASH = { id: newId(), code: '1110', systemKey: '1110', name: 'Cash in Hand', kind: 'asset', parentId: null, isGroup: false, controlPartyType: null, requiresProject: false, isCashBank: true, partyId: null, active: true };
const BANK = { ...CASH, id: newId(), code: '1120', systemKey: null, name: 'Fictional Bank current account' };
const IMPREST = { ...CASH, id: newId(), code: '1160', systemKey: '1160', name: 'Site Imprest', requiresProject: true };
const site = (extra: Record<string, unknown>) => ({ project: { id: PROJECT.id, code: PROJECT.code, name: PROJECT.name }, cashHeldPaise: 0, cashShortPaise: 0, floatGiven: false, heads: [], entries: [], ...extra });

function serve(role: 'accountant' | 'supervisor', siteCash: Record<string, unknown>) {
  const me = role === 'supervisor' ? { ...user('supervisor'), projectIds: [PROJECT.id] } : user(role);
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/accounts', () => HttpResponse.json([CASH, BANK, IMPREST])),
    http.get(`/api/projects/${PROJECT.id}/site-cash`, () => HttpResponse.json(site(siteCash))),
    http.get('/api/site-cash/counts', () => HttpResponse.json({ rows: [], spendsWaitingPaise: 0 })),
  );
}

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

describe('site float (Pass 11, 3.7)', () => {
  it('Give site float opens filled in', async () => {
    serve('accountant', {});
    let sent: Record<string, unknown> | null = null;
    server.use(
      http.post('/api/site-cash/float', async ({ request }) => {
        sent = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: newId(), type: 'contra', status: 'draft', narration: `Site float for ${PROJECT.code}` }, { status: 201 });
      }),
    );
    const { container } = renderApp('/site-cash');
    expect(await screen.findByText(ERROR_MESSAGES.SITE_NO_FLOAT)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Give site float' }));
    const dialog = await screen.findByRole('dialog', { name: 'Give site float' });
    // Filled in: the site, the office cash, ₹10,000 and today.
    expect(within(dialog).getByText(`${PROJECT.code} · ${PROJECT.name}`)).toBeTruthy();
    await waitFor(() => expect((within(dialog).getByLabelText(/^From/) as HTMLSelectElement).value).toBe(CASH.id));
    expect(within(dialog).queryByRole('option', { name: /Site Imprest/ })).toBeNull();
    expect((within(dialog).getByLabelText(/^Amount/) as HTMLInputElement).value).toBe('10000.00');
    expect((within(dialog).getByLabelText(/^Date/) as HTMLInputElement).value).toBe(today);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Draft the float voucher' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent).toMatchObject({ projectId: PROJECT.id, fromAccountId: CASH.id, amountPaise: 1_000_000, date: today });
    expect(sent!.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expectEachMessageOnce(container);
  });

  it('cash short shows once at 390 px', async () => {
    vi.stubGlobal('innerWidth', 390);
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(max-width: 767.98px)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    serve('supervisor', { cashShortPaise: 50_000, floatGiven: false });
    const { container } = renderApp('/site-cash');
    expect(await screen.findByText(ERROR_MESSAGES.SITE_CASH_SHORT('₹500'))).toBeTruthy();
    expect(screen.getAllByText(ERROR_MESSAGES.SITE_CASH_SHORT('₹500'))).toHaveLength(1);
    // A supervisor is told; only the office gives the float.
    expect(screen.queryByRole('button', { name: 'Give site float' })).toBeNull();
    expectEachMessageOnce(container);
  });
});
