import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { CloudUpload, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../components/ui/Button';
import { ConfirmDialog, Dialog } from '../components/ui/Dialog';
import { formatDateShort } from '../components/ui/format';
import { discardEntry, entriesOf, isOld, sendOutbox, subscribeOutbox, waitingText, type OutboxEntry } from './outbox';

const KIND_LABEL: Record<OutboxEntry['kind'], string> = {
  dpr: 'Daily report',
  site_cash: 'Site cash',
  job_measurement: 'Measurement',
  grn_without_order: 'Delivery',
};

const daysWaiting = (e: OutboxEntry, now = Date.now()) => Math.floor((now - e.createdAt) / 86_400_000);
const savedAt = (e: OutboxEntry) => {
  const d = new Date(e.createdAt);
  return `${formatDateShort(d.toISOString())}, ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })}`;
};

/**
 * Pass 13, 1.1: shown on every screen while this person has entries waiting on the phone:
 * "2 entries waiting to send · Send now". It sends them when the app opens and when the phone comes
 * back online. An entry the server refused shows its message once, with Open (the saved record, or
 * what was typed when nothing was saved) and Discard (asks first). An entry waiting more than 7 days
 * is shown in red, and is never deleted by itself.
 */
export function OutboxBar({ userId }: { userId: string }) {
  const [entries, setEntries] = useState<OutboxEntry[]>([]);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [discard, setDiscard] = useState<OutboxEntry | null>(null);
  const [typed, setTyped] = useState<OutboxEntry | null>(null);
  const qc = useQueryClient();
  const navigate = useNavigate();

  const reload = useCallback(() => {
    void entriesOf(userId).then(setEntries, () => setEntries([]));
  }, [userId]);

  const send = useCallback(
    async (retry: boolean) => {
      setSending(true);
      try {
        const r = await sendOutbox(userId, { retry });
        if (r.sent > 0) await qc.invalidateQueries();
      } catch {
        // Nothing to say: the entries stay and the next try sends them.
      } finally {
        setSending(false);
      }
    },
    [qc, userId],
  );

  useEffect(() => {
    reload();
    const off = subscribeOutbox(reload);
    void send(false);
    const online = () => void send(false);
    window.addEventListener('online', online);
    return () => {
      off();
      window.removeEventListener('online', online);
    };
  }, [reload, send]);

  if (entries.length === 0) return null;
  const refused = entries.filter((e) => e.error).length;
  return (
    <section aria-label="Waiting to send" className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-950 print:hidden">
      <div className="mx-auto flex max-w-[1280px] flex-wrap items-center gap-x-3 gap-y-1">
        <CloudUpload className="size-4 shrink-0" aria-hidden="true" />
        <button type="button" className="min-h-9 font-medium underline-offset-2 hover:underline" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {waitingText(entries.length)}
        </button>
        <span aria-hidden="true">·</span>
        <Button size="sm" variant="secondary" loading={sending} onClick={() => void send(true)}>
          Send now
        </Button>
        {refused > 0 && !open && <span className="text-red-800">{`${refused} need${refused === 1 ? 's' : ''} you: tap the count to see why.`}</span>}
      </div>
      {open && (
        <ul className="mx-auto mt-2 max-w-[1280px] space-y-2">
          {entries.map((e) => {
            const old = isOld(e);
            return (
              <li key={e.id} className={`rounded-lg border bg-white px-3 py-2 ${old ? 'border-red-300' : 'border-amber-200'}`}>
                <p className="font-medium text-slate-900">{e.label}</p>
                <p className={old ? 'font-medium text-red-700' : 'text-slate-600'}>
                  {`${KIND_LABEL[e.kind]} saved on this phone ${savedAt(e)}`}
                  {old ? `. Waiting ${daysWaiting(e)} days: send it or ask the office.` : ''}
                </p>
                {e.error && (
                  <p role="alert" className="mt-1 flex items-start gap-1.5 text-red-700">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    {e.error.message}
                  </p>
                )}
                <div className="mt-2 flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      if (e.recordId) void navigate({ to: e.openPath.replace(':id', e.recordId) });
                      else setTyped(e);
                    }}
                  >
                    Open
                  </Button>
                  <Button size="sm" variant="danger-soft" onClick={() => setDiscard(e)}>
                    Discard
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {discard && (
        <ConfirmDialog
          title="Discard this entry?"
          description={`${discard.label} has not been sent. Discarding deletes it from this phone.`}
          confirmLabel="Discard"
          danger
          onClose={() => setDiscard(null)}
          onConfirm={() => {
            void discardEntry(userId, discard.id);
            setDiscard(null);
          }}
        />
      )}
      {typed && (
        <Dialog title={typed.label} description="Nothing of this entry was saved. Here is what was typed: enter it again, then discard this one." onClose={() => setTyped(null)}>
          <ul className="list-disc space-y-1 pl-5 text-sm text-slate-800">
            {typed.summary.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
            {typed.files.length > 0 && <li>{`${typed.files.length} ${typed.files.length === 1 ? 'photo' : 'photos'} kept on this phone`}</li>}
          </ul>
        </Dialog>
      )}
    </section>
  );
}
