import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { FileText, MessageCircle, Printer } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { BackLink, Button, buttonClass, Card, formatDate, LoadingState, LogoMark } from '../../components/ui';
import { docSettings, useSettings } from '../../masterData';
import { todayIst } from '../../workflow';
import { RangePicker } from './controls';
import { fyStart, type Range } from './params';

/**
 * Pass 8, 1.8: a party's statement (GET /api/parties/:id/statement). Group 2 uses this page and
 * `statementWhatsAppHref` for clients.
 */
export interface PartyStatement {
  party: { id: string; name: string; type: string; phone: string | null };
  from: string;
  to: string;
  openingPaise: number;
  rows: Array<{ date: string; docNo: string; narration: string; debitPaise: number; creditPaise: number; balancePaise: number }>;
  closingPaise: number;
  side: 'we_owe' | 'they_owe';
  /** Review M-7: of what we owe, the contractor's retention held, not yet due. */
  retentionHeldPaise?: number;
  open: Array<{ id: string; docNo: string | null; date: string; dueDate: string; outstandingPaise: number; projectName: string | null }>;
}

export const partyStatementKey = (id: string, from: string, to: string) => ['party-statement', id, from, to] as const;

export function usePartyStatement(id: string, range: Range, projectId?: string) {
  const qs = new URLSearchParams({ from: range.from, to: range.to, ...(projectId ? { projectId } : {}) });
  return useQuery({ queryKey: [...partyStatementKey(id, range.from, range.to), projectId ?? null], queryFn: () => api<PartyStatement>(`/api/parties/${id}/statement?${qs}`) });
}

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

/** "We owe ₹25,032", "They owe ₹3,00,000" or "Settled". */
export function balanceLabel(s: Pick<PartyStatement, 'closingPaise' | 'side'>): string {
  if (s.closingPaise === 0) return 'Settled';
  return `${s.side === 'we_owe' ? 'We owe' : 'They owe'} ${rupees(Math.abs(s.closingPaise))}`;
}

/** "Of which retention held ₹45,000, not yet due", when some of what we owe is retention. */
export function retentionNote(s: Pick<PartyStatement, 'side' | 'retentionHeldPaise'>): string | null {
  return s.side === 'we_owe' && (s.retentionHeldPaise ?? 0) > 0 ? `Of which retention held ${rupees(s.retentionHeldPaise!)}, not yet due` : null;
}

/** Indian mobile number for wa.me (91 and ten digits), or null. */
export function waNumber(phone: string | null): string | null {
  const d = (phone ?? '').replace(/\D/g, '');
  if (d.length === 10) return `91${d}`;
  if (d.length === 12 && d.startsWith('91')) return d;
  if (d.length === 11 && d.startsWith('0')) return `91${d.slice(1)}`;
  return null;
}

/** The balance confirmation to send the party, on WhatsApp; without a phone WhatsApp asks who to send it to. */
export function statementWhatsAppHref(s: Pick<PartyStatement, 'party' | 'to' | 'closingPaise' | 'side' | 'retentionHeldPaise'>): string {
  // Review M-7: retention held is owed but not yet due, so it is not "payable to you".
  const held = s.side === 'we_owe' ? Math.min(s.retentionHeldPaise ?? 0, Math.abs(s.closingPaise)) : 0;
  const amount = rupees(Math.abs(s.closingPaise) - held);
  const text =
    s.closingPaise === 0
      ? `Balance as per our books on ${formatDate(s.to)}: nil. Please confirm.`
      : held > 0
        ? `Balance as per our books on ${formatDate(s.to)}: ${amount} payable to you, and ${rupees(held)} retention held, not yet due. Please confirm.`
        : `Balance as per our books on ${formatDate(s.to)}: ${amount} ${s.side === 'we_owe' ? 'payable to you' : 'due from you'}. Please confirm.`;
  const n = waNumber(s.party.phone);
  return `https://wa.me/${n ?? ''}?text=${encodeURIComponent(text)}`;
}

