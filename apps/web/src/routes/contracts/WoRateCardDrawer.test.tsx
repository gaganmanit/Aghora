import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { ME_KEY } from '../../auth';
import { newId, PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, testQueryClient } from '../../test-utils';
import { todayIst } from '../../workflow';
import { WoForm } from './WoForm';

/** Pass 11, 3.3: a contractor with no rate card gets one from the work order form. Names are fictional. */
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ to, children, ...props }: { to: string; children: import('react').ReactNode }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const owner = user('owner');
const fresh = { id: newId(), name: 'Shyam Masonry Labour (fictional)', active: true, model: 'labour_only', defaultRetentionBps: 500, tdsSection: null };
const ram = { id: newId(), name: 'Ram Lal Civil Labour (fictional)', active: true, model: 'labour_only', defaultRetentionBps: 500, tdsSection: null };
const line = (cardId: string, n: number) => ({ id: newId(), rateCardId: cardId, lineNo: n, description: `Fictional work ${n}`, uom: 'cum', measureType: 'volume', ratePaise: 10_000 * n, gstBps: 0, sac: null, normId: null, active: true });
const sourceId = newId();
const source = { id: sourceId, contractorId: ram.id, contractorName: ram.name, title: 'Villa rates (fictional)', validFrom: todayIst(), notes: null, active: true, items: [line(sourceId, 1), line(sourceId, 2)] };
const copyId = newId();
const copied = { ...source, id: copyId, contractorId: fresh.id, contractorName: fresh.name, title: 'Villa rates (fictional) (copy)', items: [line(copyId, 1), line(copyId, 2)] };

let cards: unknown[];
let copyBody: Record<string, unknown> | undefined;
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  cards = [source];
  copyBody = undefined;
  server.use(
    http.get('/api/me', () => HttpResponse.json(owner)),
    http.get('/api/contractors', () => HttpResponse.json([fresh, ram])),
    http.get('/api/rate-cards', () => HttpResponse.json(cards)),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/norms', () => HttpResponse.json([])),
    http.get('/api/contractors/:id', () => HttpResponse.json({})),
    http.post(`/api/rate-cards/${sourceId}/copy`, async ({ request }) => {
      copyBody = (await request.json()) as Record<string, unknown>;
      cards = [copied, source];
      return HttpResponse.json(copied, { status: 201 });
    }),
  );
});

it("a new card from the order form keeps the order's lines", async () => {
  const qc = testQueryClient();
  qc.setQueryData(ME_KEY, owner);
  render(
    <QueryClientProvider client={qc}>
      <WoForm contractorId={fresh.id} onSaved={vi.fn()} onCancel={vi.fn()} />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText('Title'), { target: { value: 'Fictional ground floor masonry' } });
  fireEvent.change(screen.getByLabelText('Scope of work'), { target: { value: 'Brickwork of the ground floor walls' } });
  expect(screen.getByText('This contractor has no rate card yet.')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Make one now' }));
  const drawer = await screen.findByRole('dialog');
  await userEvent.click(within(drawer).getByRole('tab', { name: 'Copy from another contractor' }));
  const pick = within(drawer).getByLabelText('Card to copy');
  await waitFor(() => expect(pick.querySelectorAll('option')).toHaveLength(2));
  await userEvent.selectOptions(pick, sourceId);
  expectEachMessageOnce(document.body);
  await userEvent.click(within(drawer).getByRole('button', { name: 'Copy the card' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(copyBody).toMatchObject({ contractorId: fresh.id, name: null });
  expect(typeof copyBody?.requestId).toBe('string');
  // The new card is chosen, and what was typed on the order stays.
  await waitFor(() => expect(screen.getByLabelText('Rate card')).toHaveProperty('value', copyId));
  expect(screen.getByLabelText('Title')).toHaveProperty('value', 'Fictional ground floor masonry');
  expect(screen.getByLabelText('Scope of work')).toHaveProperty('value', 'Brickwork of the ground floor walls');
  expect(screen.queryByText('This contractor has no rate card yet.')).toBeNull();
});
