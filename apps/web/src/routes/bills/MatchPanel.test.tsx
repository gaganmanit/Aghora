import { render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MatchPanel } from './MatchPanel';
import type { BillMatch, MatchLine } from './types';

const line = (changes: Partial<MatchLine> = {}): MatchLine => ({
  lineNo: 1, poLineId: 'po-line-a', description: 'Fictional aggregate material', unit: 'kg',
  orderedQty: '99999999999.999', receivedQty: '99999999999.999', billQty: '60000000000.289', billedTotalQty: '120000000000.580',
  poRatePaise: 38000, billRatePaise: 39500, poGstBps: 1800, billGstBps: 1200,
  status: 'qty_mismatch', qtyOk: false, rateOk: false, ...changes,
});
const match = (lines: MatchLine[]): BillMatch => ({ purchaseOrderId: 'po-a', poNo: 'PO/26-27/00017', tolerancePct: 0, status: 'qty_mismatch', unlinkedLines: 1, lines });
afterEach(() => vi.unstubAllGlobals());

it('separates exact totals across bills, current bill and each split line', () => {
  render(<MatchPanel match={match([line(), line({ lineNo: 2, billQty: '60000000000.290' })])} />);
  const table = screen.getByRole('table', { name: '3-way match' });
  expect(within(table).getByRole('columnheader', { name: 'Billed across bills' })).toBeTruthy();
  expect(within(table).getAllByText('120000000000.579 on this bill')).toHaveLength(2);
  expect(within(table).getAllByText('120000000000.58')).toHaveLength(2);
  expect(within(table).getByText('60000000000.289 on this line')).toBeTruthy();
  expect(within(table).getByText('60000000000.29 on this line')).toBeTruthy();
  expect(within(table).queryByText('60000000000.289 on this bill')).toBeNull();
  expect(screen.getByText(/Approving needs a reason/)).toBeTruthy();
});

it('sums only lines sharing a PO line and carries thousandths exactly across a whole unit', () => {
  render(<MatchPanel match={match([
    line({ billQty: '0.999', billedTotalQty: '2.001' }),
    line({ lineNo: 2, billQty: '0.002', billedTotalQty: '2.001' }),
    line({ lineNo: 3, poLineId: 'po-line-b', billQty: '0.125', billedTotalQty: '1.125' }),
  ])} />);
  const table = screen.getByRole('table', { name: '3-way match' });
  expect(within(table).getAllByText('1.001 on this bill')).toHaveLength(2);
  expect(within(table).getByText('0.125 on this bill')).toBeTruthy();
  expect(within(table).queryByText('1.126 on this bill')).toBeNull();
});

it('uses readable phone cards with all quantities, rates and GST differences', () => {
  vi.stubGlobal('matchMedia', vi.fn(query => ({
    matches: query === '(max-width: 767.98px)', media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })));
  render(<MatchPanel match={match([line(), line({ lineNo: 2, billQty: '60000000000.290' })])} />);
  expect(screen.queryByRole('table', { name: '3-way match' })).toBeNull();
  const first = screen.getByRole('article', { name: 'Match for bill line 1' });
  const second = screen.getByRole('article', { name: 'Match for bill line 2' });
  const value = (card: HTMLElement, label: string) => within(card).getByText(label).nextElementSibling?.textContent;
  expect(value(first, 'On this bill')).toBe('120000000000.579');
  expect(value(second, 'On this bill')).toBe('120000000000.579');
  expect(value(first, 'On this line')).toBe('60000000000.289');
  expect(value(second, 'On this line')).toBe('60000000000.29');
  expect(value(first, 'Billed across bills')).toBe('120000000000.58');
  expect(value(first, 'Ordered')).toBe('99999999999.999');
  expect(value(first, 'Accepted at site')).toBe('99999999999.999');
  expect(value(first, 'PO rate')).toBe('₹380.00');
  expect(value(first, 'Bill rate')).toBe('₹395.00');
  expect(value(first, 'PO GST')).toBe('18%');
  expect(value(first, 'Bill GST')).toBe('12%');
  expect(within(first).getByText('Qty mismatch')).toBeTruthy();
  expect(screen.getByText(/1 other line not on the order/)).toBeTruthy();
});

it.each(['desktop', 'phone'])('labels the cancelled-bill comparison on %s without presenting it as live totals', device => {
  if (device === 'phone') vi.stubGlobal('matchMedia', vi.fn(query => ({
    matches: query === '(max-width: 767.98px)', media: query, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  })));
  render(<MatchPanel match={match([line()])} status="cancelled" />);
  expect(screen.getByText('Including this cancelled bill')).toBeTruthy();
  expect(screen.getByText(/This cancelled bill is excluded from live totals/)).toBeTruthy();
  expect(screen.getByText('120000000000.58')).toBeTruthy();
  expect(screen.queryByText('Billed across bills')).toBeNull();
  expect(screen.queryByText(/Approving needs a reason/)).toBeNull();
});

it('does not ask for approval on a posted mismatch', () => {
  render(<MatchPanel match={match([line()])} status="posted" />);
  expect(screen.getByText('Billed across bills')).toBeTruthy();
  expect(screen.queryByText(/Approving needs a reason/)).toBeNull();
});
