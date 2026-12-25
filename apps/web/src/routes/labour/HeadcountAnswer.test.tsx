import { HEADCOUNT_NOTE } from '@aghora/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens } from '../../api';
import { PROJECT, SETTINGS, user } from '../../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../../test-utils';

// Pass 11, 3.6 (research L2): the headcount ticket leads here; the manager records the consultant's answer.
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
});

function serve(role: 'manager' | 'accountant', answer: unknown = null) {
  const view = { project: { id: PROJECT.id, code: 'P-1', name: 'Verma House (fictional)' }, watch: 10, reachedOn: '2026-12-09', reachedCount: 10, answer };
  server.use(
    http.get('/api/me', () => HttpResponse.json(user(role))),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/projects', () => HttpResponse.json([PROJECT])),
    http.get('/api/settings/:key', ({ params }) => HttpResponse.json(SETTINGS.find((s) => s.key === params.key) ?? { key: params.key, value: null })),
    http.get(`/api/projects/${PROJECT.id}/headcount`, () => HttpResponse.json(view)),
  );
}

describe('Headcount and registration (Pass 11, 3.6)', () => {
  it('the manager records the answer', async () => {
    serve('manager');
    let sent: unknown = null;
    server.use(
      http.post(`/api/projects/${PROJECT.id}/headcount-answer`, async ({ request }) => {
        sent = await request.json();
        serve('manager', { answer: 'Register within 60 days.', answeredOn: '2026-12-18', answeredBy: 'x', reachedOn: '2026-12-09' });
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    const { container } = renderApp(`/labour/headcount/${PROJECT.id}`);
    expect(await screen.findByText('10 workers on 9 Dec 2026, the first day this site reached 10.', { exact: false })).toBeTruthy();
    expect(screen.getByText(HEADCOUNT_NOTE)).toBeTruthy();
    await userEvent.type(screen.getByLabelText(/What the consultant said/), 'Register within 60 days.');
    await userEvent.clear(screen.getByLabelText(/Answered on/));
    await userEvent.type(screen.getByLabelText(/Answered on/), '2026-12-18');
    await userEvent.click(screen.getByRole('button', { name: 'Record the answer' }));
    await waitFor(() => expect(sent).toEqual({ answer: 'Register within 60 days.', answeredOn: '2026-12-18' }));
    expect(await screen.findByText(/Answered on/, { selector: 'p' })).toBeTruthy();
    expectEachMessageOnce(container);
  });

  it('the accountant sees it but does not answer', async () => {
    serve('accountant');
    renderApp(`/labour/headcount/${PROJECT.id}`);
    expect(await screen.findByText('The owner or the manager records the consultant’s answer.', { exact: false, normalizer: (t) => t.replace("'", '’') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Record the answer' })).toBeNull();
  });
});
