import { can, COMPLIANCE_KIND_LABEL, COMPLIANCE_KIND_SHORT, COMPLIANCE_NOTE, formatINR, periodLabel, TDS_CERTIFICATE_FORM_NOTE, TDS_SECTION_393_NOTE, TDS_STATEMENT_FORM_NOTE, type ComplianceKind } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CalendarClock, CircleCheckBig, FileWarning } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Dialog, Field, formatDate, Input, Textarea, type BadgeTone } from '../../components/ui';
import { todayIst } from '../../workflow';
import { OwnDates } from './OwnDates';

/** Pass 8, 4.6: one return or deposit, with the filing record that alone may call it filed. */
export interface DueWithFiling {
  kind: ComplianceKind;
  period: string;
  /** Null for a quarterly GST return whose day is not entered in Settings (Pass 9, 4.5). */
  dueOn: string | null;
  note?: string;
  filed: { filedOn: string; reference: string; filedByName: string | null } | null;
  /** Pass 10, 4.6: a quarter's TDS certificates, given one by one. */
  certificates?: { total: number; open: number; statementFiled: boolean; listNotMade?: boolean };
  /** Pass 10, 4.7: advance tax due by this instalment, from the CA's estimate. */
  amountPaise?: number | null;
  /** Pass 11, 4.10: before the upgrade month, from a registration date; no filing recorded. */
  notRecorded?: boolean;
}

export const COMPLIANCE_KEY = ['compliance'] as const;
/** "Nov 2026" for 2026-11; "Oct to Dec 2026 (Q3)" for a quarter (Pass 9, 4.5). */
export const periodText = periodLabel;
const itemName = (d: Pick<DueWithFiling, 'kind' | 'period'>) => `${COMPLIANCE_KIND_SHORT[d.kind]} for ${periodText(d.period)}`;
const paidKind = (kind: ComplianceKind) => kind === 'tds_deposit' || kind === 'advance_tax';
const refName = (kind: ComplianceKind) => (paidKind(kind) ? 'challan' : kind === 'tds_return' ? 'token' : 'ARN');
/** The reference a filing takes: a deposit's challan, a TDS statement's token number, a return's ARN. */
const refLabel = (kind: ComplianceKind) => (paidKind(kind) ? 'Challan (CIN)' : kind === 'tds_return' ? 'Token number' : 'ARN');
/** Pass 9, 4.5: what each kind needs the CA to confirm, under its name. */
const kindNote = (kind: ComplianceKind) =>
  kind === 'tds_deposit' ? TDS_SECTION_393_NOTE : kind === 'tds_return' ? TDS_STATEMENT_FORM_NOTE : kind === 'tds_certificate' ? TDS_CERTIFICATE_FORM_NOTE : kind === 'advance_tax' ? COMPLIANCE_KIND_LABEL.advance_tax : null;
/** Pass 10, 4.12: the GST page's month for a GSTR-3B period (a quarter's last month). */
export const setOffMonth = (period: string) => {
  const q = /^(\d{4})-Q([1-4])$/.exec(period);
  if (!q) return period;
  const fy = Number(q[1]);
  return { '1': `${fy}-06`, '2': `${fy}-09`, '3': `${fy}-12`, '4': `${fy + 1}-03` }[q[2] as '1']!;
};

/**
 * The state of one item, from the filing record only: a return is "Filed" only when someone has
 * recorded its ARN; otherwise, once the date has passed, the portal is the place to check.
 */
