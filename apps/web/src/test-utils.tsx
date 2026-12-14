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
