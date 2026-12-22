import { fyOf } from '@aghora/shared';
import { useMutation } from '@tanstack/react-query';
import { Download, Search } from 'lucide-react';
import { useState } from 'react';
import { apiDownload, ApiError } from '../../api';
import { Button, cn, FilterField, Input, Select, toast } from '../../components/ui';
import { accountLabel } from '../../masterData';
import { todayIst } from '../../workflow';
import type { Account } from '../masters/types';
import { quickRanges, type Range } from './params';

export function RangePicker({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <>
      <FilterField label="From" className="w-[calc(50%-0.375rem)] sm:w-40">
        <Input type="date" className="tabular-nums" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })} />
      </FilterField>
      <FilterField label="To" className="w-[calc(50%-0.375rem)] sm:w-40">
        <Input type="date" className="tabular-nums" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })} />
      </FilterField>
      <div className="inline-flex w-full rounded-lg bg-slate-100 p-1 sm:w-auto" role="group" aria-label="Quick ranges">
        {quickRanges().map((q) => {
          const active = q.range.from === value.from && q.range.to === value.to;
          return (
            <button
              key={q.label}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(q.range)}
              className={cn(
                'min-h-9 flex-1 rounded-md px-3 text-sm font-medium whitespace-nowrap transition-colors sm:min-h-7',
                active ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200' : 'text-slate-600 hover:text-slate-900',
              )}
            >
              {q.label}
            </button>
          );
        })}
      </div>
    </>
  );
}

export function MonthPicker({ value, onChange }: { value: string; onChange: (m: string) => void }) {
  return (
    <FilterField label="Month" className="w-full sm:w-48">
      <Input type="month" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} />
    </FilterField>
  );
}

export function AsOfPicker({ value, onChange }: { value: string; onChange: (d: string) => void }) {
  return (
    <FilterField label="As on" className="w-full sm:w-44">
      <Input type="date" className="tabular-nums" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} />
    </FilterField>
  );
}

/** The current and the five earlier financial years, as "26-27". */
export function FyPicker({ value, onChange }: { value: string; onChange: (fy: string) => void }) {
  const start = Number(fyOf(todayIst()).slice(0, 2));
  const years = Array.from({ length: 6 }, (_, i) => `${String((start - i + 100) % 100).padStart(2, '0')}-${String((start - i + 101) % 100).padStart(2, '0')}`);
  if (!years.includes(value)) years.unshift(value);
  return (
    <FilterField label="Financial year" className="w-full sm:w-44">
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {years.map((y) => (
          <option key={y} value={y}>
            FY 20{y}
          </option>
        ))}
      </Select>
    </FilterField>
  );
}

/** Searchable account picker: a filter box narrows the list beside it. */
export function AccountPicker({ accounts, value, onChange }: { accounts: Account[]; value: string; onChange: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLowerCase();
  const shown = accounts.filter((a) => a.id === value || !needle || accountLabel(a).toLowerCase().includes(needle));
  return (
    <>
      <FilterField label="Find account" className="w-full sm:w-48">
        <Input type="search" icon={Search} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Code or name" />
      </FilterField>
      <FilterField label="Account" className="w-full sm:w-72">
        <Select value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose an account…</option>
          {shown.map((a) => (
            <option key={a.id} value={a.id}>
              {accountLabel(a)}
            </option>
          ))}
        </Select>
      </FilterField>
    </>
  );
}

export function OptionSelect({
  label,
  value,
  onChange,
  options,
  any,
}: {
  label: string;
  value: string;
  onChange: (id: string) => void;
  options: { id: string; label: string }[];
  any: string;
}) {
  return (
    <FilterField label={label} className="w-full sm:w-56">
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{any}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </Select>
    </FilterField>
  );
}

/** Fetches the report as CSV with the session's token and saves it under the server's filename. */
export function CsvButton({ path, disabled }: { path: string; disabled?: boolean }) {
  const download = useMutation({
    mutationFn: async () => {
      const { blob, filename } = await apiDownload(path);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename ?? 'report.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
    onError: (e) => toast.error('Could not download the CSV', e instanceof ApiError ? e.message : 'Check your connection and try again.'),
  });
  return (
    <Button variant="secondary" size="sm" icon={Download} loading={download.isPending} disabled={disabled} onClick={() => download.mutate()}>
      {download.isPending ? 'Preparing…' : 'Download CSV'}
    </Button>
  );
}
