import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { apiDownload } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { btnSecondary, btnSmall, inputClass } from '../../components/ui';
import { accountLabel } from '../../masterData';
import type { Account } from '../masters/types';
import { quickRanges, type Range } from './params';

export function RangePicker({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="block">
        <span className="mb-1 block text-sm font-medium">From</span>
        <input
          type="date"
          className={inputClass}
          value={value.from}
          max={value.to}
          onChange={(e) => e.target.value && onChange({ ...value, from: e.target.value })}
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-sm font-medium">To</span>
        <input
          type="date"
          className={inputClass}
          value={value.to}
          min={value.from}
          onChange={(e) => e.target.value && onChange({ ...value, to: e.target.value })}
        />
      </label>
      <div className="flex gap-2">
        {quickRanges().map((q) => (
          <button key={q.label} type="button" className={btnSmall} onClick={() => onChange(q.range)}>
            {q.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function MonthPicker({ value, onChange }: { value: string; onChange: (m: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">Month</span>
      <input type="month" className={inputClass} value={value} onChange={(e) => e.target.value && onChange(e.target.value)} />
    </label>
  );
}

/** Searchable account picker: a filter box narrows the list below it. */
export function AccountPicker({ accounts, value, onChange }: { accounts: Account[]; value: string; onChange: (id: string) => void }) {
  const [filter, setFilter] = useState('');
  const needle = filter.trim().toLowerCase();
  const shown = accounts.filter((a) => a.id === value || !needle || accountLabel(a).toLowerCase().includes(needle));
  return (
    <div className="grid gap-2 sm:max-w-md">
      <label className="block">
        <span className="mb-1 block text-sm font-medium">Find account</span>
        <input type="search" className={inputClass} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Type a code or name" />
      </label>
      <label className="block">
        <span className="mb-1 block text-sm font-medium">Account</span>
        <select className={inputClass} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">Choose an account…</option>
          {shown.map((a) => (
            <option key={a.id} value={a.id}>
              {accountLabel(a)}
            </option>
          ))}
        </select>
      </label>
    </div>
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
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      <select className={inputClass} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{any}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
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
  });
  return (
    <div className="space-y-2">
      <button type="button" className={btnSecondary} disabled={disabled || download.isPending} onClick={() => download.mutate()}>
        {download.isPending ? 'Preparing…' : 'Download CSV'}
      </button>
      <ErrorBanner error={download.error} />
    </div>
  );
}
