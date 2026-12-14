import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { ApiError } from '../api';
import { useMe } from '../auth';
import { visibleNav } from '../nav';
import { DocLoadError } from './DocLoadError';
import { DocPageSkeleton } from './ui';

// The router checks access on navigation. A payment check can discover a
// change while a page and its dialog are already open.
export function OfficeDetail({ section, record, children }: {
  section: '/bookings' | '/jv';
  record: QueryKey;
  children: ReactNode;
}) {
  const qc = useQueryClient();
  const { data: me, error } = useMe();
  const denied = !!me && (!me.active || !visibleNav(me.role).some(item => item.path === section))
    || error instanceof ApiError && [401, 403, 404].includes(error.status);
  useEffect(() => {
    if (denied) qc.removeQueries({ queryKey: record, exact: true });
  }, [qc, denied, record]);
  if (denied) return <DocLoadError error={new ApiError(403, 'OFFICE_ACCESS_CHANGED', 'Access to this record has changed.')} backTo="/" backLabel="Dashboard" />;
  return me ? children : <DocPageSkeleton />;
}
