import { fyOf } from '@aghora/shared';
import { useMutation } from '@tanstack/react-query';
import { Download, FileDown } from 'lucide-react';
import { useState } from 'react';
import { apiDownload } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Field, Input } from '../../components/ui';
import { todayIst } from '../../workflow';

/**
 * Pass 11, 4.8 (research D3): the owner's own copy of the lists and the books, one CSV file each
 * (no zip). Kept apart from the server's backup, on the owner's computer.
 */
const FILES = [
  { what: 'parties', label: 'Parties' },
  { what: 'items', label: 'Items' },
  { what: 'accounts', label: 'Chart of accounts' },
  { what: 'journal', label: 'Journal lines of the year' },
] as const;

export function ExportAll() {
  const [fy, setFy] = useState(fyOf(todayIst()));
  const download = useMutation({
    mutationFn: async (what: (typeof FILES)[number]['what']) => {
      const { blob, filename } = await apiDownload(`/api/admin/export?what=${what}${what === 'journal' ? `&fy=${encodeURIComponent(fy)}` : ''}`);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename ?? `${what}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    },
  });
  return (
    <section id="export-all" aria-labelledby="settings-export-all" className="scroll-mt-20 rounded-xl border border-slate-200 bg-white shadow-card">
      <div className="grid gap-5 p-4 md:grid-cols-[minmax(0,260px)_minmax(0,1fr)] md:gap-8 md:p-6">
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-600">
            <FileDown className="size-[18px]" aria-hidden="true" />
          </span>
          <div>
            <h2 id="settings-export-all" className="text-base font-semibold text-slate-900">
              Your own copy
            </h2>
            <p className="mt-0.5 text-label text-slate-500">Download the lists and a year of the books as CSV files, one file each. Bank numbers are in the parties file: keep it safe.</p>
          </div>
        </div>
        <div className="space-y-3">
          <Field label="Financial year for the journal" hint="Like 26-27" className="sm:w-56">
            <Input value={fy} maxLength={5} onChange={(e) => setFy(e.target.value)} />
          </Field>
          <div className="flex flex-wrap gap-2">
            {FILES.map((f) => (
              <Button key={f.what} variant="secondary" size="sm" icon={Download} loading={download.isPending && download.variables === f.what} onClick={() => download.mutate(f.what)}>
                {f.label}
              </Button>
            ))}
          </div>
          <ErrorBanner error={download.error} />
        </div>
      </div>
    </section>
  );
}
