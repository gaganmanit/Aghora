import { formatINR, TRADE_LABEL, TRADE_UNIT_LABEL, TRADES, type TradeRate } from '@aghora/shared';
import { Check, Plus, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Dialog, EmptyState, Input, LoadingState } from '../../components/ui';
import { useTradeRates } from './tradeRateParts';

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

/** Words to match a line of the list: its trade, description and unit. */
const haystack = (r: TradeRate) => `${TRADE_LABEL[r.trade]} ${r.description} ${TRADE_UNIT_LABEL[r.unit]}`.toLowerCase();

/**
 * Pass 11, 2b.3: pick lines from the trade rate list, by trade or by words. Each press adds one
 * line to the quotation and the dialog stays open, so eight or ten trades take one visit.
 * Inactive lines are not offered. The quotation copies the selling rate; the list never changes.
 */
export function TradeRatePicker({ onPick, onClose, picked }: { onPick: (rate: TradeRate) => void; onClose: () => void; picked: ReadonlySet<string> }) {
  const list = useTradeRates();
  const [words, setWords] = useState('');
  const active = useMemo(() => (list.data ?? []).filter((r) => r.active), [list.data]);
  const terms = words.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = active.filter((r) => terms.every((t) => haystack(r).includes(t)));
  const trades = TRADES.filter((t) => shown.some((r) => r.trade === t));
  const added = active.filter((r) => picked.has(r.id)).length;

  return (
    <Dialog
      title="Add from the rate list"
      description="Our selling rate is copied onto the quotation. Change it there if needed; the list stays as it is."
      size="lg"
      onClose={onClose}
      footer={
        <>
          <span className="mr-auto text-label text-slate-500" aria-live="polite">
            {added ? `${added} ${added === 1 ? 'line' : 'lines'} on this quotation` : ''}
          </span>
          <Button onClick={onClose}>Done</Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={list.error} />
        <Input icon={Search} aria-label="Search the rate list" placeholder="Painting, tiles, grill…" value={words} autoFocus onChange={(e) => setWords(e.target.value)} />
        {list.isPending ? (
          <LoadingState />
        ) : active.length === 0 ? (
          <EmptyState title="The rate list is empty" description="Add your trades and rates under Setup › Trade rates, or type a line on the quotation." />
        ) : trades.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">Nothing on the list matches “{words.trim()}”.</p>
        ) : (
          <div className="max-h-[55vh] space-y-4 overflow-y-auto pr-1">
            {trades.map((t) => (
              <section key={t} aria-label={TRADE_LABEL[t]}>
                <h3 className="mb-1 text-micro font-semibold tracking-wide text-slate-500 uppercase">{TRADE_LABEL[t]}</h3>
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
                  {shown
                    .filter((r) => r.trade === t)
                    .map((r) => {
                      const on = picked.has(r.id);
                      return (
                        <li key={r.id} className="flex items-center gap-3 px-3 py-2">
                          <div className="min-w-0 flex-1">
                            <p className="text-sm font-medium text-slate-900 wrap-anywhere">{r.description}</p>
                            <p className="text-label text-slate-500 tabular-nums">
                              {r.sellRatePaise == null ? <span className="text-amber-700">Rate not entered</span> : `${rupees(r.sellRatePaise)} per ${TRADE_UNIT_LABEL[r.unit]}`}
                            </p>
                          </div>
                          <Button variant={on ? 'ghost' : 'secondary'} size="sm" icon={on ? Check : Plus} aria-label={`Add ${r.description}`} onClick={() => onPick(r)}>
                            {on ? 'Add again' : 'Add'}
                          </Button>
                        </li>
                      );
                    })}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
