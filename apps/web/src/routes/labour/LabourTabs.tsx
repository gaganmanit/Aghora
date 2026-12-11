import { CalendarCheck, FileSpreadsheet, Scale } from 'lucide-react';
import { useMe } from '../../auth';
import { TabLinks } from '../../components/ui';
import { LABOUR_PATH } from './types';

/** Attendance / Wage sheets / Balances. Supervisors have attendance only, so they get no tab strip. */
export function LabourTabs({ className }: { className?: string }) {
  const me = useMe().data;
  if (!me || me.role === 'supervisor') return null;
  return (
    <TabLinks
      label="Labour"
      className={className}
      links={[
        { to: LABOUR_PATH, label: 'Attendance', icon: CalendarCheck, exact: true },
        { to: '/labour/wage-sheets', label: 'Wage sheets', icon: FileSpreadsheet },
        { to: '/labour/balances', label: 'Balances', icon: Scale },
      ]}
    />
  );
}