export function dueState(d: DueWithFiling, today: string): { text: string; tone: BadgeTone } {
  // Pass 11, 4.10: a month before the upgrade, tracked from a registration date, and not filed yet.
  if (!d.filed && d.notRecorded) return { text: 'Not recorded', tone: 'red' };
  if (!d.filed && d.dueOn === null) return { text: d.note ?? 'Enter the quarterly days in Settings', tone: 'amber' };
  if (d.filed && d.kind === 'tds_certificate') return { text: `All given, last on ${formatDate(d.filed.filedOn)}: ${d.filed.reference}`, tone: 'green' };
  if (d.filed) return { text: `${d.kind === 'tds_deposit' ? 'Deposited' : d.kind === 'advance_tax' ? 'Paid' : 'Filed'} ${formatDate(d.filed.filedOn)}, ${refName(d.kind)} ${d.filed.reference}`, tone: 'green' };
  const dueOn = d.dueOn ?? '';
  if (dueOn < today) return { text: `Due ${formatDate(dueOn)}: date passed, check the portal`, tone: 'red' };
  return { text: `Due ${formatDate(dueOn)}`, tone: dueOn <= addDays(today, 3) ? 'amber' : 'slate' };
}
function addDays(iso: string, n: number) {
  const t = new Date(`${iso}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

function MarkFiled({ item, onClose }: { item: DueWithFiling; onClose: () => void }) {
  const qc = useQueryClient();
  const [filedOn, setFiledOn] = useState('');
  const [reference, setReference] = useState('');
  const save = useMutation({
    mutationFn: () => api('/api/compliance/filings', { method: 'POST', body: { kind: item.kind, period: item.period, filedOn, reference: reference.trim() } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: COMPLIANCE_KEY });
      await qc.invalidateQueries({ queryKey: ['escalations'] });
      onClose();
    },
  });
  const label = refLabel(item.kind);
  return (
    <Dialog
      title={`Mark ${itemName(item)} ${item.kind === 'tds_deposit' ? 'deposited' : item.kind === 'advance_tax' ? 'paid' : 'filed'}`}
      description="Enter the date and the reference from the portal. Only the owner can correct it later."
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!filedOn || reference.trim().length < 3} onClick={() => save.mutate()}>
            Save filing
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Filed on" required>
          <Input type="date" max={todayIst()} value={filedOn} onChange={(e) => setFiledOn(e.target.value)} />
        </Field>
        <Field label={label} required>
          <Input value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

/** Review M-14: the owner corrects a wrong ARN, challan or date, or removes a filing marked by mistake. Both are audited with the reason. */
function CorrectFiling({ item, onClose }: { item: DueWithFiling & { filed: NonNullable<DueWithFiling['filed']> }; onClose: () => void }) {
  const qc = useQueryClient();
  const [filedOn, setFiledOn] = useState(item.filed.filedOn);
  const [reference, setReference] = useState(item.filed.reference);
  const [reason, setReason] = useState('');
  const url = `/api/compliance/filings/${item.kind}/${item.period}`;
  const done = async () => {
    await qc.invalidateQueries({ queryKey: COMPLIANCE_KEY });
    await qc.invalidateQueries({ queryKey: ['escalations'] });
    onClose();
  };
  const save = useMutation({ mutationFn: () => api(url, { method: 'PATCH', body: { filedOn, reference: reference.trim(), reason: reason.trim() } }), onSuccess: done });
  const remove = useMutation({ mutationFn: () => api(`${url}/remove`, { method: 'POST', body: { reason: reason.trim() } }), onSuccess: done });
  const label = refLabel(item.kind);
  const hasReason = reason.trim().length >= 3;
  const changed = filedOn !== item.filed.filedOn || reference.trim() !== item.filed.reference;
  return (
    <Dialog
      title={`Correct ${itemName(item)}`}
      description="Fix a wrong date or reference, or remove a filing marked by mistake so it can be marked again. The reason is kept in the audit log."
      onClose={onClose}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" loading={remove.isPending} disabled={!hasReason || save.isPending} onClick={() => remove.mutate()}>
            Remove filing
          </Button>
          <Button loading={save.isPending} disabled={!hasReason || !changed || !filedOn || reference.trim().length < 3 || remove.isPending} onClick={() => save.mutate()}>
            Save correction
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error ?? remove.error} />
        <Field label="Filed on" required>
          <Input type="date" max={todayIst()} value={filedOn} onChange={(e) => setFiledOn(e.target.value)} />
        </Field>
        <Field label={label} required>
          <Input value={reference} maxLength={60} onChange={(e) => setReference(e.target.value)} />
        </Field>
        <Field label="Reason" required>
          <Textarea value={reason} maxLength={300} rows={2} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}

/**
 * Pass 8, 4.6 (research D2), Pass 9, 4.5: return and deposit dates for the last three months, and the quarters ending in them.
 * Pass 11, 4.10: tracked from the registration dates, so an earlier month not filed stays listed as "Not recorded".
 */
export function DueDatesCard() {
  const me = useMe().data;
  const today = todayIst();
  const [marking, setMarking] = useState<DueWithFiling | null>(null);
  const [correcting, setCorrecting] = useState<(DueWithFiling & { filed: NonNullable<DueWithFiling['filed']> }) | null>(null);
  // Pass 11, 4.10: the list as tracked (from the registration dates), last three months and anything not filed.
  const due = useQuery({ queryKey: [...COMPLIANCE_KEY, 'due', 'tracked'], queryFn: () => api<DueWithFiling[]>('/api/compliance/due'), enabled: !!me && can(me.role, 'reports.view') });
  if (!me || !can(me.role, 'reports.view')) return null;
  const canMark = can(me.role, 'gst.manage');
  const canCorrect = me.role === 'owner';
  const rows = [...(due.data ?? [])].sort((a, b) => (b.dueOn ?? '9999').localeCompare(a.dueOn ?? '9999'));
  return (
    <section id="due-dates" aria-labelledby="due-dates-title" className="rounded-xl border border-slate-200 bg-white p-4">
      <h2 id="due-dates-title" className="flex items-center gap-2 text-base font-semibold text-slate-900">
        <CalendarClock className="size-4 text-slate-400" aria-hidden="true" /> Due dates
      </h2>
      <p className="mt-0.5 text-label text-slate-500">{COMPLIANCE_NOTE}</p>
      <ErrorBanner error={due.error} />
      <ul className="mt-3 divide-y divide-slate-100">
        {rows.map((d) => {
          const state = dueState(d, today);
          return (
            <li key={`${d.kind}:${d.period}`} aria-label={itemName(d)} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">{itemName(d)}</p>
                {kindNote(d.kind) && <p className="text-label text-slate-500">{kindNote(d.kind)}</p>}
                {d.kind === 'advance_tax' && !d.filed && (
                  <p className="text-label text-slate-700">{d.amountPaise != null ? `${formatINR(d.amountPaise)} in all by this date` : d.note}</p>
                )}
                <Badge tone={state.tone} size="sm" dot>
                  {state.text}
                </Badge>
              </div>
              {d.kind === 'gstr3b' && d.filed && (
                <Link to="/gst" search={{ period: setOffMonth(d.period) } as never} className="text-sm font-medium text-blue-700 hover:underline" aria-label={`Set off and pay for ${itemName(d)}`}>
                  Set off and pay
                </Link>
              )}
              {d.kind === 'tds_certificate' && (
                <Link to="/escalations/tds-certificates" search={{ quarter: d.period } as never} className="text-sm font-medium text-blue-700 hover:underline">
                  {d.certificates?.listNotMade ? 'List not made yet' : d.certificates ? `${d.certificates.open} of ${d.certificates.total} to give` : 'Certificates'}
                </Link>
              )}
              {!d.filed && canMark && d.dueOn !== null && d.kind !== 'tds_certificate' && (
                <Button size="sm" variant="secondary" aria-label={`Mark ${itemName(d)} ${d.kind === 'tds_deposit' ? 'deposited' : d.kind === 'advance_tax' ? 'paid' : 'filed'}`} onClick={() => setMarking(d)}>
                  {d.kind === 'tds_deposit' ? 'Mark deposited' : d.kind === 'advance_tax' ? 'Mark paid' : 'Mark filed'}
                </Button>
              )}
              {d.filed && canCorrect && d.kind !== 'tds_certificate' && (
                <Button size="sm" variant="ghost" aria-label={`Correct ${itemName(d)}`} onClick={() => setCorrecting({ ...d, filed: d.filed! })}>
                  Correct
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <OwnDates />
      {marking && <MarkFiled item={marking} onClose={() => setMarking(null)} />}
      {correcting && <CorrectFiling key={`${correcting.kind}:${correcting.period}`} item={correcting} onClose={() => setCorrecting(null)} />}
    </section>
  );
}

interface NotSeen {
  documentId: string;
  title: string;
  projectCode: string | null;
  version: number;
  versionAt: string;
  notSeen: string[];
}

/** Pass 8, 4.5: drawings sent to site whose current version someone on the site has not seen after a day. */
export function NotSeenOnSite() {
  const me = useMe().data;
  const allowed = !!me && can(me.role, 'reports.view');
  const q = useQuery({ queryKey: ['dms', 'not-seen'], queryFn: () => api<NotSeen[]>('/api/dms/not-seen'), enabled: allowed });
  if (!allowed) return null;
  const rows = q.data ?? [];
  return (
    <section aria-labelledby="not-seen-title" className="rounded-xl border border-slate-200 bg-white p-4">
      <h2 id="not-seen-title" className="flex items-center gap-2 text-base font-semibold text-slate-900">
        <FileWarning className="size-4 text-slate-400" aria-hidden="true" /> Drawings not seen on site
      </h2>
      <ErrorBanner error={q.error} />
      {q.isSuccess && rows.length === 0 && (
        <p className="mt-2 flex items-center gap-2 text-sm text-slate-500">
          <CircleCheckBig className="size-4 text-emerald-500" aria-hidden="true" /> Every new version sent to site has been seen within a day.
        </p>
      )}
      <ul className="mt-2 divide-y divide-slate-100">
        {rows.map((r) => (
          <li key={r.documentId} className="py-2.5">
            <Link to="/documents" search={{ doc: r.documentId } as never} className="text-sm font-medium text-blue-700 hover:underline">
              {r.title}
            </Link>
            <p className="text-label text-slate-500">
              Version {r.version}
              {r.projectCode ? ` · ${r.projectCode}` : ''} · not seen by {r.notSeen.join(', ')}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
