import { can } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Check, Eye, LayoutDashboard } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api';
import { useMe } from '../auth';
import { ErrorBanner } from '../components/ErrorBanner';
import { Badge, Button, buttonClass, cn, Skeleton, toast } from '../components/ui';
import { designById, designsFor, type DashboardDesign } from './registry';
import { RoleDefaults } from './RoleDefaults';
import { DESIGN_KEY, type DesignState } from './types';

export const designQuery = { queryKey: DESIGN_KEY, queryFn: () => api<DesignState>('/api/dashboard/design'), staleTime: 60_000 };

/** Saves the signed-in user's own design (null = follow the company default). */
export function useChooseDesign() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (designId: string | null) => api<DesignState>('/api/dashboard/design', { method: 'PUT', body: { designId } }),
    onSuccess: (state) => {
      qc.setQueryData(DESIGN_KEY, state);
      toast.success(state.userDesign ? `Your dashboard is now ${designById(state.userDesign).name}` : `Following the company default, ${designById(state.companyDefault).name}`);
    },
  });
}

function Thumbnail({ design }: { design: DashboardDesign }) {
  const [broken, setBroken] = useState(false);
  return (
    <div className="relative aspect-[16/10] overflow-hidden border-b border-slate-200 bg-slate-100">
      {broken ? (
        <div className="flex h-full items-center justify-center text-slate-400">
          <LayoutDashboard className="size-8" aria-hidden="true" />
        </div>
      ) : (
        <img src={design.thumbnail} alt={`${design.name} dashboard preview`} loading="lazy" onError={() => setBroken(true)} className="h-full w-full object-cover object-top" />
      )}
    </div>
  );
}

/**
 * The dashboard designs as cards: a screenshot, name, pass, description and the research it
 * came from. Everyone picks their own; with `company`, the owner can also set the default
 * that people who have not chosen see.
 */
export function DesignPicker({ company = false }: { company?: boolean }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const state = useQuery(designQuery);
  const choose = useChooseDesign();
  const canDefault = company && !!me && can(me.role, 'settings.write');
  const setDefault = useMutation({
    mutationFn: (designId: string) => api<DesignState>('/api/dashboard/design/default', { method: 'PUT', body: { designId } }),
    onSuccess: async (s) => {
      qc.setQueryData(DESIGN_KEY, s);
      toast.success(`${designById(s.companyDefault).name} is now the company default`);
      await qc.invalidateQueries({ queryKey: ['settings'] });
    },
  });
  const s = state.data;

  return (
    <div>
      <ErrorBanner error={state.error ?? choose.error ?? setDefault.error} />
      {s && (
        <p className="mb-3 text-sm text-slate-600">
          {s.userDesign ? (
            <>
              You chose <span className="font-medium text-slate-900">{designById(s.userDesign).name}</span>. The company default is {designById(s.companyDefault).name}.{' '}
              <button type="button" className="font-medium text-blue-600 hover:text-blue-700" disabled={choose.isPending} onClick={() => choose.mutate(null)}>
                Follow the company default
              </button>
            </>
          ) : designById(s.effective).id !== designById(s.companyDefault).id ? (
            <>
              You see <span className="font-medium text-slate-900">{designById(s.effective).name}</span>, the design for your role.
            </>
          ) : (
            <>
              You see the company default, <span className="font-medium text-slate-900">{designById(s.companyDefault).name}</span>.
            </>
          )}
        </p>
      )}
      {canDefault && <RoleDefaults />}
      <ul className="grid gap-4 sm:grid-cols-2">
        {/* Pass 9, 4.8: a person picks from the designs for their role (the owner: all). */}
        {designsFor(me?.role).map((d) => {
          const mine = !!s && designById(s.effective).id === d.id;
          const isDefault = !!s && designById(s.companyDefault).id === d.id;
          return (
            <li key={d.id} className={cn('flex flex-col overflow-hidden rounded-xl border bg-white shadow-card', mine ? 'border-blue-300 ring-1 ring-blue-300' : 'border-slate-200')} aria-label={`${d.name} design`}>
              <Thumbnail design={d} />
              <div className="flex flex-1 flex-col p-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h3 className="mr-1 text-sm font-semibold text-slate-900">{d.name}</h3>
                  <Badge tone="slate" size="sm">
                    {d.pass === 0 ? 'Original' : `Pass ${d.pass}`}
                  </Badge>
                  {mine && (
                    <Badge tone="blue" size="sm">
                      <Check className="size-3" aria-hidden="true" /> Your dashboard
                    </Badge>
                  )}
                  {isDefault && (
                    <Badge tone="violet" size="sm">
                      Company default
                    </Badge>
                  )}
                </div>
                <p className="mt-1.5 text-label leading-5 text-slate-600">{d.description}</p>
                <ul className="mt-2 space-y-0.5 text-label text-slate-500">
                  {d.highlights.map((h) => (
                    <li key={h} className="flex gap-1.5">
                      <span className="mt-[7px] size-1 shrink-0 rounded-full bg-slate-400" aria-hidden="true" />
                      {h}
                    </li>
                  ))}
                </ul>
                {d.sources && (
                  <p className="mt-2 truncate text-micro text-slate-400" title={d.sources}>
                    Research: <span className="font-mono">{d.sources}</span>
                  </p>
                )}
                <div className="mt-auto flex flex-wrap gap-2 pt-4">
                  {state.isPending ? (
                    <Skeleton className="h-9 w-32" />
                  ) : (
                    <Button size="sm" variant={mine ? 'secondary' : 'primary'} disabled={mine || choose.isPending} onClick={() => choose.mutate(d.id)}>
                      {mine ? 'In use' : 'Use this design'}
                    </Button>
                  )}
                  <Link to="/" search={{ design: d.id } as never} className={buttonClass({ size: 'sm', variant: 'ghost' })}>
                    <Eye className="size-4" aria-hidden="true" />
                    Preview
                  </Link>
                  {canDefault && !isDefault && s && (
                    <Button size="sm" variant="ghost" disabled={setDefault.isPending} onClick={() => setDefault.mutate(d.id)}>
                      Make company default
                    </Button>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
