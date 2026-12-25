import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../api';
import { expectEachMessageOnce, renderWithQuery } from '../test-utils';
import { CsvImportDialog } from './CsvImport';

/** Pass 11, 1.6: one dialog for every list: check, see the rows, then add under one request id. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const HEADER = ['code', 'name'] as const;
const LIST = 'code,name\nFIC-1,Fictional one\nFIC-2,Fictional two';

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

function open(onImported = vi.fn()) {
  renderWithQuery(
    <CsvImportDialog
      title="Add things from a list"
      header={HEADER}
      previewPath="/api/things/import/preview"
      importPath="/api/things/import"
      noun={['thing', 'things']}
      onImported={onImported}
      onClose={vi.fn()}
    />,
  );
  return screen.getByRole('dialog', { name: 'Add things from a list' });
}

async function check(dialog: HTMLElement, csv = LIST) {
  await userEvent.click(within(dialog).getByLabelText('Paste the list'));
  await userEvent.paste(csv);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Check the list' }));
}

describe('CsvImport', () => {
  it('row errors are listed by row number', async () => {
    server.use(
      http.post('/api/things/import/preview', () =>
        HttpResponse.json({
          rows: [
            { row: 1, label: 'FIC-1', status: 'new' },
            { row: 2, label: 'FIC-2', status: 'already_there', message: 'Already in the list' },
            { row: 5, label: 'FIC-5', status: 'error', message: 'Name: Required' },
          ],
        }),
      ),
    );
    const dialog = open();
    await check(dialog);
    const table = await within(dialog).findByRole('table', { name: 'Rows of the list' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[0]!.textContent)).toEqual(['1', '2', '5']);
    expect(within(rows[2]!).getByText('Name: Required')).toBeTruthy();
    expect(within(rows[1]!).getByText('Already there')).toBeTruthy();
    expect(within(dialog).getByText('Correct the rows marked as mistakes, then check the list again.')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /^Add \d/ })).toBeNull();
    expectEachMessageOnce(dialog);
  });

  it('the request id is kept after a refusal', async () => {
    const ids: string[] = [];
    let fail = true;
    const onImported = vi.fn();
    server.use(
      http.post('/api/things/import/preview', () => HttpResponse.json({ rows: [{ row: 1, label: 'FIC-1', status: 'new' }, { row: 2, label: 'FIC-2', status: 'possible_duplicate', message: 'FIC-9 has nearly the same name.' }] })),
      http.post('/api/things/import', async ({ request }) => {
        const body = (await request.json()) as { requestId: string; csv: string; createAnyway: number[] };
        ids.push(body.requestId);
        if (fail) {
          fail = false;
          return HttpResponse.json({ code: 'INTERNAL', message: 'Something went wrong on the server. Try again.' }, { status: 500 });
        }
        return HttpResponse.json({ rows: [], added: 2, skipped: 0 }, { status: 201 });
      }),
    );
    const dialog = open(onImported);
    await check(dialog);
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Add row 2 anyway' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add 2 things' }));
    expect(await within(dialog).findByText('Something went wrong on the server. Try again.')).toBeTruthy();
    expectEachMessageOnce(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add 2 things' }));
    await waitFor(() => expect(onImported).toHaveBeenCalledWith(expect.objectContaining({ added: 2 })));
    expect(ids).toHaveLength(2);
    expect(ids[0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[1]).toBe(ids[0]);
  });

  it('a list with mistakes found on adding shows its rows again', async () => {
    let previews = 0;
    server.use(
      http.post('/api/things/import/preview', () => {
        previews += 1;
        return HttpResponse.json({ rows: previews === 1 ? [{ row: 1, label: 'FIC-1', status: 'new' }] : [{ row: 1, label: 'FIC-1', status: 'error', message: 'An item with this code already exists' }] });
      }),
      http.post('/api/things/import', () =>
        HttpResponse.json({ code: 'IMPORT_HAS_ERRORS', message: 'Some rows of the list have mistakes. Correct them, then add the list again.' }, { status: 422 }),
      ),
    );
    const dialog = open();
    await check(dialog, 'code,name\nFIC-1,Fictional one');
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Add 1 thing' }));
    expect(await within(dialog).findByText('An item with this code already exists')).toBeTruthy();
    expect(within(dialog).getByText('Some rows of the list have mistakes. Correct them, then add the list again.')).toBeTruthy();
    expectEachMessageOnce(dialog);
  });
});
