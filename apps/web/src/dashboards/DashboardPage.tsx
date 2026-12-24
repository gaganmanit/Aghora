import { can } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { Eye, MessageCircle } from 'lucide-react';
import { api } from '../api';
import { whatsappHref } from '../components/share';
import { useMe } from '../auth';
import { useSearchParam } from '../components/charts';
import { Button, buttonClass, Skeleton } from '../components/ui';
import { designQuery, useChooseDesign } from './DesignPicker';
import { designById, designForRole } from './registry';

/** A neutral placeholder while the user's design choice loads (one quick request). */
function DashboardSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading dashboard">
      <Skeleton className="h-4 w-48" />
      <Skeleton className="mt-2 h-8 w-72" />
      <div className="mt-7 grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-28 rounded-xl" />
        ))}
      </div>
    </div>
  );
}

/**
 * Pass 10, 4.9 (research U4): today's escalation summary on WhatsApp, from the dashboard header, the
 * same text and endpoint as on the Escalations page (a supervisor's text carries no amounts). It is
 * read ahead so the tap opens WhatsApp at once (a browser blocks a late window).
 */
function SummaryShareButton() {
  const summary = useQuery({ queryKey: ['escalations', 'summary-text'], queryFn: () => api<{ text: string }>('/api/alerts/summary-text'), staleTime: 60_000 });
  return (
    <div className="mb-3 flex justify-end">
      <Button
        size="sm"
        variant="secondary"
        disabled={!summary.data || summary.isFetching}
        title="Opens WhatsApp with today's summary. You choose who gets it and press Send."
        onClick={() => summary.data && window.open(whatsappHref(null, summary.data.text), '_blank', 'noopener')}
      >
        <MessageCircle className="size-4" aria-hidden="true" />
        Send today's summary on WhatsApp
      </Button>
    </div>
  );
}

/**
 * The home page: the dashboard design the user chose (or the company default). `?design=<id>`
 * previews another design without saving it, with a bar to keep it or go back.
 */
export function DashboardPage() {
  const preview = useSearchParam('design');
  const state = useQuery({ ...designQuery, retry: false });
  const choose = useChooseDesign();
  const navigate = useNavigate();
  const me = useMe().data;
  // The owner picks designs in Settings; everyone else in My account.
  const pickerPath: string = me && can(me.role, 'settings.write') ? '/settings' : '/account';
  // A failed lookup falls back to Classic rather than leaving the home page blank.
  if ((!preview && state.isPending) || !me) return <DashboardSkeleton />;
  // Pass 9, 4.8: the API's choice already suits the role; a preview link to a design the role
  // cannot use shows Classic.
  const design = preview ? designForRole(preview, me.role) : designById(state.data?.effective);
  const previewing = !!preview && state.data?.effective !== design.id;
  const Design = design.component;
  return (
    <>
      {previewing && (
        <div role="region" aria-label="Design preview" className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-3">
          <Eye className="size-4 shrink-0 text-blue-600" aria-hidden="true" />
          <p className="min-w-[14rem] flex-1 text-sm text-slate-700">
            Previewing <span className="font-semibold text-slate-900">{design.name}</span>
            {design.pass > 0 && <span className="text-slate-500"> · pass {design.pass}</span>}. Nothing is saved until you choose it.
          </p>
          <Link to={pickerPath} hash="dashboard-design" className={buttonClass({ size: 'sm', variant: 'ghost' })}>
            All designs
          </Link>
          <Button size="sm" loading={choose.isPending} onClick={() => choose.mutate(design.id, { onSuccess: () => void navigate({ to: '/' }) })}>
            Use this design
          </Button>
        </div>
      )}
      <SummaryShareButton />
      <Design key={design.id} />
    </>
  );
}
