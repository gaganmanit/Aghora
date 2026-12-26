import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { expectEachMessageOnce, renderApp } from '../../test-utils';
import { BOOKING_ID, serveShell } from './worksFixtures';

/** Pass 12, 1.6: the supervisor's Job screen. Fictional names; no money anywhere. */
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

describe('the Job screen (Pass 12, 1.6)', () => {
  it('each line shows done of agreed with its places', async () => {
    serveShell(server);
    const { container } = renderApp(`/jobs/${BOOKING_ID}`);
    const list = await screen.findByRole('list', { name: 'Lines of the job' });
    const cards = within(list).getAllByRole('listitem');
    expect(cards[0]!.textContent).toContain('Interior paint · 900 of 1,450 sq ft · Hall, Bedroom 1');
    expect(cards[1]!.textContent).toContain('Vitrified tiles, laying only · 0 of 400 sq ft');
    // 1.7: the daily reports' rough figure, apart from the measured one.
    expect(within(cards[0]!).getByText('About 300 sq ft from daily reports (not measured)')).toBeTruthy();
    expect(within(cards[1]!).queryByText(/from daily reports/)).toBeNull();
    expect(screen.getByText('Mrs A. Sharma (fictional)')).toBeTruthy();
    expect(screen.getByText('14 Kolar Road, Bhopal')).toBeTruthy();
    expect(screen.getByText('Extra coat on the balcony wall')).toBeTruthy();
    // No rupee anywhere on a supervisor's Job screen.
    expect(container.textContent).not.toContain('₹');
    expectEachMessageOnce(container);
  });

  it('Measure opens the sheet for this job', async () => {
    serveShell(server);
    const { container } = renderApp(`/jobs/${BOOKING_ID}`);
    const measure = await screen.findByRole('link', { name: 'Measure' });
    expect(measure.getAttribute('href')).toBe(`/jobs/${BOOKING_ID}/measure`);
    expect(screen.getByRole('link', { name: 'Attendance' }).getAttribute('href')).toContain('/labour?projectId=');
    expect(screen.getByRole('link', { name: 'Daily report' }).getAttribute('href')).toContain('/dpr/new?projectId=');
    await userEvent.click(measure);
    expect(await screen.findByRole('heading', { name: 'Measure the work' })).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('390 px: one column', async () => {
    vi.stubGlobal('innerWidth', 390);
    serveShell(server);
    const { container } = renderApp(`/jobs/${BOOKING_ID}`);
    const list = await screen.findByRole('list', { name: 'Lines of the job' });
    expect(list.querySelector('table')).toBeNull();
    expect(container.innerHTML).not.toMatch(/min-w-\[/);
    expect(list.className).not.toMatch(/grid-cols-[2-9]/);
    expectEachMessageOnce(container);
  });

  it('the jobs list shows lines measured, for every role, with no money', async () => {
    serveShell(server, 'accountant');
    const { container } = renderApp('/jobs');
    expect(await screen.findByText('1 of 2 lines measured')).toBeTruthy();
    expect(screen.getByRole('link', { name: /BK\/26-27\/00012/ }).getAttribute('href')).toBe(`/jobs/${BOOKING_ID}`);
    expect(container.textContent).not.toContain('₹');
    expectEachMessageOnce(container);
  });
});
