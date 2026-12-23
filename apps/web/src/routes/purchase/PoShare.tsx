import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { shareFile } from '../../components/share';
import { Button, formatDate } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { poKey, type PoDetail } from './types';

/** The IST calendar date of a timestamp. */
const istDate = (at: string) => new Date(Date.parse(at) + 330 * 60_000).toISOString().slice(0, 10);

/**
 * Pass 9, 1.7: the approved order goes to the supplier on WhatsApp. The order's PDF (the
 * print page's facts) is shared from the phone, or downloaded with a wa.me message on a
 * computer; the message names the order and its delivery date, never a rate. Then the order
 * records when it was sent and by whom.
 */
export function PoShareButton({ po }: { po: PoDetail }) {
  const qc = useQueryClient();
  const settings = useSettings();
  const send = useMutation({
    mutationFn: async () => {
      const [{ buildPoPdf, poPdfFilename }, share, s] = await Promise.all([
        import('./poPdf'),
        api<{ phone: string | null; text: string }>(`/api/purchase-orders/${po.id}/share-text`),
        settings.data ? Promise.resolve(settings.data) : settings.refetch({ throwOnError: true }).then((r) => r.data!),
      ]);
      const blob = buildPoPdf(po, docSettings(s)).output('blob');
      const file = new File([blob], poPdfFilename(po), { type: 'application/pdf' });
      await shareFile(file, share.text, share.phone);
      return api<Pick<PoDetail, 'sentAt' | 'sentBy' | 'sentByName'>>(`/api/purchase-orders/${po.id}/sent`, { method: 'POST', body: {} });
    },
    onSuccess: (sent) => {
      qc.setQueryData<PoDetail>(poKey(po.id), (old) => (old ? { ...old, ...sent } : old));
      void qc.invalidateQueries({ queryKey: poKey(po.id) });
    },
  });
  return (
    <>
      <Button variant="secondary" icon={Send} loading={send.isPending} onClick={() => send.mutate()}>
        Send to supplier on WhatsApp
      </Button>
      {send.error && (
        <div className="basis-full">
          <ErrorBanner error={send.error} />
        </div>
      )}
    </>
  );
}

/** "Sent 14 Dec 2026 by Asha" under the order's header. */
export function PoSentNote({ po }: { po: PoDetail }) {
  if (!po.sentAt) return null;
  return (
    <p role="status" className="text-sm text-slate-600">
      Sent {formatDate(istDate(po.sentAt))}
      {po.sentByName ? ` by ${po.sentByName}` : ''}
    </p>
  );
}
