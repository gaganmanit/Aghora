import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { makeRouter } from './router';

export const testQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

/** Renders a component with a fresh query client (no router). */
export function renderWithQuery(ui: ReactNode) {
  return render(<QueryClientProvider client={testQueryClient()}>{ui}</QueryClientProvider>);
}

/** Renders the whole app at `path` (the session must be stored and /api/me answered). */
export function renderApp(path: string) {
  const qc = testQueryClient();
  const router = makeRouter(qc, createMemoryHistory({ initialEntries: [path] }));
  return render(
    <QueryClientProvider client={qc}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/**
 * Fails when a screen says the same thing twice: the text of every alert, status and
 * `.recovery` element of at least 20 characters must appear once. An element inside another
 * collected element with the same text counts once.
 */
export function expectEachMessageOnce(container: HTMLElement): void {
  const seen = new Map<string, Element>();
  for (const el of container.querySelectorAll('[role=alert], [role=status], .recovery')) {
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ');
    if (text.length < 20) continue;
    const first = seen.get(text);
    if (!first) {
      seen.set(text, el);
      continue;
    }
    if (first.contains(el) || el.contains(first)) continue;
    throw new Error(`This message is shown twice: "${text}"`);
  }
}

/**
 * `expectEachMessageOnce` over the whole page (dialogs included), leaving out toasts: they are
 * passing notices, and one test's toast can still be on screen in the next. For an `afterEach`
 * in a screen's recovery tests: whatever state a test ends in says each thing once.
 */
export function expectEachMessageOnceOnPage(): void {
  const page = document.body.cloneNode(true) as HTMLElement;
  page.querySelectorAll('div[aria-live="polite"].fixed').forEach((toasts) => toasts.remove());
  expectEachMessageOnce(page);
}

/**
 * Pass 13, 1.1: a fake IndexedDB for the phone's outbox: entries kept in memory for one test. Call
 * in `beforeEach`; the outbox code reads and writes it as it would the browser's database.
 */
export async function useFakeOutbox() {
  const { memoryStore, setOutboxStore } = await import('./offline/outbox');
  const store = memoryStore();
  setOutboxStore(store);
  return store;
}
