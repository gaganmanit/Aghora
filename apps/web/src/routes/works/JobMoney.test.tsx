import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { JOB_MONEY_TEXT } from '@aghora/shared';
import { setTokens } from '../../api';
import { PROJECT } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import type { JobMoneyData, JobMoneyLine } from './JobMoney';
import { BOOKING_ID, PAINT_LINE, serveShell, TILE_LINE } from './worksFixtures';

/** Pass 12, 4.7: one job's money, by line and trade. Fictional names and rates. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const line = (over: Partial<JobMoneyLine>): JobMoneyLine => ({
  jobLineId: PAINT_LINE, lineNo: 1, description: 'Interior paint', unit: 'sqft', agreedQty: '1000.000', ratePaise: 2_800, quotedPaise: 2_800_000,
  measuredQty: '400.000', measuredPaise: 1_120_000, billedQty: '0.000', billedPaise: 0, ...over,
});
function money(withCost: boolean): JobMoneyData {
  const cost = (l: JobMoneyLine, costRatePaise: number | null, marginPaise: number | null) =>
    withCost ? { ...l, costRatePaise, marginPaise, marginNote: marginPaise === null ? JOB_MONEY_TEXT.cannotCheck : null } : l;
  return {
    bookingId: BOOKING_ID, bookingNo: 'BK/26-27/00031', projectId: PROJECT.id, projectCode: PROJECT.code, projectName: PROJECT.name, clientName: 'Mrs A. Sharma (fictional)',
    soFar: true, soFarText: JOB_MONEY_TEXT.soFar, shared: false,
    trades: [
      { trade: 'painting', label: 'Painting', lines: [cost(line({}), 1_200, 1_600_000)], quotedPaise: 2_800_000, measuredPaise: 1_120_000, billedPaise: 0,
        labourPaise: 80_000, contractorPaise: 100_000, materialPaise: 85_000, costPaise: 265_000, marginSoFarPaise: -265_000, costNote: null },
      { trade: 'flooring_tiling', label: 'Flooring and tiling', quotedPaise: 3_300_000, measuredPaise: 0, billedPaise: 0,
        lines: [cost(line({ jobLineId: TILE_LINE, lineNo: 2, description: 'Floor tiles, laying only', agreedQty: '600.000', ratePaise: 4_500, quotedPaise: 2_700_000, measuredQty: '0.000', measuredPaise: 0 }), 3_000, 900_000),
          cost(line({ jobLineId: 'skirting', lineNo: 3, description: 'Tile skirting', unit: 'rft', agreedQty: '100.000', ratePaise: 6_000, quotedPaise: 600_000, measuredQty: '0.000', measuredPaise: 0 }), null, null)],
        labourPaise: 60_000, contractorPaise: 0, materialPaise: 200_000, costPaise: 260_000, marginSoFarPaise: -260_000, costNote: null },
    ],
    notAssignedPaise: 80_000, notAssignedNote: null, ledgerPaise: 605_000, booksText: `${JOB_MONEY_TEXT.matchesBooks} ₹6,050.00`,
    totals: { quotedPaise: 6_100_000, measuredPaise: 1_120_000, billedPaise: 0, costPaise: 605_000 },
  };
}

function serve(role: 'owner' | 'manager' | 'accountant') {
  serveShell(server, role);
  server.use(http.get(`/api/bookings/${BOOKING_ID}/money`, () => HttpResponse.json(money(role !== 'accountant'))));
}

describe("one job's money (Pass 12, 4.7)", () => {
  it('390 px: one column, one card per line', async () => {
    vi.stubGlobal('innerWidth', 390);
    serve('owner');
    const { container } = renderApp(`/jobs/${BOOKING_ID}/money`);
    const paint = await screen.findByRole('list', { name: 'Lines of Painting' });
    expect(within(paint).getAllByRole('listitem')).toHaveLength(1);
    const tiles = screen.getByRole('list', { name: 'Lines of Flooring and tiling' });
    const cards = within(tiles).getAllByRole('listitem');
    expect(cards).toHaveLength(2);
    expect(cards[1]!.textContent).toContain('Line 3: Tile skirting');
    expect(cards[1]!.textContent).toContain(`Estimated margin${JOB_MONEY_TEXT.cannotCheck}`);
    expect(within(paint).getByText('1,000 sq ft · ₹28,000.00')).toBeTruthy();
    // The phone cards never scroll sideways; the wide table is for a desktop.
    for (const list of [paint, tiles]) expect(list.innerHTML).not.toMatch(/min-w-\[/);
    expect(screen.getByRole('link', { name: 'Work order for this job' }).getAttribute('href')).toBe(`/jobs/${BOOKING_ID}/work-order`);
    expect(screen.getByRole('link', { name: 'Raise running bill' }).getAttribute('href')).toBe(`/bookings/${BOOKING_ID}/running-bill`);
    expect(screen.getByRole('link', { name: 'Final account' }).getAttribute('href')).toBe(`/bookings/${BOOKING_ID}`);
    expectEachMessageOnce(container);
  });

  it('the total says it matches the books', async () => {
    serve('manager');
    const { container } = renderApp(`/jobs/${BOOKING_ID}/money`);
    expect(await screen.findByText(`${JOB_MONEY_TEXT.matchesBooks} ₹6,050.00`)).toBeTruthy();
    expect(within(screen.getByLabelText('Cost of Painting')).getByText('₹2,650.00')).toBeTruthy();
    expect(within(screen.getByLabelText('Cost of Painting')).getByText(`Margin, ${JOB_MONEY_TEXT.soFar}`)).toBeTruthy();
    expect(screen.getAllByText('₹800.00').length).toBeGreaterThan(0);
    expectEachMessageOnce(container);
  });

  it('the accountant sees no estimated margin, and no Work order button', async () => {
    serve('accountant');
    renderApp(`/jobs/${BOOKING_ID}/money`);
    await screen.findByRole('list', { name: 'Lines of Painting' });
    expect(screen.queryByText('Estimated margin')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Work order for this job' })).toBeNull();
    expect(within(screen.getByLabelText('Cost of Painting')).getByText('₹2,650.00')).toBeTruthy();
  });

  it('the Job screen links to the money for the office only', async () => {
    serve('accountant');
    renderApp(`/jobs/${BOOKING_ID}`);
    expect((await screen.findByRole('link', { name: 'Money' })).getAttribute('href')).toBe(`/jobs/${BOOKING_ID}/money`);
  });
});
