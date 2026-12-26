import { useMutation, useQuery } from '@tanstack/react-query';
import { Send } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { langParam, ShareLangSwitch, type ShareLang } from '../../components/ShareLang';
import { clipText, shareFile, whatsappHref } from '../../components/share';
import { Button, ButtonContent, buttonClass, Dialog, toast } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import type { WoDetail } from './types';

interface ShareText { phone: string | null; text: string; lang?: ShareLang }

/**
 * Pass 9, 3.3: an issued work order goes to the contractor on WhatsApp. The order's PDF is shared
 * from the phone, or downloaded with a wa.me message on a computer; the message names the order,
 * the site, each line with its quantity and the dates. Rates go only when the office ticks
 * "Include rates" (in the message and the PDF).
 */
export function WoShareButton({ wo }: { wo: WoDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={Send} onClick={() => setOpen(true)}>
        Send to contractor on WhatsApp
      </Button>
      {open && <WoShareDialog wo={wo} onClose={() => setOpen(false)} />}
    </>
  );
}

function WoShareDialog({ wo, onClose }: { wo: WoDetail; onClose: () => void }) {
  const settings = useSettings();
  const [rates, setRates] = useState(false);
  const [lang, setLang] = useState<ShareLang | undefined>();
  const send = useMutation({
    mutationFn: async () => {
      const [{ buildWoPdf, woPdfFilename }, share, s] = await Promise.all([
        import('./woPdf'),
        api<ShareText>(`/api/work-orders/${wo.id}/share-text${rates ? '?rates=1' : ''}${langParam(lang, rates)}`),
        settings.data ? Promise.resolve(settings.data) : settings.refetch({ throwOnError: true }).then((r) => r.data!),
      ]);
      const blob = buildWoPdf(wo, docSettings(s), rates).output('blob');
      const file = new File([blob], woPdfFilename(wo), { type: 'application/pdf' });
      return shareFile(file, clipText(share.text), share.phone);
    },
    onSuccess: (how) => {
      toast.success(how === 'shared' ? 'Work order shared' : 'PDF downloaded. Attach it in WhatsApp.');
      onClose();
    },
  });
  return (
    <Dialog
      title="Send to contractor"
      icon={Send}
      size="md"
      description={`${wo.docNo} to ${wo.contractor.name}${wo.contractor.phone ? ` (${wo.contractor.phone})` : ''}. The PDF and a short message go through WhatsApp.`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button icon={Send} loading={send.isPending} onClick={() => send.mutate()}>
            Send
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={send.error} />
        <label className="flex items-start gap-2.5 text-sm text-slate-700">
          <input type="checkbox" className="mt-0.5 size-4 rounded border-slate-300" checked={rates} onChange={(e) => setRates(e.target.checked)} />
          <span>
            <span className="block font-medium text-slate-900">Include rates</span>
            <span className="block text-slate-500">Without it the contractor gets the work, quantities and dates only.</span>
          </span>
        </label>
        <div className="space-y-1">
          <p className="text-sm font-medium text-slate-900">Message in</p>
          <ShareLangSwitch value={lang} onChange={setLang} own />
        </div>
      </div>
    </Dialog>
  );
}

export const raShareKey = (id: string) => ['ra-bills', id, 'share-text'] as const;

/**
 * Pass 9, 3.3: an approved RA bill's summary to the contractor on WhatsApp: gross, deductions,
 * TDS with the section 393 note, the net, and "Paid" or "To be paid".
 */
export function RaShareButton({ raId }: { raId: string }) {
  // Pass 13, 1.7: the contractor's language, or the other one for this message only.
  const [lang, setLang] = useState<ShareLang | undefined>();
  const q = useQuery({
    queryKey: [...raShareKey(raId), lang ?? 'own'],
    queryFn: () => api<ShareText>(`/api/ra-bills/${raId}/share-text${langParam(lang)}`),
    retry: false,
    placeholderData: (prev) => prev,
  });
  if (q.error)
    return (
      <div className="basis-full">
        <ErrorBanner error={q.error} />
      </div>
    );
  if (!q.data) return null;
  return (
    <>
      <a href={whatsappHref(q.data.phone, clipText(q.data.text))} target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: 'secondary' })}>
        <ButtonContent icon={Send}>Send bill summary</ButtonContent>
      </a>
      <ShareLangSwitch value={lang} shown={q.data.lang} onChange={setLang} />
    </>
  );
}
