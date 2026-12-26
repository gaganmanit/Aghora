import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Building2, Check } from 'lucide-react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, formatDate, toast } from '../../components/ui';
import { quoteKey, type QuoteDetail } from './types';

/** The settings screen is mounted from the router's screen list, so its path is a plain string here. */
const SETTINGS_PATH: string = '/settings';

/** Whether this user could approve the quotation (the server checks again). */
const mayApprove = (quote: QuoteDetail, me: { id: string; role: string }) =>
  (me.role === 'owner' || me.role === 'manager') && (me.id !== quote.createdBy || me.role === 'owner');

/**
 * Pass 11, 2.1: what Settings > Company lacks before this quotation goes out. A missing address
 * stops approval; a missing GSTIN on a quotation that adds GST needs its approver to confirm it.
 * Each gap is named once here; the refusal itself comes from the approval step.
 */
export function QuotationCompanyNotice({ quote }: { quote: QuoteDetail }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const confirm = useMutation({
    mutationFn: () => api<QuoteDetail>(`/api/quotations/${quote.id}/confirm-no-gstin`, { method: 'POST', body: {} }),
    onSuccess: async (saved) => {
      qc.setQueryData(quoteKey(saved.id), saved);
      toast.success('Confirmed: it goes out without a GSTIN');
    },
  });
  const missing = quote.companyMissing ?? [];
  if (missing.length === 0) return null;
  const address = missing.includes('COMPANY_ADDRESS_MISSING');
  const gstin = missing.includes('COMPANY_GSTIN_MISSING');
  const confirmed = !!quote.gstinMissingOkAt;
  const canConfirm = gstin && !confirmed && quote.status === 'submitted' && !!me && mayApprove(quote, me);
  return (
    <Callout
      tone="warning"
      icon={Building2}
      title="Settings > Company is missing what goes on this quotation"
      action={
        <>
          <Link to={SETTINGS_PATH} hash="settings-company" className="text-sm font-medium text-blue-700 underline-offset-2 hover:underline">
            Open Settings &gt; Company
          </Link>
          {canConfirm && (
            <Button size="sm" variant="secondary" icon={Check} loading={confirm.isPending} onClick={() => confirm.mutate()}>
              Confirm it goes out without a GSTIN
            </Button>
          )}
        </>
      }
    >
      <ul className="list-disc space-y-0.5 pl-5">
        {address && <li>The firm's address: not entered. Approval waits for it.</li>}
        {gstin && (
          <li>
            The firm's GSTIN: not entered, and this quotation adds GST.{' '}
            {confirmed
              ? `Confirmed to go out without one${quote.gstinMissingOkAt ? ` on ${formatDate(new Date(quote.gstinMissingOkAt).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }))}` : ''}.`
              : 'The approver confirms it goes out without one.'}{' '}
            CA to confirm whether a firm without a GSTIN may show GST on a quotation.
          </li>
        )}
      </ul>
      <ErrorBanner error={confirm.error} />
    </Callout>
  );
}
