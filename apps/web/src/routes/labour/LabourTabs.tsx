import { Link } from '@tanstack/react-router';
import { useMe } from '../../auth';
import { LABOUR_PATH } from './types';

const base = 'flex min-h-11 items-center whitespace-nowrap px-4 text-base font-medium';

/** Attendance / Wage sheets / Balances. Supervisors have attendance only, so they get no tab strip. */
export function LabourTabs() {
  const me = useMe().data;
  if (!me || me.role === 'supervisor') return null;
  const props = { className: `${base} text-slate-600 hover:text-slate-900`, activeProps: { className: `${base} border-b-4 border-slate-900 text-slate-900` } };
  return (
    <nav aria-label="Labour" className="mb-4 flex gap-1 overflow-x-auto border-b border-slate-300">
      <Link to={LABOUR_PATH} activeOptions={{ exact: true }} {...props}>
        Attendance
      </Link>
      <Link to="/labour/wage-sheets" {...props}>
        Wage sheets
      </Link>
      <Link to="/labour/balances" {...props}>
        Balances
      </Link>
    </nav>
  );
}
