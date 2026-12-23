import { ROLES, type DashboardRoleDefaults, type Role } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { ErrorBanner } from '../components/ErrorBanner';
import { Field, Select, toast } from '../components/ui';
import { useSettings } from '../masterData';
import { designById, designsFor } from './registry';
import { DESIGN_KEY, type DesignState } from './types';

/** The generic settings fields leave this key to `RoleDefaults`. */
export const ROLE_DEFAULT_DEFS = {
  'dashboard.role_defaults': {
    label: 'Dashboard by role',
    hint: 'Chosen in the Dashboard design section below',
    toDraft: (v: unknown) => JSON.stringify(v ?? {}),
    toValue: (d: unknown) => JSON.parse(String(d)) as unknown,
  },
} as const;

const ROLE_NAME: Record<Role, string> = { owner: 'Owner', manager: 'Manager', accountant: 'Accountant', supervisor: 'Supervisor' };

/**
 * Pass 9, 4.8 (research AN1, U4): the design each role starts on, for people who have not chosen
 * their own. Each role is offered only the designs it can use; "Company default" follows the
 * company design where the role may use it, else Classic. Saved at once (owner).
 */
export function RoleDefaults() {
  const qc = useQueryClient();
  const settings = useSettings();
  const stored = (settings.data?.get('dashboard.role_defaults') as DashboardRoleDefaults | undefined) ?? {};
  const save = useMutation({
    mutationFn: (v: { role: Role; designId: string | null }) => api<DesignState>('/api/dashboard/design/role-default', { method: 'PUT', body: v }),
    onSuccess: async (state, v) => {
      qc.setQueryData(DESIGN_KEY, state);
      await qc.invalidateQueries({ queryKey: ['settings'] });
      toast.success(v.designId ? `${ROLE_NAME[v.role]}s start on ${designById(v.designId).name}` : `${ROLE_NAME[v.role]}s follow the company default`);
    },
  });
  return (
    <section role="region" aria-labelledby="dashboard-by-role" className="mb-5 rounded-xl border border-slate-200 bg-slate-50/60 p-4">
      <h3 id="dashboard-by-role" className="text-sm font-semibold text-slate-900">
        Dashboard by role
      </h3>
      <p className="mt-0.5 text-label text-slate-500">What each role sees until a person chooses their own. A role is offered only the designs it can use.</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {ROLES.map((role) => (
          <Field key={role} label={ROLE_NAME[role]}>
            <Select
              value={stored[role] ?? ''}
              disabled={!settings.data || save.isPending}
              onChange={(e) => save.mutate({ role, designId: e.target.value || null })}
            >
              <option value="">Company default</option>
              {designsFor(role).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </Field>
        ))}
      </div>
      <div className="mt-3">
        <ErrorBanner error={save.error} />
      </div>
    </section>
  );
}
