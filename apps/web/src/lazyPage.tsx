import { lazy, Suspense, type ComponentType } from 'react';

/**
 * Review (Pass 9): route-level code splitting. A page is loaded the first time it is opened, so the
 * app's entry script stays well under the service worker's 2 MiB precache limit. Every chunk is
 * still precached by the service worker (vite.config.ts globPatterns), so pages open offline too.
 *
 * `lazyPage(() => import('./routes/x/XPage'), 'XPage')` keeps the export's props type.
 */
export function lazyPage<M extends Record<string, unknown>, K extends keyof M & string>(load: () => Promise<M>, name: K): M[K] {
  const Lazy = lazy(async () => ({ default: (await load())[name] as ComponentType<Record<string, unknown>> }));
  function LazyPage(props: Record<string, unknown>) {
    return (
      <Suspense fallback={<div aria-busy="true" className="min-h-[40vh]" />}>
        <Lazy {...props} />
      </Suspense>
    );
  }
  LazyPage.displayName = `Lazy(${name})`;
  return LazyPage as unknown as M[K];
}
