import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { user } from '../../test-fixtures';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { PartiesTab } from './PartiesTab';

/** Pass 11, 1.7: parties in by a checked list, and out as a CSV. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const HEADER = 'type,name,gstin,pan,phone,state_code,address,credit_days,msme_type';
const rows = Array.from({ length: 20 }, (_, i) => ({ row: i + 1, name: `Fictional Vendor ${i + 1}`, label: 'vendor', status: 'new' }));
rows[6] = { ...rows[6]!, status: 'error', message: 'GSTIN 23ABCDE1234F1Q: Invalid GSTIN. A GSTIN has 15 characters, like 23ABCDE1234F1Z5.' } as (typeof rows)[number];

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(user('accountant'))),
    http.get('/api/parties', () => HttpResponse.json([])),
  );
});

describe('party import', () => {
  it('Check the list, then Add 19', async () => {
    let previews = 0;
    let imported: { csv: string; requestId: string } | undefined;
    server.use(
      http.post('/api/parties/import/preview', async ({ request }) => {
        previews += 1;
        const { csv } = (await request.json()) as { csv: string };
        // The list again without the bad row: 19 new.
        return HttpResponse.json({ rows: csv.includes('1Q') ? rows : rows.filter((r) => r.row !== 7).map((r, i) => ({ ...r, row: i + 1 })) });
      }),
      http.post('/api/parties/import', async ({ request }) => {
        imported = (await request.json()) as { csv: string; requestId: string };
        return HttpResponse.json({ rows: [], added: 19, skipped: 0 }, { status: 201 });
      }),
    );
    renderWithQuery(<PartiesTab />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add from a list' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add parties from a list' });
    expect(within(dialog).getByText(/Bank details are not taken from a list/)).toBeTruthy();
    const list = [HEADER, ...rows.map((r) => (r.row === 7 ? `vendor,${r.name},23ABCDE1234F1Q,,,,,,` : `vendor,${r.name},,,,,,,`))].join('\n');
    await userEvent.click(within(dialog).getByLabelText('Paste the list'));
    await userEvent.paste(list);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Check the list' }));
    const table = await within(dialog).findByRole('table', { name: 'Rows of the list' });
    expect(within(table).getAllByText('New')).toHaveLength(19);
    expect(within(table).getByText(/GSTIN 23ABCDE1234F1Q/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /^Add \d+ part/ })).toBeNull();
    expectEachMessageOnce(dialog);
    // Take row 7 out and check again.
    const box = within(dialog).getByLabelText('Paste the list');
    await userEvent.clear(box);
    await userEvent.click(box);
    await userEvent.paste(list.split('\n').filter((l) => !l.includes('1Q')).join('\n'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Check the list' }));
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Add 19 parties' }));
    await waitFor(() => expect(imported?.requestId).toMatch(/^[0-9a-f-]{36}$/));
    expect(previews).toBe(2);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('the accountant can download the list', async () => {
    renderWithQuery(<PartiesTab />);
    expect(await screen.findByRole('button', { name: 'Download CSV' })).toBeTruthy();
  });

  it('a manager is not offered the download', async () => {
    server.use(http.get('/api/me', () => HttpResponse.json(user('manager'))));
    renderWithQuery(<PartiesTab />);
    await screen.findByRole('button', { name: 'Add from a list' });
    expect(screen.queryByRole('button', { name: 'Download CSV' })).toBeNull();
  });
});
