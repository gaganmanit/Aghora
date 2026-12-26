import { CREDIT_NOTE_GST_NOTE, ERROR_MESSAGES, formatINR, rupeesText } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { MessageCircle, Printer, Send } from 'lucide-react';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, buttonClass, formatDate, LoadingState, LogoMark, toast } from '../../components/ui';
import { useState } from 'react';
import { docSettings, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { whatsappHref } from '../../components/share';
import { statementWhatsAppHref, usePartyStatement } from '../reports/PartyStatementPage';
import type { BookingCredit } from './types';
import { beforeErpLine } from './BeforeErp';

/** GET /api/bookings/:id/stage-payments (Pass 8, 2.4). */
export interface DemandPayments {
  booking: { id: string; bookingNo: string; clientName: string; phone: string | null };
  asOf: string;
  balanceDuePaise: number;
  rows: Array<{
    /** Pass 12, 4.10: 'bill' for a works booking's running or final bill. */
    kind: 'stage' | 'extra' | 'bill';
    name: string;
    label: string;
    amountPaise: number;
    invoiceId: string | null;
    invoiceNo: string | null;
    demandedOn: string | null;
    dueDate: string | null;
    outstandingPaise: number;
    paid: boolean;
    overdue: boolean;
    /** Pass 11, 2.3: demanded before the ERP; left out by older servers. */
    beforeErp?: { docNo: string; date: string; receivedPaise: number; posted: boolean } | null;
  }>;
}

export interface ReminderText {
  text: string;
  phone: string | null;
}

/** The reminder on WhatsApp: the client's chat, or WhatsApp asks who to send it to. */
export const reminderHref = (r: ReminderText) => whatsappHref(r.phone, r.text);

export const reminderKey = (bookingId: string) => ['sales', 'reminder', bookingId] as const;

/** The reminder text for a booking; NOTHING_OVERDUE (409) is an answer, not a failure. */
export function useReminder(bookingId: string, enabled = true) {
  return useQuery({ queryKey: reminderKey(bookingId), queryFn: () => api<ReminderText>(`/api/bookings/${bookingId}/reminder-text`), retry: false, enabled });
}
/** The booking's demands and whether each is paid or overdue (Pass 8, 2.4). */
export function useStagePayments(bookingId: string, enabled = true) {
  return useQuery({ queryKey: ['sales', 'stage-payments', bookingId], queryFn: () => api<DemandPayments>(`/api/bookings/${bookingId}/stage-payments`), enabled });
}
export const nothingOverdue = (error: unknown) => error instanceof ApiError && error.code === 'NOTHING_OVERDUE';

const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
const num = `${cell} text-right tabular-nums whitespace-nowrap`;
const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500';
/** A client's statement covers the whole project, not one year. */
const FROM = '2000-04-01';

function paidLabel(r: DemandPayments['rows'][number]): string {
  // Pass 11, 2.3: a stage demanded before the ERP carries its old number and date.
  if (r.beforeErp) {
    const line = beforeErpLine(r.beforeErp);
    if (!r.beforeErp.posted) return `${line}. Waiting for the opening's approval`;
    return r.paid ? `${line}. Paid` : `${line}. ${rupeesText(r.outstandingPaise)} due${r.overdue ? ', overdue' : ''}`;
  }
  if (!r.invoiceId) return 'Not demanded';
  if (r.paid) return 'Paid';
  return `${rupeesText(r.outstandingPaise)} due${r.overdue ? ', overdue' : ''}`;
}

/**
 * Pass 8, 2.4: the client's statement for one booking's project: the ledger from Group 1's party
 * statement (demands, receipts and the running balance), the booking's demands and whether each is
 * paid, the balance due today, and Remind on WhatsApp when a demand is overdue.
 */
export function ClientStatementPage({ bookingId, clientId, projectId }: { bookingId: string; clientId: string; projectId?: string }) {
  const to = todayIst();
  // The client's whole account: demand invoices post to 1130 without a project, so a project filter
  // would show the receipts and drop the demands.
  const ledger = usePartyStatement(clientId, { from: FROM, to });
  const stages = useStagePayments(bookingId);
  const s = ledger.data;
  const p = stages.data;
  // Only an overdue stage has a reminder; with none the page says so without asking.
  const overdue = !!p?.rows.some((r) => r.overdue);
  const remind = useReminder(bookingId, overdue);
  // Pass 10, 2.2: the credits the client agreed, and how each was given.
  const credits = useQuery({ queryKey: ['sales', 'booking-credits', bookingId], queryFn: () => api<{ credits: BookingCredit[] }>(`/api/bookings/${bookingId}/credits`) });
  const agreed = (credits.data?.credits ?? []).filter((c) => c.status === 'agreed');
  const settings = useSettings();
  const company = settings.data ? docSettings(settings.data) : null;
  const quiet = (!!p && !overdue) || nothingOverdue(remind.error);
  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div>
          <BackLink to={`/bookings/${bookingId}`}>Back to the booking</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 preview. Print it, send the balance to confirm, or remind the client of an overdue demand.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {remind.data && (
            <a className={buttonClass({ variant: 'primary' })} href={reminderHref(remind.data)} target="_blank" rel="noopener noreferrer">
              <MessageCircle className="size-4" aria-hidden="true" />
              Remind on WhatsApp
            </a>
          )}
          {s && (
            <a className={buttonClass({ variant: 'secondary' })} href={statementWhatsAppHref(s)} target="_blank" rel="noopener noreferrer">
              <Send className="size-4" aria-hidden="true" />
              Send balance on WhatsApp
            </a>
          )}
          <Button variant="secondary" icon={Printer} onClick={() => window.print()} disabled={!s}>
            Print
          </Button>
        </div>
      </div>
      {quiet && <p role="status" className="rounded-lg bg-slate-50 p-3 text-sm text-slate-700 print:hidden">{ERROR_MESSAGES.NOTHING_OVERDUE}</p>}
      <ErrorBanner error={ledger.error ?? stages.error ?? settings.error ?? remind.error} shownBelow={['NOTHING_OVERDUE']} />
      {!s || !p ? (
        !ledger.error && !stages.error && <LoadingState />
      ) : (
        <article
          aria-label="Client statement"
          className="mx-auto max-w-[210mm] rounded-sm bg-white px-4 py-5 text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 sm:px-[12mm] sm:py-[11mm] print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
        >
          <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b-2 border-slate-900 pb-4">
            <div className="flex items-start gap-3">
              <LogoMark className="size-11 rounded-lg print:shadow-none" />
              <div>
                <h1 className="text-xl leading-tight font-bold tracking-tight">{company?.companyName}</h1>
                {company?.companyAddress && <p className="mt-0.5 whitespace-pre-line text-slate-700">{company.companyAddress}</p>}
              </div>
            </div>
            <div className="shrink-0 sm:text-right print:text-right">
              <p className="text-lg font-bold tracking-[0.12em] uppercase">Statement</p>
              <p className="text-slate-700">{p.booking.bookingNo} · as on {formatDate(to)}</p>
            </div>
          </header>
          <section className="mt-4 flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Client</h2>
              <p className="mt-1 text-[13.5px] font-semibold">{s.party.name}</p>
              {s.party.phone && <p className="text-slate-700">Phone: {s.party.phone}</p>}
            </div>
            <div className="text-right">
              <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Due today</p>
              <p className="text-lg font-bold tabular-nums">{p.balanceDuePaise > 0 ? `Balance due today ${rupeesText(p.balanceDuePaise)}` : 'Nothing due today'}</p>
            </div>
          </section>

          <div className="mt-4 overflow-x-auto print:overflow-visible">
            <table className="w-full min-w-[30rem] border-collapse print:min-w-0" aria-label={`Stages of ${p.booking.bookingNo}`}>
              <thead>
                <tr>
                  <th scope="col" className={head}>Stage</th>
                  <th scope="col" className={`${head} text-right`}>Amount</th>
                  <th scope="col" className={head}>Demanded</th>
                  <th scope="col" className={head}>Due</th>
                  <th scope="col" className={head}>Paid</th>
                </tr>
              </thead>
              <tbody>
                {p.rows.map((r, i) => (
                  <tr key={`${r.kind}-${i}`}>
                    <td className={cell}>{r.name}</td>
                    <td className={num}>{formatINR(r.amountPaise)}</td>
                    <td className={`${cell} tabular-nums whitespace-nowrap`}>{r.demandedOn ? formatDate(r.demandedOn) : ''}</td>
                    <td className={`${cell} tabular-nums whitespace-nowrap`}>{r.dueDate ? formatDate(r.dueDate) : ''}</td>
                    <td className={`${cell} ${r.overdue ? 'font-semibold text-red-700' : ''}`}>{paidLabel(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {agreed.length > 0 && (
            <>
              <h2 className="mt-5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Agreed credits</h2>
              <div className="mt-1 overflow-x-auto print:overflow-visible">
                <table className="w-full min-w-[30rem] border-collapse print:min-w-0" aria-label="Agreed credits">
                  <thead>
                    <tr>
                      <th scope="col" className={head}>Credit</th>
                      <th scope="col" className={`${head} text-right`}>Before GST</th>
                      <th scope="col" className={head}>Given by</th>
                    </tr>
                  </thead>
                  <tbody>
                    {agreed.map((c) => (
                      <tr key={c.id}>
                        <td className={cell}>CR-{c.creditNo}: {c.description}</td>
                        <td className={num}>{formatINR(c.amountPaise)}</td>
                        <td className={cell}>{c.state === 'credit_note' ? `Credit note ${c.creditNoteNo ?? '(in approval)'}` : c.state === 'on_demand' ? `Less on the ${c.stageName ?? 'last'} demand` : 'To come off the last demand'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-1 text-[11px] text-slate-500">{CREDIT_NOTE_GST_NOTE}</p>
            </>
          )}

          <h2 className="mt-5 text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Account</h2>
          <div className="mt-1 overflow-x-auto print:overflow-visible">
            <table className="w-full min-w-[34rem] border-collapse print:min-w-0" aria-label="Client account">
              <thead>
                <tr>
                  <th scope="col" className={head}>Date</th>
                  <th scope="col" className={head}>Document</th>
                  <th scope="col" className={head}>Particulars</th>
                  <th scope="col" className={`${head} text-right`}>Demanded</th>
                  <th scope="col" className={`${head} text-right`}>Received</th>
                  <th scope="col" className={`${head} text-right`}>Balance</th>
                </tr>
              </thead>
              <tbody>
                {s.rows.map((r, i) => (
                  <tr key={`${r.docNo}-${i}`}>
                    <td className={`${cell} whitespace-nowrap tabular-nums`}>{formatDate(r.date)}</td>
                    <td className={`${cell} whitespace-nowrap tabular-nums`}>{r.docNo}</td>
                    <td className={cell}>{r.narration}</td>
                    <td className={num}>{r.debitPaise ? formatINR(r.debitPaise) : ''}</td>
                    <td className={num}>{r.creditPaise ? formatINR(r.creditPaise) : ''}</td>
                    <td className={num}>{formatINR(r.balancePaise)}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className={cell} colSpan={5}>{s.closingPaise >= 0 ? 'Balance due from you' : 'Advance with us'}</td>
                  <td className={num}>{formatINR(Math.abs(s.closingPaise))}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="mt-6 text-[11px] text-slate-500">Please check this against your records and tell us of any difference.</p>
        </article>
      )}
    </div>
  );
}

/**
 * Remind on WhatsApp from a list row: the window opens on the tap (so the phone does not block it),
 * then goes to WhatsApp once the reminder text arrives.
 */
export function RemindButton({ bookingId, className }: { bookingId: string; className?: string }) {
  const [busy, setBusy] = useState(false);
  const remind = async () => {
    const win = window.open('', '_blank');
    if (win) win.opener = null;
    setBusy(true);
    try {
      const r = await api<ReminderText>(`/api/bookings/${bookingId}/reminder-text`);
      if (win) win.location.href = reminderHref(r);
      else window.location.href = reminderHref(r);
    } catch (error) {
      win?.close();
      toast.error(error instanceof ApiError ? error.message : 'Something went wrong. Check your connection and try again.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button size="sm" variant="secondary" icon={MessageCircle} loading={busy} className={className} onClick={(e) => { e.stopPropagation(); void remind(); }}>
      Remind on WhatsApp
    </Button>
  );
}
