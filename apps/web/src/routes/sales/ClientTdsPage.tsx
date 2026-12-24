import { can, formatINR, fyOf, TDS_SECTION_393_NOTE, tdsSectionLabel } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleCheck, Landmark, MessageCircle, ReceiptIndianRupee, SearchCheck, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { whatsappHref } from '../../components/share';
import { BackLink, Badge, Button, Card, DataTable, Dialog, Field, formatDate, Input, LoadingState, PageHeader, StatCard, Textarea, toast, type Column } from '../../components/ui';
import { todayIst } from '../../workflow';
import { FyPicker } from '../reports/controls';
import { compactINR, SALES_ROOT } from './types';

export interface ClientTdsLine {
  journalLineId: string;
  entryNo: string;
  date: string;
  quarter: string;
  amountPaise: number;
  narration: string;
  voucherId: string | null;
  voucherNo: string | null;
  bookingId: string | null;
  bookingNo: string | null;
  section: string | null;
  seen: { seenOn: string; seenPaise: number; note: string | null } | null;
  unmatchedPaise: number;
}
export interface ClientTdsQuarter { quarter: string; label: string; deductedPaise: number; seenPaise: number; unmatchedPaise: number; shareText: string | null; lines: ClientTdsLine[] }
export interface ClientTdsDeductor { partyId: string | null; name: string; pan: string | null; phone: string | null; deductedPaise: number; seenPaise: number; unmatchedPaise: number; quarters: ClientTdsQuarter[] }
export interface ClientTdsData { fy: string; from: string; to: string; note: string; openingPaise: number; deductors: ClientTdsDeductor[]; totalPaise: number; ledgerPaise: number }

const clientTdsKey = (fy: string) => [...SALES_ROOT, 'client-tds', fy] as const;

/** A section as shown: always with the section 393 note. */
const sectionText = (section: string | null) => (section ? tdsSectionLabel(section) : `No section named (${TDS_SECTION_393_NOTE})`);

/**
 * Pass 10, 2.4 (research A6): TDS clients deducted from us, by deductor, PAN and quarter, each
 * receipt ticked off against Form 168 (typed, not imported), with a WhatsApp ask for the
 * certificate. The list total is the 1180 TDS Receivable balance at the year's end.
 */
