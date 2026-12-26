import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { MessageCircle } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { whatsappHref } from '../../components/share';
import { Badge, Button, Callout, Card, DataTable, Dialog, Field, formatDate, Select, Textarea, toast, type BadgeTone } from '../../components/ui';
import type { DmsDoc } from '../documents/types';
import { CsvButton } from './controls';

/** Pass 10, 1.8: GET /api/reports/balance-confirmations */
export interface BalanceConfirmationsReport {
  asOf: string;
  rows: Array<{
    partyId: string;
    name: string;
    type: 'vendor' | 'contractor' | 'client';
    phone: string | null;
    balancePaise: number;
    retentionPaise: number;
    state: 'pending' | 'confirmed' | 'differs' | 'changed_since';
    confirmation: { id: string; status: 'confirmed' | 'differs'; balancePaise: number; retentionPaise: number; replyDocumentId: string | null; note: string | null; recordedAt: string } | null;
  }>;
  controls: {
    ledgers: Array<{ code: string; name: string; balancePaise: number }>;
    payable: { rowsPaise: number; ledgerPaise: number };
    receivable: { rowsPaise: number; ledgerPaise: number };
  };
}
type Row = BalanceConfirmationsReport['rows'][number];

const TYPE_LABEL: Record<Row['type'], string> = { vendor: 'Supplier', contractor: 'Contractor', client: 'Client' };
const STATE: Record<Row['state'], [string, BadgeTone]> = {
  pending: ['Not yet replied', 'slate'],
  confirmed: ['Confirmed', 'green'],
  differs: ['Differs', 'amber'],
  changed_since: ['Changed since the reply', 'red'],
};
const KEY = ['report', 'balance-confirmations'];

/** What the balance means, as the statement reads it. */
const owing = (r: Row) => (r.type === 'client' ? (r.balancePaise >= 0 ? 'They owe us' : 'Advance with us') : r.balancePaise >= 0 ? 'We owe them' : 'They owe us');

