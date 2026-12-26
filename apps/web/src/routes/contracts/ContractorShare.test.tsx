import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp, renderWithQuery } from '../../test-utils';
import { RaShareButton } from './ContractorShare';
import { issuedOrder } from './test-wo';

vi.mock('./woPdf', () => ({
  buildWoPdf: () => ({ output: () => new Blob(['%PDF fictional'], { type: 'application/pdf' }) }),
  woPdfFilename: () => 'WO-26-27-00007.pdf',
}));

/** Pass 9, 3.3: the work order and the RA bill summary go to the contractor on WhatsApp. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

const accountant = user('accountant');
const wo = issuedOrder();
const TEXT = 'Work order WO/26-27/00007 from Aghora Buildcon\nSite: P001 Shivaji Nagar Villa\n1. Fictional brickwork 230 mm: 40 cum';

beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(accountant)),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/work-orders/:id/holds', () => HttpResponse.json([])),
    http.get('/api/work-orders/:id/quality-holds', () => HttpResponse.json({ failures: [] })),
    http.get(`/api/work-orders/${wo.id}`, () => HttpResponse.json(wo)),
    http.get(`/api/work-orders/${wo.id}/advance-payable`, () => HttpResponse.json({ agreedPaise: 5_000_000, paidPaise: 0, waitingPaise: 0, payNowPaise: 5_000_000 })),
  );
});

describe('send to the contractor', () => {
  it('the order goes without rates unless ticked', async () => {
    const asked: string[] = [];
    server.use(
      http.get(`/api/work-orders/${wo.id}/share-text`, ({ request }) => {
        asked.push(new URL(request.url).search);
        return HttpResponse.json({ phone: '9826012345', text: TEXT });
      }),
    );
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    if (!URL.createObjectURL) Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { container } = renderApp(`/work-orders/${wo.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Send to contractor on WhatsApp' }));
    const dialog = await screen.findByRole('dialog', { name: 'Send to contractor' });
    expect(within(dialog).getByRole('checkbox', { name: /Include rates/ })).toHaveProperty('checked', false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(1));
    expect(asked).toEqual(['']);
    expect(open).toHaveBeenCalledWith(`https://wa.me/919826012345?text=${encodeURIComponent(TEXT)}`, '_blank', 'noopener');
    expectEachMessageOnce(container);

    await userEvent.click(screen.getByRole('button', { name: 'Send to contractor on WhatsApp' }));
    const again = await screen.findByRole('dialog', { name: 'Send to contractor' });
    await userEvent.click(within(again).getByRole('checkbox', { name: /Include rates/ }));
    await userEvent.click(within(again).getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(asked).toEqual(['', '?rates=1']));
  });

  it('the bill summary opens WhatsApp with the contractor number', async () => {
    const raId = newId();
    const summary = 'RA bill RA/26-27/00003\nTDS 194C contractor (individual or HUF) (CA to confirm: Income-tax Act 2025 section 393 mapping): ₹120\nNet: ₹11,280\nTo be paid ₹11,280';
    server.use(http.get(`/api/ra-bills/${raId}/share-text`, () => HttpResponse.json({ phone: '9826012345', text: summary })));
    renderWithQuery(<RaShareButton raId={raId} />);
    const link = await screen.findByRole('link', { name: 'Send bill summary' });
    expect(link.getAttribute('href')).toBe(`https://wa.me/919826012345?text=${encodeURIComponent(summary)}`);
  });
});
