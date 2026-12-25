import { formatINR, MEASURE_TYPE_LABEL, MEASURE_TYPES, RATE_CARD_IMPORT_HEADER, suggestTrade, TRADE_LABEL, TRADES, type MeasureType, type Trade } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Copy, FileUp, ListPlus, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { CsvImportDialog } from '../../components/CsvImport';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Checkbox, Drawer, Field, IconButton, Input, SegmentedTabs, Select, Textarea, toast } from '../../components/ui';
import { useRequestId } from '../../components/useRequestId';
import { bpsLabel, docSettings, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { useNorms, useRateCards } from './parts';
import { CONTRACTORS_KEY, contractorKey, RATE_CARDS_KEY, type RateCard } from './types';

interface ItemState {
  key: number;
  id: string | null;
  description: string;
  uom: string;
  measureType: MeasureType;
  ratePaise: number | null;
  gstBps: string;
  sac: string;
  normId: string;
  active: boolean;
  savedRate: number | null;
  /** Pass 12, 4.1: the trade of the work; '' when not named. */
  trade: Trade | '';
}
let k = 1;
const blankItem = (): ItemState => ({
  key: k++,
  id: null,
  description: '',
  uom: '',
  measureType: 'area',
  ratePaise: null,
  gstBps: '1800',
  sac: '995454',
  normId: '',
  active: true,
  savedRate: null,
  trade: '',
});
const UOM_HINT: Record<MeasureType, string> = {
  area: 'sqft',
  volume: 'cum',
  length: 'rmt',
  count: 'nos',
  direct: 'job',
};

type Way = 'lines' | 'copy' | 'csv';
const WAYS: ReadonlyArray<{ id: Way; label: string }> = [
  { id: 'lines', label: 'Add lines' },
  { id: 'copy', label: 'Copy from another contractor' },
  { id: 'csv', label: 'Import CSV' },
];

/**
 * New rate card or edit one: item-wise description, unit, how it is measured, rate, GST, SAC
 * and the material norm the daily report checks it against. Changing an agreed rate is the
 * owner's call (the server refuses others). Pass 11, 3.3: a new card may also be a copy of another
 * contractor's card (every line, to check and edit after) or come from a list (CSV). `onSaved`
 * hears of the card made, so the work order form can choose it.
 */
export function RateCardDrawer({ contractorId, card, onClose, onSaved }: { contractorId: string; card?: RateCard; onClose: () => void; onSaved?: (card: RateCard) => void }) {
  const qc = useQueryClient();
  const [way, setWay] = useState<Way>('lines');
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: contractorKey(contractorId) }), qc.invalidateQueries({ queryKey: RATE_CARDS_KEY }), qc.invalidateQueries({ queryKey: CONTRACTORS_KEY })]);
  const done = async (made: RateCard, message: string) => {
    // The order form chooses the new card at once, before the list is fetched again.
    qc.setQueryData<RateCard[]>(RATE_CARDS_KEY, (list) => (list && !list.some((c) => c.id === made.id) ? [made, ...list] : list));
    onSaved?.(made);
    await refresh();
    toast.success(message);
    onClose();
  };
  const me = useMe().data!;
  const norms = useNorms().data ?? [];
  const gstRates = docSettings(useSettings().data).gstRates;
  const [title, setTitle] = useState(card?.title ?? '');
  const [validFrom, setValidFrom] = useState(card?.validFrom ?? todayIst());
  const [notes, setNotes] = useState(card?.notes ?? '');
  const [items, setItems] = useState<ItemState[]>(() =>
    card
      ? card.items.map((i) => ({
          key: k++,
          id: i.id,
          description: i.description,
          uom: i.uom,
          measureType: i.measureType,
          ratePaise: i.ratePaise,
          gstBps: String(i.gstBps),
          sac: i.sac ?? '',
          normId: i.normId ?? '',
          active: i.active,
          savedRate: i.ratePaise,
          trade: i.trade ?? '',
        }))
      : [blankItem()],
  );
  const [tried, setTried] = useState(false);
  const set = (key: number, patch: Partial<ItemState>) => setItems((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  const itemErr = (i: ItemState) => ({
    description: !i.description.trim() ? 'Describe the work' : undefined,
    uom: !i.uom.trim() ? 'Unit' : undefined,
    ratePaise: !i.ratePaise || i.ratePaise <= 0 ? 'Enter the rate' : undefined,
    sac: i.sac.trim() && !/^[0-9]{4,8}$/.test(i.sac.trim()) ? '4 to 8 digits' : undefined,
  });
  const invalid = !title.trim() || items.some((i) => Object.values(itemErr(i)).some(Boolean));
  const rateChanged = items.some((i) => i.id && i.savedRate !== i.ratePaise);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        title: title.trim(),
        validFrom,
        notes: notes.trim() || null,
        items: items.map((i) => ({
          ...(i.id ? { id: i.id } : {}),
          description: i.description.trim(),
          uom: i.uom.trim(),
          measureType: i.measureType,
          ratePaise: i.ratePaise!,
          gstBps: Number(i.gstBps),
          sac: i.sac.trim() || null,
          normId: i.normId || null,
          active: i.active,
          trade: i.trade || null,
        })),
      };
      return card
        ? api<RateCard>(`/api/rate-cards/${card.id}`, { method: 'PATCH', body })
        : api<RateCard>('/api/rate-cards', {
            method: 'POST',
            body: { contractorId, ...body },
          });
    },
    onSuccess: (saved) => done(saved, card ? 'Rate card saved' : 'Rate card added'),
  });

  if (!card && way !== 'lines') {
    return (
      <Drawer width="xl" title="New rate card" description="Rates are per unit of work. A work order takes its scope lines from these items." onClose={onClose}>
        <div className="space-y-5">
          <SegmentedTabs label="How to make the card" tabs={WAYS} value={way} onChange={setWay} />
          {way === 'copy' ? <CopyCard contractorId={contractorId} onDone={done} /> : <ImportCard contractorId={contractorId} onDone={done} />}
        </div>
      </Drawer>
    );
  }

  return (
    <Drawer
      width="xl"
      title={card ? 'Edit rate card' : 'New rate card'}
      description="Rates are per unit of work. A work order takes its scope lines from these items."
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            loading={save.isPending}
            onClick={() => {
              setTried(true);
              if (!invalid) save.mutate();
            }}
          >
            Save rate card
          </Button>
        </div>
      }
    >
      <div className="space-y-5">
        {!card && <SegmentedTabs label="How to make the card" tabs={WAYS} value={way} onChange={setWay} />}
        <ErrorBanner error={save.error} />
        {rateChanged && me.role !== 'owner' && (
          <Callout tone="warning" title="Only the owner can change an agreed rate">
            <p>Add a new item or a new rate card instead, or ask the owner to change it.</p>
          </Callout>
        )}
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
          <Field label="Title" error={tried && !title.trim() ? 'Give the card a title' : undefined}>
            <Input value={title} maxLength={150} placeholder="e.g. Civil rates 2026-27" onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Valid from">
            <Input type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
          </Field>
        </div>
        <Field label="Notes (optional)">
          <Textarea rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Rates include scaffolding and curing" />
        </Field>
        <ol className="space-y-3">
          {items.map((i, n) => {
            const e = tried ? itemErr(i) : ({} as Partial<ReturnType<typeof itemErr>>);
            return (
              <li key={i.key} className="rounded-xl border border-slate-200 bg-slate-50/50 p-3 md:p-4">
                <fieldset className="grid gap-3">
                  <legend className="sr-only">Item {n + 1}</legend>
                  <div className="flex items-start gap-2">
                    <span className="mt-6 flex size-6 shrink-0 items-center justify-center rounded-full bg-white text-xs font-semibold text-slate-600 ring-1 ring-slate-200 tabular-nums">{n + 1}</span>
                    <Field compact label="Description" className="flex-1" error={e.description}>
                      <Input
                        aria-label={`Item ${n + 1} description`}
                        value={i.description}
                        maxLength={300}
                        placeholder="e.g. Brickwork 230 mm in CM 1:6"
                        onChange={(ev) => set(i.key, { description: ev.target.value })}
                      />
                    </Field>
                    {i.id ? (
                      <Checkbox className="mt-7 shrink-0" label="Active" checked={i.active} onChange={(ev) => set(i.key, { active: ev.target.checked })} />
                    ) : (
                      <IconButton
                        icon={Trash2}
                        label={`Remove item ${n + 1}`}
                        size="sm"
                        className="mt-6"
                        disabled={items.length <= 1}
                        onClick={() => setItems((xs) => xs.filter((x) => x.key !== i.key))}
                      />
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-3 pl-8 sm:grid-cols-3 lg:grid-cols-6">
                    <Field compact label="Measured as">
                      <Select
                        aria-label={`Item ${n + 1} measured as`}
                        value={i.measureType}
                        onChange={(ev) =>
                          set(i.key, {
                            measureType: ev.target.value as MeasureType,
                            uom: i.uom || UOM_HINT[ev.target.value as MeasureType],
                          })
                        }
                      >
                        {MEASURE_TYPES.map((m) => (
                          <option key={m} value={m}>
                            {MEASURE_TYPE_LABEL[m]}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field compact label="Unit" error={e.uom}>
                      <Input aria-label={`Item ${n + 1} unit`} value={i.uom} maxLength={20} placeholder={UOM_HINT[i.measureType]} onChange={(ev) => set(i.key, { uom: ev.target.value })} />
                    </Field>
                    <Field compact label="Rate" error={e.ratePaise} hint={i.id && i.savedRate !== i.ratePaise ? `Was ${formatINR(i.savedRate ?? 0)}` : undefined}>
                      <MoneyInput align="right" aria-label={`Item ${n + 1} rate`} invalid={!!e.ratePaise} value={i.ratePaise} onChange={(v) => set(i.key, { ratePaise: v })} />
                    </Field>
                    <Field compact label="GST">
                      <Select aria-label={`Item ${n + 1} GST`} value={i.gstBps} onChange={(ev) => set(i.key, { gstBps: ev.target.value })}>
                        {[...new Set([0, ...gstRates, Number(i.gstBps)])]
                          .sort((a, b) => a - b)
                          .map((r) => (
                            <option key={r} value={String(r)}>
                              {bpsLabel(r)}
                            </option>
                          ))}
                      </Select>
                    </Field>
                    <Field compact label="SAC" error={e.sac}>
                      <Input aria-label={`Item ${n + 1} SAC`} inputMode="numeric" value={i.sac} maxLength={8} onChange={(ev) => set(i.key, { sac: ev.target.value })} />
                    </Field>
                    <Field compact label="Material norm">
                      <Select aria-label={`Item ${n + 1} material norm`} value={i.normId} onChange={(ev) => set(i.key, { normId: ev.target.value })}>
                        <option value="">None</option>
                        {norms
                          .filter((x) => x.active || x.id === i.normId)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                      </Select>
                    </Field>
                  </div>
                  <TradePick n={n + 1} item={i} onPick={(trade) => set(i.key, { trade })} />
                </fieldset>
              </li>
            );
          })}
        </ol>
        <Button variant="ghost" size="sm" icon={Plus} className="text-blue-700 hover:text-blue-800" onClick={() => setItems((xs) => [...xs, blankItem()])}>
          Add item
        </Button>
      </div>
    </Drawer>
  );
}

/** Pass 11, 3.3: a copy of another card (any contractor's), every line, to check and edit after. */
function CopyCard({ contractorId, onDone }: { contractorId: string; onDone: (card: RateCard, message: string) => Promise<void> }) {
  const cards = (useRateCards().data ?? []).filter((c) => c.active);
  const [sourceId, setSourceId] = useState('');
  const [name, setName] = useState('');
  const source = cards.find((c) => c.id === sourceId);
  const requestId = useRequestId({ contractorId, sourceId, name });
  const copy = useMutation({
    mutationFn: () => api<RateCard>(`/api/rate-cards/${sourceId}/copy`, { method: 'POST', body: { contractorId, name: name.trim() || null, requestId } }),
    onSuccess: (made) => onDone(made, `Rate card copied: ${made.items.length} ${made.items.length === 1 ? 'line' : 'lines'}`),
  });
  return (
    <div className="space-y-4">
      <p className="text-sm text-slate-600">Every line of the card is copied with its rate. Rates are agreed with each contractor, so check the copy and edit it after.</p>
      <Field label="Card to copy">
        <Select value={sourceId} onChange={(e) => setSourceId(e.target.value)}>
          <option value="">{cards.length === 0 ? 'No rate card to copy yet' : 'Choose a card'}</option>
          {cards.map((c) => (
            <option key={c.id} value={c.id}>
              {[c.contractorName, c.title, `${c.items.filter((i) => i.active).length} lines`].filter(Boolean).join(' · ')}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Title of the new card (optional)" hint={source ? `Left blank: ${source.title} (copy)` : undefined}>
        <Input value={name} maxLength={150} onChange={(e) => setName(e.target.value)} />
      </Field>
      <ErrorBanner error={copy.error} />
      <div className="flex justify-end">
        <Button icon={Copy} disabled={!sourceId} loading={copy.isPending} onClick={() => copy.mutate()}>
          Copy the card
        </Button>
      </div>
    </div>
  );
}

/** Pass 11, 3.3: a new card from a list, checked row by row before it is made. */
function ImportCard({ contractorId, onDone }: { contractorId: string; onDone: (card: RateCard, message: string) => Promise<void> }) {
  const [title, setTitle] = useState('');
  const [validFrom, setValidFrom] = useState(todayIst());
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
        <Field label="Title">
          <Input value={title} maxLength={150} placeholder="e.g. Civil rates 2026-27" onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Valid from">
          <Input type="date" value={validFrom} onChange={(e) => setValidFrom(e.target.value)} />
        </Field>
      </div>
      <p className="text-sm text-slate-600">
        One line of work a row, with the first line {RATE_CARD_IMPORT_HEADER.join(',')}. Measure type is area, volume, length, count or direct. The rate is in rupees, GST a percentage.
      </p>
      <div className="flex justify-end">
        <Button icon={FileUp} disabled={!title.trim()} onClick={() => setOpen(true)}>
          Choose the list
        </Button>
      </div>
      {open && (
        <CsvImportDialog
          title="Rate card from a list"
          description={`One line of work a row, with the first line ${RATE_CARD_IMPORT_HEADER.join(',')}. Up to 300 lines.`}
          header={RATE_CARD_IMPORT_HEADER}
          example="Brickwork 230 mm in CM 1:6,sqm,area,180,0,995454"
          previewPath="/api/rate-cards/import/preview"
          importPath="/api/rate-cards/import"
          body={{ contractorId, title: title.trim(), validFrom }}
          noun={['line', 'lines']}
          onClose={() => setOpen(false)}
          onImported={async (r) => {
            const made = await api<RateCard>(`/api/rate-cards/${(r as typeof r & { cardId: string }).cardId}`);
            setOpen(false);
            await onDone(made, r.added === 1 ? 'Rate card made with 1 line' : `Rate card made with ${r.added} lines`);
          }}
        />
      )}
    </div>
  );
}

/** "Make one now" on the work order form: the drawer for a contractor with no rate card yet. */
export function MakeRateCardButton({ contractorId, onSaved }: { contractorId: string; onSaved: (card: RateCard) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="secondary" icon={ListPlus} onClick={() => setOpen(true)}>
        Make one now
      </Button>
      {open && <RateCardDrawer contractorId={contractorId} onClose={() => setOpen(false)} onSaved={onSaved} />}
    </>
  );
}

/**
 * Pass 12, 4.1: the trade of a rate card item. A trade read from the description is offered as a
 * suggestion only; it is set when the user takes it.
 */
function TradePick({ n, item, onPick }: { n: number; item: ItemState; onPick: (t: Trade | '') => void }) {
  const hint = item.trade ? null : suggestTrade(item.description);
  return (
    <div className="flex flex-wrap items-end gap-3 pl-8">
      <Field compact label="Trade" className="w-56">
        <Select aria-label={`Item ${n} trade`} value={item.trade} onChange={(ev) => onPick(ev.target.value as Trade | '')}>
          <option value="">Not named</option>
          {TRADES.map((t) => (
            <option key={t} value={t}>
              {TRADE_LABEL[t]}
            </option>
          ))}
        </Select>
      </Field>
      {hint && (
        <Button size="sm" variant="ghost" className="text-blue-700" onClick={() => onPick(hint)}>
          {`Looks like ${TRADE_LABEL[hint]}: use it`}
        </Button>
      )}
    </div>
  );
}
