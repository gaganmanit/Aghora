import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { expectEachMessageOnce, renderWithQuery } from '../../test-utils';
import { AfterJobCard, type AfterJobRead, ClientReferrals } from './AfterJob';

/** Pass 13, 2.6 (research B4): the ask for a referral after the job, and leads sent. Fictional names. */
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

const TEXT = {
  en: 'Namaste Fictional Client B, thank you for choosing Aghora Buildcon for your house. If a friend needs building work, please pass on our number.',
  hi: 'नमस्ते Fictional Client B, अपने घर के लिए Aghora Buildcon को चुनने के लिए धन्यवाद।',
};
let read: AfterJobRead;
let dones = 0;
beforeEach(() => {
  setTokens({ accessToken: 't', refreshToken: 'r' });
  window.innerWidth = 390;
  dones = 0;
  read = { ask: { dueOn: '2027-01-02', due: true, doneAt: null, doneByName: null, skippedReason: null }, phone: '9876500002', text: TEXT.en, lang: 'en' };
  server.use(
    http.get('/api/bookings/b1/after-job', ({ request }) => {
      const lang = new URL(request.url).searchParams.get('lang');
      return HttpResponse.json(lang === 'hi' && read.ask && !read.ask.doneAt ? { ...read, text: TEXT.hi, lang: 'hi' } : read);
    }),
    http.post('/api/bookings/b1/after-job/done', () => {
      dones += 1;
      read = { ask: { ...read.ask!, doneAt: '2027-01-02T06:00:00.000Z', doneByName: 'Fictional Manager' } };
      return HttpResponse.json({ ok: true });
    }),
    http.get('/api/parties/c1/referrals', () => HttpResponse.json({ sent: 2, booked: 1, leads: [] })),
  );
});

describe('After the job (Pass 13, 2.6)', () => {
  it('at 390 px: thanks the client on WhatsApp in English or Hindi, then Done records who asked', async () => {
    const { container } = renderWithQuery(<AfterJobCard bookingId="b1" />);
    const link = await screen.findByRole('link', { name: 'Thank on WhatsApp' });
    expect(decodeURIComponent(link.getAttribute('href') ?? '')).toContain('please pass on our number');
    expect(link.getAttribute('href')).toContain('919876500002');
    await userEvent.click(screen.getByRole('radio', { name: 'हिंदी' }));
    await waitFor(() => expect(decodeURIComponent(screen.getByRole('link', { name: 'Thank on WhatsApp' }).getAttribute('href') ?? '')).toContain('धन्यवाद'));
    expectEachMessageOnce(container);
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(await screen.findByText('Asked on 2 Jan 2027 by Fictional Manager.')).toBeTruthy();
    expect(dones).toBe(1);
    expect(screen.queryByRole('link', { name: 'Thank on WhatsApp' })).toBeNull();
  });

  it('shows nothing for a skipped ask (the same client was asked within six months)', async () => {
    read = { ask: { dueOn: '2027-01-02', due: true, doneAt: null, doneByName: null, skippedReason: 'Asked on 10 Oct 2026 for BK/26-27/0003' } };
    const { container } = renderWithQuery(<AfterJobCard bookingId="b1" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(container.textContent).toBe('');
  });

  it('counts the leads a client sent: "Leads sent: 2 (1 booked)"', async () => {
    renderWithQuery(<ClientReferrals clientId="c1" />);
    expect(await screen.findByText('Leads sent: 2 (1 booked)')).toBeTruthy();
  });
});
