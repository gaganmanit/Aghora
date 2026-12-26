import type { CashWarning } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { CashWarnings } from '../vouchers/CashWarning';
import { bookingKey } from './types';

/**
 * Pass 9, 2.8: a booking receipt not yet posted reads its voucher's cash warnings (Group 1's 1.2),
 * so cash of ₹2 lakh or more from the client is flagged on the booking before it is submitted.
 */
export function ReceiptCashWarning({ bookingId, voucherId }: { bookingId: string; voucherId: string }) {
  const q = useQuery({
    queryKey: [...bookingKey(bookingId), 'voucher', voucherId, 'cash-warnings'],
    queryFn: () => api<{ cashWarnings?: CashWarning[] }>(`/api/vouchers/${voucherId}`),
    select: (v) => v.cashWarnings?.filter((w) => w.kind === 'receipt'),
  });
  if (!q.data?.length) return null;
  return (
    <div className="basis-full [&>section]:mb-0">
      <CashWarnings warnings={q.data} />
    </div>
  );
}
