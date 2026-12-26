import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

// Pass 10, 4.1 (research Q2) and 4.2 (research J2): the handover form fills the defect repair
// months from the signed agreement, or the development floor, and says where they come from.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

type Default = { months: number; source: 'agreement' | 'development' | 'setting'; agreementNo: string | null; minimum: number | null };
function serve(d: Default, type: 'turnkey' | 'development' = 'turnkey') {
  const posts: unknown[] = [];
  server.use(
    http.get('/api/auth/sso/enabled', () => HttpResponse.json({ enabled: false })),
    http.get('/api/me', () => HttpResponse.json(user('manager'))),
    http.get('/api/settings', () => HttpResponse.json(SETTINGS)),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/projects', () => HttpResponse.json([{ ...PROJECT, type }])),
    http.get('/api/handovers/dlp-default', () => HttpResponse.json(d)),
    http.post('/api/handovers', async ({ request }) => {
      posts.push(await request.json());
      return HttpResponse.json({ code: 'DLP_SHORTER_REASON', message: 'The signed agreement AGR-7 promises 12 months of defect repair. Say why this handover gives fewer, in 5 to 300 characters.' }, { status: 422 });
    }),
  );
  return posts;
}

describe('defect repair months on the handover form', () => {
  it('form shows From agreement', async () => {
    serve({ months: 12, source: 'agreement', agreementNo: 'AGR-7', minimum: null });
    const { container } = renderApp('/handover/new');
    await userEvent.type(await screen.findByLabelText('Unit'), 'Main house');
    expect(await screen.findByText('From agreement AGR-7')).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText(/Defect repair period/) as HTMLInputElement).value).toBe('12'));
    const months = screen.getByLabelText(/Defect repair period/);
    await userEvent.clear(months);
    await userEvent.type(months, '6');
    expect(await screen.findByLabelText(/Why fewer months/)).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/Keys received by/), 'Mrs A. Sharma (fictional)');
    await userEvent.click(screen.getByRole('button', { name: 'Save handover' }));
    expect(await screen.findByText(/promises 12 months of defect repair/)).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('development shows the RERA floor', async () => {
    serve({ months: 60, source: 'development', agreementNo: null, minimum: 60 }, 'development');
    renderApp('/handover/new');
    await userEvent.type(await screen.findByLabelText('Unit'), 'Flat 302');
    expect(await screen.findByText('RERA Act section 14(3). CA or lawyer to confirm which units it covers.')).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText(/Defect repair period/) as HTMLInputElement).value).toBe('60'));
  });
});
