import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import '@fontsource-variable/inter';
import './index.css';
import { toast } from './components/ui/Toast';
import { makeRouter } from './router';

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });
const router = makeRouter(queryClient);

const updateAvailable = () => toast.info('Update ready', 'Save your work, then close all ERP tabs and reopen the app.');
registerSW({
  immediate: true,
  onNeedRefresh: updateAvailable,
  onNeedReload: updateAvailable,
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