function ReplyDialog({ row, asOf, onClose }: { row: Row; asOf: string; onClose: () => void }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<'confirmed' | 'differs'>('confirmed');
  const [replyDocumentId, setReply] = useState('');
  const [note, setNote] = useState('');
  const docs = useQuery({ queryKey: ['dms', 'party', row.partyId], queryFn: () => api<DmsDoc[]>(`/api/dms/documents?partyId=${row.partyId}`) });
  const save = useMutation({
    mutationFn: () =>
      api('/api/balance-confirmations', {
        method: 'POST',
        body: status === 'confirmed' ? { partyId: row.partyId, asOf, status, replyDocumentId: replyDocumentId || null } : { partyId: row.partyId, asOf, status, note },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: KEY });
      toast.success('Reply recorded.');
      onClose();
    },
  });
  return (
    <Dialog
      title={`Reply from ${row.name}`}
      description={`Our books as on ${formatDate(asOf)}: ${formatINR(Math.abs(row.balancePaise))} (${owing(row).toLowerCase()}).`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            Save reply
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <ErrorBanner error={save.error ?? docs.error} />
        <fieldset className="space-y-1.5">
          <legend className="sr-only">Their reply</legend>
          {(
            [
              ['confirmed', 'They confirm our figure'],
              ['differs', 'Their figure differs'],
            ] as const
          ).map(([value, label]) => (
            <label key={value} className="flex items-center gap-2">
              <input type="radio" name="reply-status" value={value} checked={status === value} onChange={() => setStatus(value)} className="accent-blue-600" />
              {label}
            </label>
          ))}
        </fieldset>
        {status === 'confirmed' ? (
          <>
            <Field label="Their reply in Documents">
              <Select value={replyDocumentId} onChange={(e) => setReply(e.target.value)}>
                <option value="">Choose the filed reply</option>
                {(docs.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="text-xs text-slate-500">
              Not filed yet?{' '}
              <Link to="/documents" className="text-blue-700 hover:underline">
                File it in Documents
              </Link>{' '}
              under this party first.
            </p>
          </>
        ) : (
          <Field label="What differs">
            <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
          </Field>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Pass 10, 1.8: every supplier, contractor and client with a balance as on the date (31 March), a
 * WhatsApp text asking them to confirm it, and the reply recorded with the books' figure then.
 * A later back-dated entry shows as "Changed since the reply". The totals are tied to the ledgers.
 */
export function BalanceConfirmationsPanel({ asOf }: { asOf: string }) {
  const me = useMe().data;
  const canRecord = !!me && can(me.role, 'vouchers.create');
  const [replying, setReplying] = useState<Row | null>(null);
  const q = useQuery({ queryKey: [...KEY, asOf], queryFn: () => api<BalanceConfirmationsReport>(`/api/reports/balance-confirmations?asOf=${asOf}`) });
  const share = useMutation({
    mutationFn: async (r: Row) => {
      const s = await api<{ phone: string | null; text: string }>(`/api/reports/balance-confirmations/share-text?partyId=${r.partyId}&asOf=${asOf}`);
      window.open(whatsappHref(s.phone, s.text), '_blank', 'noopener');
    },
  });
  const d = q.data;
  const gaps = d
    ? [
        ['Suppliers\' and contractors\' rows differ from 2110 and 2150 less 1140', d.controls.payable],
        ["Clients' rows differ from 1130 less 2160", d.controls.receivable],
      ].filter(([, t]) => (t as { rowsPaise: number; ledgerPaise: number }).rowsPaise !== (t as { ledgerPaise: number }).ledgerPaise) as Array<[string, { rowsPaise: number; ledgerPaise: number }]>
    : [];
  return (
    <Card
      title={`Balance confirmations as on ${formatDate(asOf)}`}
      description="Ask each party to confirm our figure; nothing is sent by itself. Record the reply once it is filed in Documents."
      actions={<CsvButton path={`/api/reports/balance-confirmations?asOf=${asOf}&format=csv`} />}
      flush
    >
      <div className="space-y-3 p-4 pb-0 sm:px-5">
        <ErrorBanner error={q.error ?? share.error} />
        {gaps.map(([label, t]) => (
          <Callout key={label} tone="warning">
            {label} by {formatINR(Math.abs(t.rowsPaise - t.ledgerPaise))}: entries on the ledger without a party make the difference.
          </Callout>
        ))}
      </div>
      <DataTable
        bare
        label="Balance confirmations"
        loading={q.isPending}
        rows={d?.rows ?? []}
        rowKey={(r) => r.partyId}
        empty="No party has a balance on this date."
        columns={[
          { header: 'Party', cell: (r) => <span className="font-medium text-slate-900">{r.name}</span> },
          { header: 'Type', hideOnSmall: true, cell: (r) => TYPE_LABEL[r.type] },
          {
            header: 'Balance',
            numeric: true,
            cell: (r) => (
              <span className="inline-flex flex-col items-end">
                <span>{formatINR(Math.abs(r.balancePaise))}</span>
                <span className="text-xs text-slate-500">{owing(r)}</span>
              </span>
            ),
          },
          { header: 'Retention held', numeric: true, hideOnSmall: true, cell: (r) => (r.type === 'client' ? '—' : formatINR(r.retentionPaise)) },
          {
            header: 'Reply',
            cell: (r) => (
              <span className="inline-flex flex-col gap-0.5">
                <Badge tone={STATE[r.state][1]} size="sm">
                  {STATE[r.state][0]}
                </Badge>
                {r.state === 'changed_since' && r.confirmation && <span className="text-xs text-slate-500">Replied on {formatINR(Math.abs(r.confirmation.balancePaise))}</span>}
                {r.confirmation?.note && <span className="text-xs text-slate-500">{r.confirmation.note}</span>}
              </span>
            ),
          },
          {
            header: 'Actions',
            srOnlyHeader: true,
            cell: (r) => (
              <span className="flex justify-end gap-1.5">
                <Button size="sm" variant="secondary" icon={MessageCircle} aria-label={`Share with ${r.name} on WhatsApp`} loading={share.isPending && share.variables?.partyId === r.partyId} onClick={() => share.mutate(r)}>
                  Share
                </Button>
                {canRecord && (
                  <Button size="sm" variant="ghost" aria-label={`Record the reply from ${r.name}`} onClick={() => setReplying(r)}>
                    Reply
                  </Button>
                )}
              </span>
            ),
          },
        ]}
      />
      {replying && <ReplyDialog row={replying} asOf={asOf} onClose={() => setReplying(null)} />}
    </Card>
  );
}
