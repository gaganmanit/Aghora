import { Link, Outlet, useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { logout } from '../api';
import { useHasSession, useMe } from '../auth';
import { visibleNav } from '../nav';

const linkBase = 'flex min-h-11 items-center rounded-lg px-3 text-base font-medium';
const linkIdle = 'text-slate-100 hover:bg-slate-800';
const linkActive = 'bg-white text-slate-900';

export function Layout() {
  const me = useMe();
  const hasSession = useHasSession();
  const navigate = useNavigate();

  // The session ended (refresh failed, signed out here or in another tab): back to login.
  useEffect(() => {
    if (!hasSession) void navigate({ to: '/login' });
  }, [hasSession, navigate]);

  if (!me.data) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-6 text-lg">
        {me.isError ? (
          <div className="text-center">
            <p className="mb-4">Could not load your account.</p>
            <button className="min-h-11 rounded-lg bg-slate-900 px-5 font-medium text-white" onClick={() => void me.refetch()}>
              Try again
            </button>
          </div>
        ) : (
          'Loading…'
        )}
      </div>
    );
  }

  const items = [{ label: 'Dashboard', path: '/' }, ...visibleNav(me.data.role)];
  const onLogout = () => void logout();

  return (
    <div className="min-h-dvh md:flex">
      <aside className="hidden w-60 shrink-0 flex-col bg-slate-900 p-3 text-white md:flex print:hidden">
        <div className="px-3 py-4 text-xl font-bold">Aghora Buildcon</div>
        <nav aria-label="Main" className="flex flex-1 flex-col gap-1">
          {items.map((i) => (
            <Link key={i.path} to={i.path} activeOptions={{ exact: i.path === '/' }}
              className={linkBase} inactiveProps={{ className: linkIdle }} activeProps={{ className: linkActive }}>
              {i.label}
            </Link>
          ))}
        </nav>
        <div className="border-t border-slate-700 px-3 pt-3 text-sm">
          <div className="font-medium">{me.data.name}</div>
          <div className="mb-2 capitalize text-slate-300">{me.data.role}</div>
          <Link to="/account" className="mb-2 flex min-h-11 items-center rounded-lg px-1 font-medium underline">
            My account
          </Link>
          <button onClick={onLogout} className="min-h-11 w-full rounded-lg border border-slate-500 font-medium hover:bg-slate-800">
            Sign out
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between bg-slate-900 px-4 py-2 text-white md:hidden print:hidden">
          <span className="text-lg font-bold">Aghora Buildcon</span>
          <Link to="/account" className="flex min-h-11 items-center px-2 font-medium underline">
            My account
          </Link>
          <button onClick={onLogout} className="min-h-11 rounded-lg border border-slate-500 px-4 font-medium">
            Sign out
          </button>
        </header>
        <main className="flex-1 p-4 pb-24 md:p-8 md:pb-8 print:p-0">
          <Outlet />
        </main>
      </div>

      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-10 flex overflow-x-auto border-t border-slate-700 bg-slate-900 pb-[env(safe-area-inset-bottom)] md:hidden print:hidden">
        {items.map((i) => (
          <Link key={i.path} to={i.path} activeOptions={{ exact: i.path === '/' }}
            className="flex min-h-14 min-w-20 flex-1 items-center justify-center px-2 text-center text-sm font-medium"
            inactiveProps={{ className: 'text-slate-100' }} activeProps={{ className: 'bg-white text-slate-900' }}>
            {i.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
