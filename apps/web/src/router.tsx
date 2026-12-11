import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, createRoute, createRouter, Outlet, redirect } from '@tanstack/react-router';
import { getTokens } from './api';
import { isAuthError, meQuery } from './auth';
import { Layout } from './components/Layout';
import { NAV_ITEMS } from './nav';
import { DashboardPage } from './routes/dashboard';
import { LoginPage } from './routes/login';
import { MastersPage } from './routes/masters';
import { PlaceholderPage } from './routes/placeholder';
import { SettingsPage } from './routes/settings';
import { UsersPage } from './routes/users';

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({ component: Outlet });

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: () => {
    if (getTokens()) throw redirect({ to: '/' });
  },
  component: LoginPage,
});

/** Everything behind sign-in. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  beforeLoad: async ({ context }) => {
    if (!getTokens()) throw redirect({ to: '/login' });
    try {
      await context.queryClient.ensureQueryData(meQuery);
    } catch (e) {
      if (isAuthError(e) || !getTokens()) throw redirect({ to: '/login' });
      // Offline or server trouble: let the layout show its retry state.
    }
  },
  component: Layout,
});

const dashboardRoute = createRoute({ getParentRoute: () => appRoute, path: '/', component: DashboardPage });

const SCREENS: Record<string, () => React.JSX.Element> = {
  '/masters': MastersPage,
  '/users': UsersPage,
  '/settings': SettingsPage,
};

const sectionRoutes = NAV_ITEMS.map((item) =>
  createRoute({
    getParentRoute: () => appRoute,
    path: item.path,
    beforeLoad: ({ context }) => {
      const me = context.queryClient.getQueryData(meQuery.queryKey);
      if (me && !item.allowed(me.role)) throw redirect({ to: '/' });
    },
    component: SCREENS[item.path] ?? (() => <PlaceholderPage title={item.label} />),
  }),
);

const routeTree = rootRoute.addChildren([loginRoute, appRoute.addChildren([dashboardRoute, ...sectionRoutes])]);

export function makeRouter(queryClient: QueryClient) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: 'intent' });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}
