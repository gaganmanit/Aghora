import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, HeartHandshake, MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { langParam, ShareLangSwitch, type ShareLang } from '../../components/ShareLang';
import { whatsappHref } from '../../components/share';
import { Button, buttonClass, Card, formatDate, formatIstDate } from '../../components/ui';

/** GET /api/bookings/:id/after-job (Pass 13, 2.6). */
export interface AfterJobRead {
  ask: null | { dueOn: string; due: boolean; doneAt: string | null; doneByName: string | null; skippedReason: string | null };
  phone?: string | null;
  text?: string;
  lang?: ShareLang;
}

/** GET /api/parties/:id/referrals (Pass 13, 2.6). */
export interface Referrals {
  sent: number;
  booked: number;
  leads: Array<{ id: string; leadNo: string; name: string; stage: string; booked: boolean }>;
}

const afterJobKey = (bookingId: string) => ['sales', 'after-job', bookingId] as const;

/**
 * Pass 13, 2.6 (research B4): a week after the job, thank the client and ask for a referral on
 * WhatsApp, then press Done. Nothing is sent by itself.
 */
export function AfterJobCard({ bookingId }: { bookingId: string }) {
  const qc = useQueryClient();
  const [lang, setLang] = useState<ShareLang | undefined>();
  const q = useQuery({ queryKey: [...afterJobKey(bookingId), lang ?? 'own'], queryFn: () => api<AfterJobRead>(`/api/bookings/${bookingId}/after-job${langParam(lang)}`), placeholderData: (p) => p });
  const done = useMutation({
    mutationFn: () => api(`/api/bookings/${bookingId}/after-job/done`, { method: 'POST', body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: afterJobKey(bookingId) }),
  });
  const ask = q.data?.ask;
  if (!ask || ask.skippedReason) return null;
  return (
    <Card title="Ask for a referral" aria-label="Ask for a referral" description={ask.doneAt ? undefined : `A week after the job: thank the client and ask them to pass on our number. ${ask.due ? 'Due now.' : `Due ${formatDate(ask.dueOn)}.`}`}>
      <ErrorBanner error={done.error ?? q.error} />
      {ask.doneAt ? (
        <p className="text-sm text-slate-700">
          Asked on {formatIstDate(ask.doneAt)}
          {ask.doneByName ? ` by ${ask.doneByName}` : ''}.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {q.data?.text && (
            <a className={buttonClass({ variant: ask.due ? 'primary' : 'secondary', size: 'sm' })} href={whatsappHref(q.data.phone, q.data.text)} target="_blank" rel="noopener noreferrer">
              <MessageCircle className="size-4" aria-hidden="true" />
              Thank on WhatsApp
            </a>
          )}
          <ShareLangSwitch value={lang} shown={q.data?.lang} onChange={setLang} />
          <Button size="sm" variant="secondary" icon={Check} loading={done.isPending} onClick={() => done.mutate()}>
            Done
          </Button>
        </div>
      )}
    </Card>
  );
}

/** "Leads sent: 2 (1 booked)" for a client who sent us referrals; nothing for none. */
export function ClientReferrals({ clientId }: { clientId: string }) {
  const q = useQuery({ queryKey: ['sales', 'referrals', clientId], queryFn: () => api<Referrals>(`/api/parties/${clientId}/referrals`) });
  if (!q.data?.sent) return null;
  return (
    <p className="flex items-center gap-2 text-sm text-slate-700">
      <HeartHandshake className="size-4 text-slate-400" aria-hidden="true" />
      Leads sent: {q.data.sent} ({q.data.booked} booked)
    </p>
  );
}
