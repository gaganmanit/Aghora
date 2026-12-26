import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setTokens, type SessionUser } from '../api';
import { PAGE_HELP } from '../help';
import { user } from '../test-fixtures';
import { expectEachMessageOnce, renderApp } from '../test-utils';

/** Pass 11, 4.12 (research AN3): "What is this?" on each screen, and the word list. */
const server = setupServer();
let me: SessionUser;
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(() => {
  localStorage.clear();
  setTokens({ accessToken: 't', refreshToken: 'r' });
  server.use(
    http.get('/api/me', () => HttpResponse.json(me)),
    http.get('/api/approvals/inbox', () => HttpResponse.json([])),
    http.get('/api/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/alerts/waiting-count', () => HttpResponse.json({ count: 0 })),
    http.get('/api/audit', () => HttpResponse.json({ rows: [], nextCursor: null })),
    http.get('/api/audit/people', () => HttpResponse.json({ people: [] })),
  );
});

describe('page help', () => {
  it('help opens and closes, and shows once', async () => {
    me = user('accountant');
    const { container } = renderApp('/audit');
    const button = await screen.findByRole('button', { name: 'What is this?' });
    expect(screen.getAllByRole('button', { name: 'What is this?' })).toHaveLength(1);
    expect(screen.queryByText(PAGE_HELP['/audit']!.what)).toBeNull();
    await userEvent.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(PAGE_HELP['/audit']!.what)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Next step: Approvals/ }).getAttribute('href')).toBe('/approvals');
    expectEachMessageOnce(container);
    await userEvent.click(button);
    expect(screen.queryByText(PAGE_HELP['/audit']!.what)).toBeNull();
  });

  it('a next step the role may not open is left out', async () => {
    me = user('accountant');
    server.use(http.get('/api/dpr', () => HttpResponse.json([])), http.get('/api/projects', () => HttpResponse.json([])));
    renderApp('/dpr');
    await userEvent.click(await screen.findByRole('button', { name: 'What is this?' }));
    expect(screen.getByText(PAGE_HELP['/dpr']!.what)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Next step/ })).toBeNull();
  });

  it('the word list explains each word', async () => {
    me = user('supervisor');
    renderApp('/help/words');
    expect(await screen.findByRole('heading', { name: 'Word list' })).toBeTruthy();
    expect(screen.getByText('Kharchi')).toBeTruthy();
    expect(screen.getByText('Civil labour contract')).toBeTruthy();
  });
});
