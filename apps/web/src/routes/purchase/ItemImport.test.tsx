import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

/** Pass 9, 1.10: add items from a list on the Items page. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
const CSV = 'code,name,category,uom,hsn,gst_pct\nFIC-GROUT,Fictional tile grout,material,kg,3824,18\nFIC-WPC2,Fictional Waterproofing Compound,material,kg,,18';

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/dashboard/design', () => HttpResponse.json({ userDesign: null, companyDefault: 'classic', effective: 'classic' })),
    http.get('/api/items', () => HttpResponse.json([])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json({ key: params.key, value: null })),
  );
});

describe('add items from a list', () => {
  it('previews each row, then adds the new ones and the duplicates ticked', async () => {
    let imported: Record<string, unknown> | undefined;
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.post('/api/items/import/preview', () =>
        HttpResponse.json({
          rows: [
            { row: 1, code: 'FIC-GROUT', name: 'Fictional tile grout', status: 'new' },
            { row: 2, code: 'FIC-WPC2', name: 'Fictional Waterproofing Compound', status: 'possible_duplicate', message: 'Fictional waterproofing compound (FIC-WPC) has nearly the same name.' },
          ],
        }),
      ),
      http.post('/api/items/import', async ({ request }) => {
        imported = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ added: 2 }, { status: 201 });
      }),
    );
    renderApp('/items');
    await userEvent.click(await screen.findByRole('button', { name: 'Add from a list' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add items from a list' });
    await userEvent.click(within(dialog).getByLabelText('Paste the list'));
    await userEvent.paste(CSV);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Check the list' }));
    const table = await within(dialog).findByRole('table', { name: 'Rows of the list' });
    expect(within(table).getByText('New')).toBeTruthy();
    expect(within(table).getByText('Fictional waterproofing compound (FIC-WPC) has nearly the same name.')).toBeTruthy();
    expectEachMessageOnce(dialog);
    await userEvent.click(within(table).getByRole('checkbox', { name: 'Add row 2 anyway' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add 2 items' }));
    await waitFor(() => expect(imported).toEqual({ csv: CSV, createAnyway: [2], requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('errors stop the import', async () => {
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('accountant'))),
      http.post('/api/items/import/preview', () =>
        HttpResponse.json({ rows: [{ row: 1, code: 'FIC-PAINT', name: 'Fictional primer', status: 'error', message: 'GST 7% is not one of the rates in Settings' }] }),
      ),
    );
    renderApp('/items');
    await userEvent.click(await screen.findByRole('button', { name: 'Add from a list' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add items from a list' });
    await userEvent.click(within(dialog).getByLabelText('Paste the list'));
    await userEvent.paste('code,name,category,uom,hsn,gst_pct\nFIC-PAINT,Fictional primer,consumable,litre,3209,7');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Check the list' }));
    expect(await within(dialog).findByText('GST 7% is not one of the rates in Settings')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /^Add \d+ item/ })).toBeNull();
    expect(within(dialog).getByText('Correct the rows marked as mistakes, then check the list again.')).toBeTruthy();
  });
});