export function ClientTdsPage() {
  const me = useMe().data!;
  const [fy, setFy] = useState(fyOf(todayIst()));
  const [marking, setMarking] = useState<ClientTdsLine | null>(null);
  const q = useQuery({ queryKey: clientTdsKey(fy), queryFn: () => api<ClientTdsData>(`/api/client-tds?fy=${fy}`), placeholderData: (p) => p });
  const d = q.data;
  const canMark = can(me.role, 'gst.manage');
  const deducted = d ? d.deductors.reduce((s, x) => s + x.deductedPaise, 0) : 0;
  const seen = d ? d.deductors.reduce((s, x) => s + x.seenPaise, 0) : 0;
  const unmatched = d ? d.deductors.reduce((s, x) => s + x.unmatchedPaise, 0) : 0;

  const columns: Column<ClientTdsLine>[] = [
    { header: 'Date', cell: (l) => <span className="whitespace-nowrap tabular-nums">{formatDate(l.date)}</span> },
    {
      header: 'Receipt',
      cell: (l) => (
        <div className="min-w-32">
          {l.voucherId ? (
            <Link to="/vouchers/$id" params={{ id: l.voucherId }} className="font-medium text-blue-700 tabular-nums hover:underline">{l.voucherNo ?? l.entryNo}</Link>
          ) : (
            <span className="font-medium tabular-nums">{l.entryNo}</span>
          )}
          <p className="text-label text-slate-500">{l.bookingNo ?? l.narration}</p>
        </div>
      ),
    },
    { header: 'Section', hideOnSmall: true, cell: (l) => <span className="text-label text-slate-600">{sectionText(l.section)}</span> },
    { header: 'TDS', numeric: true, cell: (l) => formatINR(l.amountPaise) },
    { header: 'Seen in Form 168', cell: (l) => <SeenText l={l} /> },
    { header: 'Unmatched', numeric: true, cell: (l) => (l.unmatchedPaise ? <span className="font-medium text-amber-700">{formatINR(l.unmatchedPaise)}</span> : <span className="text-slate-300">—</span>) },
    {
      header: 'Mark',
      srOnlyHeader: true,
      width: '1px',
      cell: (l) => (canMark && l.amountPaise > 0 ? <Button size="sm" variant="secondary" icon={SearchCheck} onClick={() => setMarking(l)}>{l.seen ? 'Change' : 'Seen'}</Button> : null),
    },
  ];

  return (
    <div>
      <BackLink to="/receivables">Receivables</BackLink>
      <PageHeader title="TDS deducted from us" description={d?.note ?? `Form 168 (earlier 26AS). ${TDS_SECTION_393_NOTE}.`} actions={<FyPicker value={fy} onChange={setFy} />} />
      <ErrorBanner error={q.error} />
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Deducted by clients" icon={ReceiptIndianRupee} tone="blue" loading={!d} value={d ? compactINR(deducted) : ''} sub={d ? `${d.deductors.length} deductors` : undefined} />
        <StatCard label="Seen in Form 168" icon={CircleCheck} tone="green" loading={!d} value={d ? compactINR(seen) : ''} />
        <StatCard label="Not yet seen" icon={TriangleAlert} tone={unmatched > 0 ? 'amber' : 'slate'} loading={!d} value={d ? compactINR(unmatched) : ''} sub="Ask the client for the certificate" />
        <StatCard label="TDS Receivable (1180)" icon={Landmark} tone="violet" loading={!d} value={d ? compactINR(d.ledgerPaise) : ''} sub={d ? `Balance on ${formatDate(d.to)}` : undefined} />
      </div>
      {!d && !q.error && <LoadingState />}
      {d && (
        <div className="space-y-4">
          {d.openingPaise !== 0 && <p className="text-sm text-slate-600">Brought forward from earlier years: {formatINR(d.openingPaise)}</p>}
          {d.deductors.length === 0 && (
            <Card>
              <p className="text-sm text-slate-500">No client deducted TDS in FY 20{d.fy}.</p>
            </Card>
          )}
          {d.deductors.map((x) => (
            <Card
              key={x.partyId ?? 'none'}
              aria-label={x.name}
              title={x.name}
              description={x.partyId ? (x.pan ? `PAN ${x.pan}` : 'PAN missing') : 'A TDS entry with no client named. Correct the entry so the deductor is known.'}
              actions={<span className="text-sm font-semibold tabular-nums">{formatINR(x.deductedPaise)}</span>}
            >
              <div className="space-y-4">
                {x.quarters.map((qt) => (
                  <section key={qt.quarter} aria-label={`${x.name}, ${qt.label}`} className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-semibold text-slate-900">{qt.label}</h3>
                        <span className="text-sm tabular-nums">{formatINR(qt.deductedPaise)}</span>
                        {qt.unmatchedPaise > 0 ? <Badge tone="amber" size="sm">Not seen {formatINR(qt.unmatchedPaise)}</Badge> : <Badge tone="green" size="sm" dot>All seen</Badge>}
                      </div>
                      {qt.shareText && qt.unmatchedPaise > 0 && (
                        <a href={whatsappHref(x.phone, qt.shareText)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700 hover:underline">
                          <MessageCircle className="size-4" aria-hidden="true" />
                          Ask for the certificate
                        </a>
                      )}
                    </div>
                    <DataTable
                      bare
                      label={`TDS lines, ${x.name}, ${qt.label}`}
                      columns={columns}
                      rows={qt.lines}
                      rowKey={(l) => l.journalLineId}
                      mobileCard={(l) => (
                        <div className="space-y-1.5">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <p className="font-medium tabular-nums">{l.voucherNo ?? l.entryNo}</p>
                              <p className="text-label text-slate-500">{formatDate(l.date)} · {l.bookingNo ?? l.narration}</p>
                            </div>
                            <p className="font-semibold tabular-nums">{formatINR(l.amountPaise)}</p>
                          </div>
                          <p className="text-label text-slate-600">{sectionText(l.section)}</p>
                          <div className="flex items-center justify-between gap-2">
                            <SeenText l={l} />
                            {canMark && l.amountPaise > 0 && <Button size="sm" variant="secondary" icon={SearchCheck} onClick={() => setMarking(l)}>{l.seen ? 'Change' : 'Seen'}</Button>}
                          </div>
                        </div>
                      )}
                    />
                  </section>
                ))}
              </div>
            </Card>
          ))}
          <p className="text-right text-sm font-semibold tabular-nums">
            List total {formatINR(d.totalPaise)}
            {d.totalPaise === d.ledgerPaise ? ', equal to the 1180 balance' : `, but the 1180 balance is ${formatINR(d.ledgerPaise)}`}
          </p>
        </div>
      )}
      {marking && <SeenDialog line={marking} fy={fy} onClose={() => setMarking(null)} />}
    </div>
  );
}

function SeenText({ l }: { l: ClientTdsLine }) {
  if (l.amountPaise <= 0) return <span className="text-label text-slate-500">Reversal</span>;
  if (!l.seen) return <span className="text-label text-slate-500">Not seen</span>;
  return (
    <span className="text-label text-slate-700">
      {formatINR(l.seen.seenPaise)} on {formatDate(l.seen.seenOn)}
      {l.seen.note && <span className="block text-slate-500">{l.seen.note}</span>}
    </span>
  );
}

function SeenDialog({ line, fy, onClose }: { line: ClientTdsLine; fy: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [seenOn, setSeenOn] = useState(line.seen?.seenOn ?? todayIst());
  const [amount, setAmount] = useState<number | null>(line.seen?.seenPaise ?? line.amountPaise);
  const [note, setNote] = useState(line.seen?.note ?? '');
  const save = useMutation({
    mutationFn: () => api<ClientTdsData>(`/api/client-tds/${line.journalLineId}/seen`, { method: 'POST', body: { seenOn, seenPaise: amount, note: note.trim() || null } }),
    onSuccess: (data) => {
      qc.setQueryData(clientTdsKey(fy), data);
      toast.success('Marked as seen in Form 168');
      onClose();
    },
  });
  return (
    <Dialog
      title="Seen in Form 168?"
      description={`${line.voucherNo ?? line.entryNo}: TDS ${formatINR(line.amountPaise)} on ${formatDate(line.date)}. Type what Form 168 shows for this receipt.`}
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button icon={CircleCheck} loading={save.isPending} disabled={!amount || amount <= 0 || !seenOn} onClick={() => save.mutate()}>Save</Button></>}
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Seen on"><Input aria-label="Seen on" type="date" value={seenOn} max={todayIst()} onChange={(e) => setSeenOn(e.target.value)} /></Field>
        <Field label="Amount in Form 168" hint={`Not more than ${formatINR(line.amountPaise)}`}><MoneyInput aria-label="Amount in Form 168" value={amount} onChange={setAmount} /></Field>
        <Field label="Note" hint="Optional"><Textarea aria-label="Note" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
    </Dialog>
  );
}
