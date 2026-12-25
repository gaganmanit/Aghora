import { ERROR_MESSAGES } from '@aghora/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

// Pass 11, 3.5 (research L1): the office adds a gang in one go, each with a daily rate. Fictional names.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

function asUser(role: Parameters<typeof user>[0]) {
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/labourers/rate-to-set', () => HttpResponse.json([])),
  );
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

async function fillRow(n: number, name: string, rate: string) {
  await userEvent.type(screen.getByLabelText(`Name, row ${n}`), name);
  await userEvent.selectOptions(screen.getByLabelText(`Skill, row ${n}`), 'unskilled');
  await userEvent.type(screen.getByLabelText(`Daily rate (₹), row ${n}`), rate);
}

describe('A gang in one go (Pass 11, 3.5)', () => {
  it('fifteen rows at 390 px, no sideways scroll', async () => {
    vi.stubGlobal('innerWidth', 390);
    asUser('accountant');
    let sent: Record<string, any> | null = null;
    server.use(
      http.post('/api/labourers/gang', async ({ request }) => {
        sent = (await request.json()) as Record<string, any>;
        const rows = (sent.rows as unknown[]).map((_, i) => ({
          row: i + 1, label: `Worker ${i + 1} (fictional)`, status: 'new',
          ...(i === 0 ? { warning: ERROR_MESSAGES.LABOUR_BELOW_MINIMUM('unskilled', '₹450'), message: ERROR_MESSAGES.LABOUR_BELOW_MINIMUM('unskilled', '₹450') } : {}),
        }));
        return HttpResponse.json({ rows, added: rows.length, skipped: 0 }, { status: 201 });
      }),
    );
    const { container } = renderApp('/labour/gang');
    const list = await screen.findByRole('list', { name: 'Labourers in the gang' });
    // Five rows to start; ten more make fifteen.
    expect(within(list).getAllByRole('listitem')).toHaveLength(5);
    for (let i = 0; i < 10; i += 1) await userEvent.click(screen.getByRole('button', { name: 'Add a row' }));
    const cards = within(list).getAllByRole('listitem');
    expect(cards).toHaveLength(15);
    // Each row is a card with its own name, skill, phone and rate: no table, no fixed width.
    expect(list.querySelector('table')).toBeNull();
    expect(list.innerHTML).not.toMatch(/min-w-\[|w-\[\d{3,}px\]/);
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(Array.from({ length: 15 }, (_, i) => `Labourer ${i + 1}`));
    for (const n of [1, 15]) {
      for (const f of ['Name', 'Skill', 'Phone', 'Daily rate (₹)']) expect(within(cards[n - 1]!).getByLabelText(`${f}, row ${n}`)).toBeTruthy();
    }
    for (let n = 1; n <= 15; n += 1) await fillRow(n, `Worker ${n} (fictional)`, n === 1 ? '400' : '500');
    await userEvent.click(screen.getByRole('button', { name: 'Save 15 labourers' }));
    await waitFor(() => expect(sent).not.toBeNull());
    expect(sent!.rows).toHaveLength(15);
    expect(sent!.rows[0]).toEqual({ name: 'Worker 1 (fictional)', skill: 'unskilled', dailyRatePaise: 40_000 });
    expect(sent!.rows[14].dailyRatePaise).toBe(50_000);
    expect(typeof sent!.requestId).toBe('string');
    // The warning stays on screen with its labourer, once.
    const done = await screen.findByRole('status', { name: 'Gang saved' });
    expect(done.textContent).toContain('15 labourers added');
    expect(done.textContent).toContain(`Worker 1 (fictional): ${ERROR_MESSAGES.LABOUR_BELOW_MINIMUM('unskilled', '₹450')}`);
    expectEachMessageOnce(container);
    // Typing fifteen rows takes a while on a busy machine.
  }, 30_000);

  it('a row with a mistake shows it on that row, once', async () => {
    asUser('manager');
    server.use(
      http.post('/api/labourers/gang', () =>
        HttpResponse.json(
          { code: 'IMPORT_HAS_ERRORS', message: ERROR_MESSAGES.IMPORT_LIST_HAS_ERRORS, details: { rows: [{ row: 1, label: 'A (fictional)', status: 'new' }, { row: 2, label: 'B (fictional)', status: 'error', message: ERROR_MESSAGES.LABOUR_GANG_PHONE }] }, fields: { 'rows.2': [ERROR_MESSAGES.LABOUR_GANG_PHONE] } },
          { status: 422 },
        ),
      ),
    );
    const { container } = renderApp('/labour/gang');
    await screen.findByRole('list', { name: 'Labourers in the gang' });
    await fillRow(1, 'A (fictional)', '500');
    await fillRow(2, 'B (fictional)', '500');
    await userEvent.type(screen.getByLabelText('Phone, row 2'), '98260');
    await userEvent.click(screen.getByRole('button', { name: 'Save 2 labourers' }));
    const card = screen.getByRole('listitem', { name: 'Labourer 2' });
    expect((await within(card).findByRole('alert')).textContent).toBe(ERROR_MESSAGES.LABOUR_GANG_PHONE);
    expect(within(screen.getByRole('listitem', { name: 'Labourer 1' })).queryByRole('alert')).toBeNull();
    expectEachMessageOnce(container);
  });

  it('the balances page lists the rates to set', async () => {
    asUser('owner');
    const ramesh = { id: newId(), name: 'Ramesh (fictional)', skill: 'skilled', phone: null, createdAt: '2026-12-24T05:00:00.000Z' };
    server.use(
      http.get('/api/labourers/rate-to-set', () => HttpResponse.json([ramesh])),
      http.get('/api/parties', () => HttpResponse.json([])),
    );
    renderApp('/labour/balances');
    const card = await screen.findByRole('region', { name: 'Rates to set: 1' });
    expect(within(card).getByRole('button', { name: 'Set rate for Ramesh (fictional)' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Add a gang' })).toBeTruthy();
  });
});
