import { useQuery } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { langParam, ShareLangSwitch, type ShareLang } from '../../components/ShareLang';
import { whatsappHref } from '../../components/share';
import { buttonClass } from '../../components/ui';

/**
 * Pass 9, 1.9: a posted payment to a supplier or contractor tells them which bills it settled,
 * as a wa.me message. The text is read first so the link opens straight away when pressed.
 */
export function PaymentAdviceLink({ voucherId }: { voucherId: string }) {
  // Pass 13, 1.7: the party's language, or the other one for this message only.
  const [lang, setLang] = useState<ShareLang | undefined>();
  const advice = useQuery({
    queryKey: ['voucher', voucherId, 'payment-advice', lang ?? 'own'],
    queryFn: () => api<{ phone: string | null; text: string; lang?: ShareLang }>(`/api/vouchers/${voucherId}/payment-advice${langParam(lang)}`),
    retry: false,
    placeholderData: (prev) => prev,
  });
  if (!advice.data) return null;
  return (
    <>
      <a href={whatsappHref(advice.data.phone, advice.data.text)} target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: 'secondary' })}>
        <MessageCircle className="size-4" aria-hidden="true" />
        Send payment advice on WhatsApp
      </a>
      <ShareLangSwitch value={lang} shown={advice.data.lang} onChange={setLang} />
    </>
  );
}
