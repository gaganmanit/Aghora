import { Link } from '@tanstack/react-router';
import { useMe } from '../auth';
import { visibleNav } from '../nav';

export function DashboardPage() {
  const { data: me } = useMe();
  if (!me) return null;
  return (
    <div>
      <h1 className="text-2xl font-bold">Welcome, {me.name}</h1>
      <p className="mb-6 capitalize text-slate-700">Role: {me.role}</p>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {visibleNav(me.role).map((i) => (
          <li key={i.path}>
            <Link to={i.path} className="flex min-h-11 items-center rounded-lg border-2 border-slate-900 px-4 text-lg font-semibold hover:bg-slate-100">
              {i.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
