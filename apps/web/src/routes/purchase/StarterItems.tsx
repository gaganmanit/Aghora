import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListPlus } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Callout, Dialog, LoadingState, toast } from '../../components/ui';
import { bpsLabel } from '../../masterData';
import { ITEMS_KEY } from './types';

/** The empty item list's words (Pass 11, 1.4). */
export const STARTER_EMPTY_TEXT = 'No items yet. Load the starter list (cement, steel, sand and more), or add the materials you buy.';

interface StarterItem {
  code: string;
  name: string;
  category: string;
  uom: string;
  hsnSac: string | null;
  gstBps: number;
  alreadyThere: boolean;
}

/** Pass 11, 1.4: the common construction items, loaded from the screen; items already there are kept. */
function StarterDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['items', 'starter'], queryFn: () => api<{ items: StarterItem[] }>('/api/items/starter') });
  const toAdd = (list.data?.items ?? []).filter((i) => !i.alreadyThere).length;
  const load = useMutation({
    mutationFn: () => api<{ added: number }>('/api/items/starter', { method: 'POST', body: {} }),
    onSuccess: async ({ added }) => {
      await qc.invalidateQueries({ queryKey: ITEMS_KEY });
      await qc.invalidateQueries({ queryKey: ['items', 'starter'] });
      toast.success(added === 0 ? 'Nothing new to add' : `${added} item${added === 1 ? '' : 's'} added`, 'Check the GST rates with the CA.');
      onClose();
    },
  });
  return (
    <Dialog
      title="Load the starter list"
      icon={ListPlus}
      size="md"
      description="Common materials, tools and machinery with their unit and GST rate. Items whose code is already there are left as they are."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={load.isPending} disabled={!list.data || toAdd === 0} onClick={() => load.mutate()}>
            {toAdd === 0 && list.data ? 'All there already' : `Add ${toAdd} item${toAdd === 1 ? '' : 's'}`}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Callout tone="info">GST rates: CA to confirm.</Callout>
        <ErrorBanner error={list.error ?? load.error} />
        {list.isPending ? (
          <LoadingState />
        ) : (
          <ul className="max-h-[50vh] divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200">
            {(list.data?.items ?? []).map((i) => (
              <li key={i.code} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="min-w-0">
                  <span className="block truncate font-medium text-slate-900">{i.name}</span>
                  <span className="block text-label text-slate-500">
                    {i.uom} · {bpsLabel(i.gstBps)} GST
                  </span>
                </span>
                {i.alreadyThere && (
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

/** The button on the empty item list (owner and accountant). */
export function StarterItemsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={ListPlus} onClick={() => setOpen(true)}>
        Load starter list
      </Button>
      {open && <StarterDialog onClose={() => setOpen(false)} />}
    </>
  );
}
