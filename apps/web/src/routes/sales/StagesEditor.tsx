import { bpsPct, formatINR, splitByStages, stagesTotalBps, type PaymentStage } from '@aghora/shared';
import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { PercentInput } from '../../components/PercentInput';
import { Button, cn, IconButton, Input } from '../../components/ui';

export interface StageDraft extends PaymentStage {
  key: number;
}
let nextKey = 1;
export const toDrafts = (stages: readonly PaymentStage[]): StageDraft[] => stages.map((s) => ({ ...s, key: nextKey++ }));
export const fromDrafts = (stages: readonly StageDraft[]): PaymentStage[] => stages.map((s) => ({ name: s.name.trim(), bps: s.bps }));

/** The problem with a schedule, or null when it can be saved. */
export function stagesProblem(stages: readonly StageDraft[]): string | null {
  if (stages.length === 0) return 'Add at least one stage';
  if (stages.some((s) => !s.name.trim())) return 'Name every stage';
  if (stages.some((s) => !Number.isFinite(s.bps) || s.bps <= 0)) return 'Give every stage a share above 0%';
  const total = stagesTotalBps(stages);
  if (total !== 10_000) return `Stages must total 100% (now ${bpsPct(total)})`;
  return null;
}

/**
 * Construction-linked payment stages: name and share per row, reorderable, with a running
 * total that must reach 100%. With `amountPaise`, each stage shows what it comes to.
 */
export function StagesEditor({
  value,
  onChange,
  amountPaise,
  defaults,
  showError,
}: {
  value: StageDraft[];
  onChange: (v: StageDraft[]) => void;
  amountPaise?: number;
  defaults?: readonly PaymentStage[];
  showError?: boolean;
}) {
  const [touched, setTouched] = useState(false);
  const total = stagesTotalBps(value.filter((s) => Number.isFinite(s.bps)));
  const problem = stagesProblem(value);
  const parts = amountPaise && !problem ? splitByStages(amountPaise, value) : null;
  const set = (key: number, patch: Partial<StageDraft>) => {
    setTouched(true);
    onChange(value.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  };
  const move = (i: number, d: -1 | 1) => {
    const next = [...value];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  const pct = Math.min(100, total / 100);
  return (
    <div>
      <ol className="@container divide-y divide-slate-100 rounded-lg border border-slate-200">
        {value.map((s, i) => (
          <li key={s.key} className="grid grid-cols-[1.25rem_minmax(0,1fr)_5.5rem] items-center gap-2 px-3 py-2 @[38rem]:grid-cols-[1.5rem_minmax(0,1fr)_7rem_8rem_auto]">
            <span className="text-center text-label text-slate-400 tabular-nums">{i + 1}</span>
            <Input aria-label={`Stage ${i + 1} name`} value={s.name} maxLength={60} onChange={(e) => set(s.key, { name: e.target.value })} />
            <PercentInput aria-label={`Stage ${i + 1} share`} value={s.bps} invalid={!Number.isFinite(s.bps)} onChange={(v) => set(s.key, { bps: v ?? 0 })} />
            <span className="col-span-full flex items-center justify-between gap-2 @[38rem]:contents">
              <span className="text-right text-sm font-medium text-slate-700 tabular-nums">{parts ? formatINR(parts[i]!) : ''}</span>
              <span className="flex items-center">
                <IconButton icon={ArrowUp} size="sm" label={`Move stage ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)} />
                <IconButton icon={ArrowDown} size="sm" label={`Move stage ${i + 1} down`} disabled={i === value.length - 1} onClick={() => move(i, 1)} />
                <IconButton icon={Trash2} size="sm" label={`Remove stage ${i + 1}`} disabled={value.length <= 1} onClick={() => onChange(value.filter((x) => x.key !== s.key))} />
              </span>
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700" onClick={() => onChange([...value, { key: nextKey++, name: '', bps: Math.max(0, 10_000 - total) }])}>
          Add stage
        </Button>
        {defaults && (
          <Button variant="ghost" size="sm" icon={RotateCcw} onClick={() => onChange(toDrafts(defaults))}>
            Default stages
          </Button>
        )}
        <div className="ml-auto flex min-w-48 items-center gap-3">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
            <div className={cn('h-full rounded-full', total === 10_000 ? 'bg-emerald-500' : total > 10_000 ? 'bg-red-500' : 'bg-amber-500')} style={{ width: `${pct}%` }} />
          </div>
          <span role="status" className={cn('text-sm font-semibold tabular-nums', total === 10_000 ? 'text-emerald-700' : 'text-red-700')}>
            {bpsPct(total)} of 100%
          </span>
        </div>
      </div>
      {problem && (showError || touched) && (
        <p role="alert" className="mt-2 text-label font-medium text-red-700">
          {problem}
        </p>
      )}
    </div>
  );
}
