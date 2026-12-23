import { can } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { MessageCircle } from 'lucide-react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { whatsappHref } from '../../components/share';
import { buttonClass } from '../../components/ui';
import { SALES_ROOT } from './types';

/**
 * Pass 9, 2.1: WhatsApp beside Call. It opens a chat with the lead (wa.me, no text) and, for
 * someone who may write to leads, logs "Opened WhatsApp" on the lead's activity.
 */
export function LeadWhatsApp({ leadId, phone, label, size, className }: { leadId: string; phone: string | null; label?: string; size?: 'sm'; className?: string }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const log = useMutation({
    mutationFn: () => api(`/api/leads/${leadId}/activities`, { method: 'POST', body: { kind: 'whatsapp', body: 'Opened WhatsApp' } }),
    onSettled: () => qc.invalidateQueries({ queryKey: SALES_ROOT }),
  });
  return (
    <a
      href={whatsappHref(phone, '')}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className={buttonClass({ variant: 'secondary', size, className })}
      onClick={() => {
        if (me && can(me.role, 'crm.manage')) log.mutate();
      }}
    >
      <MessageCircle className={size === 'sm' ? 'size-3.5' : 'size-4'} aria-hidden="true" />
      WhatsApp
    </a>
  );
}
