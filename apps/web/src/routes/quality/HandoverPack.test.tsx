import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setTokens } from '../../api';
import { newId, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp, renderWithQuery } from '../../test-utils';
import { OfficeWhatsAppSetting } from './OfficeWhatsAppSetting';

// Pass 9, 4.4 (research QA2): the client's handover pack: a print and a WhatsApp text.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => { server.resetHandlers(); vi.restoreAllMocks(); });
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

const id = newId();
const TEXT = 'Handover pack: HC/26-27/00001\nMain house, Shivaji Nagar Villa\nHanded over on 15 Feb 2027 to Mrs A. Sharma (fictional)\nDefect repair period till 14 Feb 2028 (defects repaired free)\nWarranties:\n- Waterproofing of the terrace, Fictional applicator, until 9 Jan 2032';
function pack(office: string | null) {
  return {
    text: office ? `${TEXT}\nTo report a defect, WhatsApp ${office} with a photo.` : TEXT,
    docNo: 'HC/26-27/00001', unit: 'Main house', projectName: 'Shivaji Nagar Villa', handoverDate: '2027-02-15', dlpEndsOn: '2028-02-14', receivedBy: 'Mrs A. Sharma (fictional)',
    warranties: [{ item: 'Waterproofing of the terrace', vendorName: 'Fictional applicator', endsOn: '2032-01-09' }],
    company: { name: 'Aghora Buildcon', address: 'Bhopal', gstin: null },
    officeWhatsapp: office,
  };
}
function serve(role: 'owner' | 'supervisor', office: string | null) {
  server.use(
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get(`/api/handovers/${id}/pack-text`, () => HttpResponse.json(pack(office))),
  );
}

describe('handover pack', () => {
  it('prints the pack and shares it on WhatsApp', async () => {
    serve('owner', '9876500099');
    const opened: string[] = [];
    vi.spyOn(window, 'open').mockImplementation((url) => { opened.push(String(url)); return null; });
    const { container } = renderApp(`/handover/${id}/pack`);
    const doc = await screen.findByRole('article', { name: 'Handover pack' });
    expect(doc.textContent).toContain('Defect repair period till 14 Feb 2028 (defects repaired free)');
    expect(doc.textContent).toContain('Waterproofing of the terrace');
    expect(doc.textContent).toContain('To report a defect, WhatsApp 9876500099 with a photo.');
    expect(doc.textContent).not.toContain('₹');
    await userEvent.click(screen.getByRole('button', { name: 'Share on WhatsApp' }));
    expect(opened[0]).toMatch(/^https:\/\/wa\.me\/\?text=/);
    expect(decodeURIComponent(opened[0]!)).toContain('Defect repair period till 14 Feb 2028 (defects repaired free)');
    expect(screen.getByRole('button', { name: 'Print' })).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('asks for the office number when it is not set', async () => {
    serve('owner', null);
    renderApp(`/handover/${id}/pack`);
    expect(await screen.findByText('Add the office WhatsApp number in Settings')).toBeTruthy();
    expect(screen.getByRole('article', { name: 'Handover pack' }).textContent).not.toContain('To report a defect');
  });

  it('the owner saves the office WhatsApp number', async () => {
    const puts: unknown[] = [];
    server.use(
      http.get('/api/me', () => HttpResponse.json(user('owner'))),
      http.get('/api/settings', () => HttpResponse.json([...SETTINGS, { key: 'company.office_whatsapp', value: null }])),
      http.put('/api/settings/company.office_whatsapp', async ({ request }) => { puts.push(await request.json()); return HttpResponse.json({ key: 'company.office_whatsapp', value: '9876500099' }); }),
    );
    renderWithQuery(<OfficeWhatsAppSetting />);
    await userEvent.type(await screen.findByLabelText(/Office WhatsApp number/), '98765 00099');
    await userEvent.click(screen.getByRole('button', { name: 'Save number' }));
    await waitFor(() => expect(puts).toEqual([{ value: '9876500099' }]));
  });
});
