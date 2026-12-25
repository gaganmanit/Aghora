import { STARTER_TRADE_SAC, TRADE_GST_NOTE, TRADE_LABEL, TRADE_RATE_IMPORT_HEADER, TRADE_UNIT_LABEL, type StarterTradeRate } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileUp, ListPlus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { CsvImportDialog } from '../../components/CsvImport';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Callout, Dialog, LoadingState, toast } from '../../components/ui';
import { CsvButton } from '../reports/controls';
import { TRADE_RATES_KEY } from './tradeRateParts';

type StarterLine = StarterTradeRate & { alreadyThere: boolean };

/** Pass 11, 2b.2: common lines by trade, with no prices; lines already there are kept. */
function StarterDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: [...TRADE_RATES_KEY, 'starter'], queryFn: () => api<{ lines: StarterLine[] }>('/api/trade-rates/starter') });
  const toAdd = (list.data?.lines ?? []).filter((l) => !l.alreadyThere).length;
  const load = useMutation({
    mutationFn: () => api<{ added: number }>('/api/trade-rates/starter', { method: 'POST', body: {} }),
    onSuccess: async ({ added }) => {
      await qc.invalidateQueries({ queryKey: TRADE_RATES_KEY });
      toast.success(added === 0 ? 'Nothing new to add' : `${added} line${added === 1 ? '' : 's'} added`, 'Enter our cost and the selling rate on each line you quote.');
      onClose();
    },
  });
  return (
    <Dialog
      title="Load the starter list"
      icon={ListPlus}
      size="md"
      description="Common work by trade, with the unit it is priced in and no rates. Enter our cost and the selling rate on each line you quote."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={load.isPending} disabled={!list.data || toAdd === 0} onClick={() => load.mutate()}>
            {toAdd === 0 && list.data ? 'All there already' : `Add ${toAdd} line${toAdd === 1 ? '' : 's'}`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Callout tone="info">SAC {STARTER_TRADE_SAC} on each line. {TRADE_GST_NOTE}</Callout>
        <ErrorBanner error={list.error ?? load.error} />
        {list.isPending ? (
          <LoadingState />
        ) : (
          <ul className="max-h-[50vh] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
            {(list.data?.lines ?? []).map((l) => (
              <li key={`${l.trade}|${l.description}|${l.unit}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block font-medium text-slate-900">{l.description}</span>
                  <span className="block text-label text-slate-500">
                    {TRADE_LABEL[l.trade]} · per {TRADE_UNIT_LABEL[l.unit]}
                  </span>
                </span>
                {l.alreadyThere && (
                  <Badge tone="slate" size="sm">
                    Already there
                  </Badge>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
}

/** The owner's and the accountant's buttons: the starter list, a list in by CSV, and the list out. */
export function TradeRateListButtons() {
  const qc = useQueryClient();
  const [open, setOpen] = useState<'starter' | 'import' | null>(null);
  return (
    <>
      <Button variant="secondary" icon={ListPlus} onClick={() => setOpen('starter')}>
        Load starter list
      </Button>
      <Button variant="secondary" icon={FileUp} onClick={() => setOpen('import')}>
        Import CSV
      </Button>
      <CsvButton path="/api/trade-rates/export" />
      {open === 'starter' && <StarterDialog onClose={() => setOpen(null)} />}
      {open === 'import' && (
        <CsvImportDialog
          title="Add trade rates from a list"
          description={`One line of work a row, with the first line ${TRADE_RATE_IMPORT_HEADER.join(',')}. Rates in rupees; leave a rate blank to enter it later. Up to 500 at a time.`}
          header={TRADE_RATE_IMPORT_HEADER}
          example="Painting,Plastic emulsion 2 coats on putty,sq ft,18,28,9954,18"
          previewPath="/api/trade-rates/import/preview"
          importPath="/api/trade-rates/import"
          noun={['line', 'lines']}
          onClose={() => setOpen(null)}
          onImported={async (r) => {
            await qc.invalidateQueries({ queryKey: TRADE_RATES_KEY });
            toast.success(r.added === 1 ? '1 line added' : `${r.added} lines added`);
            setOpen(null);
          }}
        >
          <Callout tone="info">{TRADE_GST_NOTE}</Callout>
        </CsvImportDialog>
      )}
    </>
  );
}
