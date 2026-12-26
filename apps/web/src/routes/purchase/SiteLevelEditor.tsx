import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Field, Input, toast } from '../../components/ui';
import { cleanQty } from './parts';
import { qtyUnit, STOCK_KEY, type StockBalance } from './types';

/**
 * Pass 13, 1.3: the office sets a site's own reorder level for an item. Where none is set, the
 * item's own level applies; a level of 0 means this site never runs low on it.
 */
export function SiteLevelEditor({ balance }: { balance: StockBalance }) {
  const qc = useQueryClient();
  const [level, setLevel] = useState(balance.siteLevel && balance.reorderLevel !== null ? cleanQty(Number(balance.reorderLevel)) : '');
  const [orderQty, setOrderQty] = useState('');
  const [tried, setTried] = useState(false);
  const levelError = level.trim() === '' ? 'Enter the level' : !(Number(level) >= 0) ? 'Enter 0 or more' : undefined;
  const qtyError = orderQty.trim() !== '' && !(Number(orderQty) > 0) ? 'Enter more than 0, or leave it empty' : undefined;
  const url = `/api/projects/${balance.projectId}/stock-levels/${balance.itemId}`;
  const done = (text: string) => {
    toast.success(text);
    void qc.invalidateQueries({ queryKey: STOCK_KEY });
  };
  const save = useMutation({
    mutationFn: () => api(url, { method: 'PUT', body: { reorderLevel: level.trim(), reorderQty: orderQty.trim() || null } }),
    onSuccess: () => done('Reorder level saved for this site'),
  });
  const remove = useMutation({
    mutationFn: () => api(url, { method: 'DELETE' }),
    onSuccess: () => {
      setLevel('');
      done("This site now uses the item's level");
    },
  });
  const now = balance.reorderLevel === null ? 'No reorder level' : `Reorder at ${qtyUnit(balance.reorderLevel, balance.uom)} (${balance.siteLevel ? 'this site' : "the item's level"})`;
  return (
    <section aria-labelledby="site-level-h" className="mb-4 rounded-lg bg-slate-50 p-3 ring-1 ring-slate-200">
      <h3 id="site-level-h" className="text-sm font-semibold text-slate-900">Reorder level at {balance.projectCode}</h3>
      <p className="text-label text-slate-500">{now}</p>
      <form
        className="mt-2 grid grid-cols-2 gap-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          setTried(true);
          if (!levelError && !qtyError) save.mutate();
        }}
      >
        <Field label={`Level (${balance.uom})`} error={tried ? levelError : undefined}>
          <Input inputMode="decimal" value={level} onChange={(e) => setLevel(e.target.value)} />
        </Field>
        <Field label="Order quantity" hint="Optional" error={tried ? qtyError : undefined}>
          <Input inputMode="decimal" value={orderQty} onChange={(e) => setOrderQty(e.target.value)} />
        </Field>
        <div className="col-span-2 flex flex-wrap gap-2">
          <Button type="submit" size="sm" loading={save.isPending}>
            Save for this site
          </Button>
          {balance.siteLevel && (
            <Button type="button" size="sm" variant="secondary" loading={remove.isPending} onClick={() => remove.mutate()}>
              Use the item's level
            </Button>
          )}
        </div>
      </form>
      <ErrorBanner error={save.error ?? remove.error} />
    </section>
  );
}
