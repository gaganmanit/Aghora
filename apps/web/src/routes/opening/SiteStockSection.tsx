import { formatINR, OPENING_STOCK_IMPORT_HEADER, OPENING_STOCK_NOTE, qtyToMilli, qtyValuePaise } from '@aghora/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ListPlus } from 'lucide-react';
import { useState } from 'react';
import { CsvImportDialog } from '../../components/CsvImport';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Field, Input, Select, toast } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { useItems } from '../purchase/parts';
import { RowsEditor } from './RowsEditor';
import { OPENING_KEY, type RowDraft, type SectionProps } from './types';

interface Ref {
  itemId?: string;
  qty?: string;
  ratePaise?: number;
}
const refOf = (r: RowDraft): Ref => (r.ref ?? {}) as Ref;

/** quantity × rate, or 0 while either is not a usable number. */
function valueOf(ref: Ref): number {
  if (!ref.qty || !ref.ratePaise || !/^\d{1,11}(\.\d{1,3})?$/.test(ref.qty.trim())) return 0;
  return qtyValuePaise(qtyToMilli(ref.qty.trim()), ref.ratePaise);
}

/** The row's ref with a change, and its value as the row's debit (Dr 1195 Site Stock for the site). */
function withRef(r: RowDraft, patch: Partial<Ref>): Partial<RowDraft> {
  const ref = { ...refOf(r), ...patch };
  return { ref: ref as Record<string, unknown>, debitPaise: valueOf(ref), creditPaise: 0 };
}

/** Opening stock of one site from a list: item_code,qty,rate. */
function ImportStock({ openingId }: { openingId: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [projectId, setProjectId] = useState('');
  const projects = (useProjects().data ?? []).filter((p) => p.status === 'active');
  return (
    <>
      <Button variant="secondary" icon={ListPlus} onClick={() => setOpen(true)}>
        Add stock from a list
      </Button>
      {open && (
        <CsvImportDialog
          title="Opening stock from a list"
          description={`One item a line, with the first line ${OPENING_STOCK_IMPORT_HEADER.join(',')}. The rate is in rupees for one unit. Up to 500 items.`}
          header={OPENING_STOCK_IMPORT_HEADER}
          example="CEM-OPC53,50,350"
          previewPath={`/api/opening-balances/${openingId}/site-stock/import/preview`}
          importPath={`/api/opening-balances/${openingId}/site-stock/import`}
          body={{ projectId }}
          noun={['item', 'items']}
          onClose={() => setOpen(false)}
          onImported={async (r) => {
            await qc.invalidateQueries({ queryKey: OPENING_KEY });
            toast.success(r.added === 1 ? '1 item added' : `${r.added} items added`);
            setOpen(false);
          }}
        >
          <Field label="Site">
            <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">Choose the site</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          </Field>
        </CsvImportDialog>
      )}
    </>
  );
}

/**
 * Pass 11, 3.1: stock already on a site on the start date, one row a site and item: the quantity
 * and the rate, valued at quantity × rate on 1195 Site Stock. When the opening posts it enters the
 * stock record as opening stock, so balances, average cost and audits see it.
 */
export function SiteStockSection({ opening, rows, editable }: SectionProps) {
  const projects = (useProjects().data ?? []).filter((p) => p.status === 'active');
  const items = (useItems().data ?? []).filter((i) => i.active !== false);
  return (
    <div className="space-y-3">
      <RowsEditor
        section="site_stock"
        opening={opening}
        rows={rows}
        editable={editable}
        noun="item"
        blank={{ ref: {}, debitPaise: 0, creditPaise: 0 }}
        intro={
          <div className="space-y-1 text-sm text-slate-600">
            <p>Material already on a site on the start date: one row for each site and item, with its quantity and rate. A site that already has deliveries or issues in the app is counted with a stock audit instead.</p>
            <p className="text-label text-slate-500">{OPENING_STOCK_NOTE}</p>
          </div>
        }
        fields={[
          {
            label: 'Site',
            cell: (r, set, name) => (
              <Select aria-label={name} value={r.projectId ?? ''} onChange={(e) => set({ projectId: e.target.value || null, partyId: null })}>
                <option value="">Choose the site</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </Select>
            ),
          },
          {
            label: 'Item',
            cell: (r, set, name) => (
              <Select aria-label={name} value={refOf(r).itemId ?? ''} onChange={(e) => set(withRef(r, { itemId: e.target.value || undefined }))}>
                <option value="">Choose the item</option>
                {items.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.code} · {i.name} ({i.uom})
                  </option>
                ))}
              </Select>
            ),
          },
          {
            label: 'Quantity',
            cell: (r, set, name) => <Input aria-label={name} inputMode="decimal" value={refOf(r).qty ?? ''} onChange={(e) => set(withRef(r, { qty: e.target.value }))} />,
          },
          {
            label: 'Rate for one unit',
            cell: (r, set, name) => (
              <MoneyInput aria-label={name} align="right" value={refOf(r).ratePaise ?? null} onChange={(p) => set(withRef(r, { ratePaise: p != null && Number.isFinite(p) ? p : undefined }))} />
            ),
          },
          {
            label: 'Value',
            cell: (r) => <span className="block py-2 text-right text-sm font-medium tabular-nums text-slate-900">{formatINR(r.debitPaise ?? 0)}</span>,
          },
        ]}
      />
      {editable && <ImportStock openingId={opening.id} />}
    </div>
  );
}