const cell = 'border border-slate-300 px-2.5 py-1.5 align-top print:border-slate-500';
const num = `${cell} text-right tabular-nums whitespace-nowrap`;
const head = 'border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold tracking-wide text-slate-700 uppercase print:border-slate-500';
const amt = (paise: number) => (paise ? formatINR(paise) : '');
const bal = (paise: number, side: 'credit' | 'debit') => (paise === 0 ? '₹0.00' : `${formatINR(Math.abs(paise))} ${paise > 0 ? (side === 'credit' ? 'Cr' : 'Dr') : side === 'credit' ? 'Dr' : 'Cr'}`);

/** A4 statement of account with the running balance, for print and for WhatsApp. */
export function PartyStatementPage({ id }: { id: string }) {
  const search = useSearch({ strict: false }) as { from?: string; to?: string; projectId?: string };
  const navigate = useNavigate();
  const to = search.to ?? todayIst();
  const range = { from: search.from ?? fyStart(to), to };
  const q = usePartyStatement(id, range, search.projectId);
  const settings = useSettings();
  const s = q.data;
  const company = settings.data ? docSettings(settings.data) : null;
  // A supplier's balance is a credit on our books; a client's a debit.
  const natural = s?.party.type === 'client' ? 'debit' : 'credit';
  const back = s?.party.type === 'vendor' ? `/vendors/${id}` : s?.party.type === 'contractor' ? `/contractors/${id}` : '/reports';

  return (
    <div className="space-y-5 print:space-y-0">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <div>
          <BackLink to={back}>Back</BackLink>
          <p className="mt-1 text-sm text-slate-500">A4 preview. Print it, or send the balance on WhatsApp for the party to confirm.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {s && (
            <a className={buttonClass({ variant: 'secondary' })} href={statementWhatsAppHref(s)} target="_blank" rel="noopener noreferrer">
              <MessageCircle className="size-4" aria-hidden="true" />
              Send on WhatsApp
            </a>
          )}
          <Button icon={Printer} onClick={() => window.print()} disabled={!s}>
            Print
          </Button>
        </div>
      </div>
      <Card className="print:hidden" bodyClassName="flex flex-wrap items-end gap-3 p-4" flush>
        <RangePicker value={range} onChange={(r) => void navigate({ to: '/parties/$id/statement', params: { id }, search: { ...search, ...r } as never, replace: true })} />
      </Card>
      <ErrorBanner error={q.error ?? settings.error} />
      {!s ? (
        !q.error && <LoadingState />
      ) : (
        <article
          aria-label="Statement of account"
          className="mx-auto max-w-[210mm] rounded-sm bg-white px-4 py-5 sm:px-[12mm] sm:py-[11mm] text-[12.5px] leading-snug text-slate-900 shadow-pop ring-1 ring-slate-200 print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0"
        >
          <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-b-2 border-slate-900 pb-4">
            <div className="flex items-start gap-3">
              <LogoMark className="size-11 rounded-lg print:shadow-none" />
              <div>
                <h1 className="text-xl leading-tight font-bold tracking-tight">{company?.companyName}</h1>
                {company?.companyAddress && <p className="mt-0.5 whitespace-pre-line text-slate-700">{company.companyAddress}</p>}
                {company?.companyGstin && <p className="mt-1 font-medium">GSTIN: {company.companyGstin}</p>}
              </div>
            </div>
            <div className="shrink-0 sm:text-right print:text-right">
              <p className="text-lg font-bold tracking-[0.12em] uppercase">Statement of account</p>
              <p className="text-slate-700">
                {formatDate(s.from)} – {formatDate(s.to)}
              </p>
            </div>
          </header>
          <section className="mt-4 flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">Party</h2>
              <p className="mt-1 text-[13.5px] font-semibold">{s.party.name}</p>
              {s.party.phone && <p className="text-slate-700">Phone: {s.party.phone}</p>}
            </div>
            <div className="text-right">
              <p className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{s.closingPaise === 0 ? 'Balance' : s.side === 'we_owe' ? 'We owe' : 'They owe'}</p>
              <p className="text-lg font-bold tabular-nums">{s.closingPaise === 0 ? 'Settled' : rupees(Math.abs(s.closingPaise))}</p>
              {retentionNote(s) && <p className="text-slate-600">{retentionNote(s)}</p>}
            </div>
          </section>
          {/* On a phone the A4 table scrolls inside the sheet instead of widening the page. */}
          <div className="mt-4 overflow-x-auto print:overflow-visible">
            <table className="w-full min-w-[34rem] border-collapse print:min-w-0" aria-label="Statement of account">
              <thead>
                <tr>
                  <th scope="col" className={head}>Date</th>
                  <th scope="col" className={head}>Document</th>
                  <th scope="col" className={head}>Particulars</th>
                  <th scope="col" className={`${head} text-right`}>Debit</th>
                  <th scope="col" className={`${head} text-right`}>Credit</th>
                  <th scope="col" className={`${head} text-right`}>Balance</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className={cell}>{formatDate(s.from)}</td>
                  <td className={cell} />
                  <td className={`${cell} font-medium`}>Opening balance</td>
                  <td className={num} />
                  <td className={num} />
                  <td className={num}>{bal(s.openingPaise, natural)}</td>
                </tr>
                {s.rows.map((r, i) => (
                  <tr key={`${r.docNo}-${i}`}>
                    <td className={`${cell} whitespace-nowrap tabular-nums`}>{formatDate(r.date)}</td>
                    <td className={`${cell} whitespace-nowrap tabular-nums`}>{r.docNo}</td>
                    <td className={cell}>{r.narration}</td>
                    <td className={num}>{amt(r.debitPaise)}</td>
                    <td className={num}>{amt(r.creditPaise)}</td>
                    <td className={num}>{bal(r.balancePaise, natural)}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className={cell}>{formatDate(s.to)}</td>
                  <td className={cell} />
                  <td className={cell}>Closing balance</td>
                  <td className={num} />
                  <td className={num} />
                  <td className={num}>
                    <span>{formatINR(Math.abs(s.closingPaise))}</span> {s.closingPaise === 0 ? '' : s.side === 'we_owe' ? 'payable' : 'due'}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          {s.open.length > 0 && (
            <section className="mt-5">
              <h2 className="text-[11px] font-semibold tracking-wide text-slate-500 uppercase">{s.party.type === 'client' ? 'Invoices not yet paid' : 'Bills not yet paid'}</h2>
              <table className="mt-1 w-full border-collapse" aria-label="Still open">
                <thead>
                  <tr>
                    <th scope="col" className={head}>Document</th>
                    <th scope="col" className={head}>Date</th>
                    <th scope="col" className={head}>Due</th>
                    <th scope="col" className={`${head} text-right`}>Unpaid</th>
                  </tr>
                </thead>
                <tbody>
                  {s.open.map((d) => (
                    <tr key={d.id}>
                      <td className={cell}>{d.docNo ?? '—'}</td>
                      <td className={`${cell} tabular-nums`}>{formatDate(d.date)}</td>
                      <td className={`${cell} tabular-nums`}>{formatDate(d.dueDate)}</td>
                      <td className={num}>{formatINR(d.outstandingPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
          <p className="mt-6 text-[11px] text-slate-500">Please check this against your books and tell us of any difference.</p>
        </article>
      )}
    </div>
  );
}

/**
 * "We owe ₹25,032" (this financial year to today) and a link to the statement, for a party's
 * page. Group 3 uses it on the contractor page.
 */
export function PartyBalance({ partyId }: { partyId: string }) {
  const to = todayIst();
  const q = usePartyStatement(partyId, { from: fyStart(to), to });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {q.data && <span className="text-sm font-semibold text-slate-900 tabular-nums">{balanceLabel(q.data)}</span>}
      {q.data && retentionNote(q.data) && <span className="text-label text-slate-500">{retentionNote(q.data)}</span>}
      <Link to="/parties/$id/statement" params={{ id: partyId }} className={buttonClass({ variant: 'secondary', size: 'sm' })}>
        <FileText className="size-4" aria-hidden="true" />
        Statement
      </Link>
    </div>
  );
}
