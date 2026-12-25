import { BookUser, CalendarCheck, FileSpreadsheet, ListChecks, Scale, Users } from 'lucide-react';
import { useMe } from '../../auth';
import { TabLinks } from '../../components/ui';
import { LABOUR_PATH } from './types';

/** Attendance / Tasks / Wage sheets / Balances / Register. Supervisors get attendance and tasks only. */
export function LabourTabs({ className }: { className?: string }) {
  const me = useMe().data;
  if (!me) return null;
  const office = me.role !== 'supervisor';
  return (
    <TabLinks
      label="Labour"
      className={className}
      links={[
        { to: LABOUR_PATH, label: 'Attendance', icon: CalendarCheck, exact: true },
        { to: '/labour/tasks', label: 'Tasks', icon: ListChecks },
        ...(office
          ? [
              { to: '/labour/wage-sheets', label: 'Wage sheets', icon: FileSpreadsheet },
              { to: '/labour/balances', label: 'Balances', icon: Scale },
              // Pass 10, 3.7: the register of wages and attendance per labourer.
              { to: '/labour/register', label: 'Register', icon: BookUser },
              // Pass 11, 3.5: several labourers in one go, each with a daily rate.
              { to: '/labour/gang', label: 'Add a gang', icon: Users },
            ]
          : []),
      ]}
    />
  );
}
