import { JV_APPROVAL_LABEL, type JvApprovalKind, type TrancheKind } from '@aghora/shared';
import { Check } from 'lucide-react';
import { MoneyInput } from '../../components/MoneyInput';
import { cn, Field, Input, Select } from '../../components/ui';
import { orNull } from '../sales/form';

export interface TrancheDraft {
  key: number;
  name: string;
  kind: TrancheKind;
  amountPaise: number | null;
  dueDate: string;
  requires: JvApprovalKind[];
}

let nextKey = 1;
export const trancheDraft = (over: Partial<TrancheDraft> = {}): TrancheDraft => ({ key: nextKey++, name: '', kind: 'advance', amountPaise: null, dueDate: '', requires: [], ...over });
export const trancheBody = (t: TrancheDraft) => ({ name: t.name.trim(), kind: t.kind, amountPaise: t.amountPaise ?? 0, dueDate: orNull(t.dueDate), requires: t.requires });

/** Payout gates offered on a tranche: the due-diligence and statutory approvals. */
const GATES: JvApprovalKind[] = ['title_search', 'land_records', 'encumbrance', 'demarcation', 'landowner_kyc', 'jv_agreement', 'diversion', 'tncp_layout', 'rera', 'building_permission'];

/** One tranche: name, deposit or advance, amount, due date and the approvals that must be signed off before it is paid. */
export function TrancheFields({ value, onChange, errors, idPrefix, kindLocked = false }: { value: TrancheDraft; onChange: (t: TrancheDraft) => void; errors: Record<string, string>; idPrefix: string; kindLocked?: boolean }) {
  const set = (p: Partial<TrancheDraft>) => onChange({ ...value, ...p });
  const toggle = (k: JvApprovalKind) => set({ requires: value.requires.includes(k) ? value.requires.filter((x) => x !== k) : [...value.requires, k] });
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Field label="Tranche" compact error={errors.name}>
          <Input value={value.name} maxLength={120} placeholder="e.g. On diversion order" onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <Field label="Kind" compact>
          <Select value={value.kind} disabled={kindLocked} onChange={(e) => set({ kind: e.target.value as TrancheKind })}>
            <option value="deposit">Refundable deposit</option>
            <option value="advance">Land advance</option>
          </Select>
        </Field>
        <Field label="Amount" compact error={errors.amountPaise}>
          <MoneyInput value={value.amountPaise} invalid={!!errors.amountPaise} onChange={(v) => set({ amountPaise: v })} />
        </Field>
        <Field label="Due by" compact error={errors.dueDate}>
          <Input type="date" value={value.dueDate} onChange={(e) => set({ dueDate: e.target.value })} />
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-label font-medium text-slate-500">Pay only after sign-off of</legend>
        <div className="flex flex-wrap gap-1.5">
          {GATES.map((k) => {
            const on = value.requires.includes(k);
            return (
              <button
                key={k}
                type="button"
                id={`${idPrefix}-${k}`}
                aria-pressed={on}
                onClick={() => toggle(k)}
                className={cn(
                  'inline-flex min-h-8 items-center gap-1 rounded-full px-2.5 text-label font-medium ring-1 transition-colors ring-inset md:min-h-7',
                  on ? 'bg-blue-50 text-blue-700 ring-blue-300' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50',
                )}
              >
                {on && <Check className="size-3" aria-hidden="true" strokeWidth={3} />}
                {JV_APPROVAL_LABEL[k]}
              </button>
            );
          })}
        </div>
      </fieldset>
    </div>
  );
}
