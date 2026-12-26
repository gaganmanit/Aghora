import { can, fyQuarterOf, periodLabel, TDS_CERTIFICATE_FORM_NOTE, tdsSectionLabel } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Callout, Card, Dialog, EmptyState, Field, formatDate, Input, Money, PageHeader, Select, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { COMPLIANCE_KEY } from './DueDates';

export interface TdsCertificateRow {
  id: string;
  quarter: string;
  partyId: string | null;
  deductee: string;
  pan: string | null;
  tdsPaise: number;
  dueOn: string;
  givenOn: string | null;
  documentId: string | null;
  documentTitle: string | null;
  givenByName: string | null;
  sections: string[];
}
export interface TdsCertificateList {
  quarter: string;
  dueOn: string;
  note: string;
  statementFiled: { filedOn: string; reference: string } | null;
  rows: TdsCertificateRow[];
}

const certKey = (quarter: string) => [...COMPLIANCE_KEY, 'tds-certificates', quarter] as const;

/** The quarter before the one today falls in, and the three before it. */
export function recentQuarters(today: string): string[] {
  const out: string[] = [];
  let [y, m] = today.slice(0, 7).split('-').map(Number) as [number, number];
  for (let i = 0; i < 4; i++) {
    m -= 3;
    if (m < 1) {
      m += 12;
      y -= 1;
    }
    out.push(fyQuarterOf(`${y}-${String(m).padStart(2, '0')}`));
  }
  return out;
}

interface DocumentOption {
  id: string;
  title: string;
  folder: string | null;
}

function MarkGiven({ row, onClose }: { row: TdsCertificateRow; onClose: () => void }) {
  const qc = useQueryClient();
  const [givenOn, setGivenOn] = useState('');
  const [documentId, setDocumentId] = useState('');
  const docs = useQuery({
    queryKey: ['dms', 'documents', { partyId: row.partyId }],
    queryFn: () => api<DocumentOption[]>(row.partyId ? `/api/dms/documents?partyId=${row.partyId}` : '/api/dms/documents'),
  });
  const save = useMutation({
    mutationFn: () => api(`/api/tds-certificates/${row.id}/given`, { method: 'POST', body: { givenOn, documentId: documentId || null } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: COMPLIANCE_KEY });
      await qc.invalidateQueries({ queryKey: ['escalations'] });
      toast.success('Certificate marked given');
      onClose();
    },
  });
  return (
    <Dialog
      title={`Certificate given to ${row.deductee}`}
      description="File the certificate in Documents first, then choose it here."
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button loading={save.isPending} disabled={!givenOn} onClick={() => save.mutate()}>
            Save
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={save.error} />
        <Field label="Given on" required>
          <Input type="date" max={todayIst()} value={givenOn} onChange={(e) => setGivenOn(e.target.value)} />
        </Field>
        <Field label="Certificate in Documents" required>
          <Select value={documentId} onChange={(e) => setDocumentId(e.target.value)}>
            <option value="">Choose a document</option>
            {(docs.data ?? []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
                {d.folder ? ` · ${d.folder}` : ''}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

/**
 * Pass 10, 4.6 (research A5): the TDS certificates owed for a quarter, one per deductee, made when
 * the quarter's statement is marked filed. Each is marked given with its file in Documents.
 */
export function TdsCertificatesPage({ quarter: asked }: { quarter?: string }) {
  const me = useMe().data;
  const qc = useQueryClient();
  const quarters = recentQuarters(todayIst());
  const [quarter, setQuarter] = useState(asked ?? quarters[0]!);
  const [giving, setGiving] = useState<TdsCertificateRow | null>(null);
  const allowed = !!me && can(me.role, 'reports.view');
  const q = useQuery({ queryKey: certKey(quarter), queryFn: () => api<TdsCertificateList>(`/api/tds-certificates?quarter=${quarter}`), enabled: allowed });
  const make = useMutation({
    mutationFn: () => api<{ added: number }>('/api/tds-certificates/make', { method: 'POST', body: { quarter } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: COMPLIANCE_KEY });
      toast.success(r.added === 0 ? 'No new certificates to add' : `${r.added} certificates added`);
    },
  });
  if (!me) return null;
  const canMark = can(me.role, 'gst.manage');
  const options = quarters.includes(quarter) ? quarters : [quarter, ...quarters];
  const data = q.data;
  const open = data?.rows.filter((r) => !r.givenOn).length ?? 0;
  return (
    <div className="space-y-4">
      <PageHeader
        title="TDS certificates to give"
        description="One certificate for each party whose TDS was in the quarter's statement."
        actions={
          <Link to="/escalations" className="text-sm font-medium text-blue-700 hover:underline">
            Back to due dates
          </Link>
        }
      />
      <Callout tone="info">{TDS_CERTIFICATE_FORM_NOTE}</Callout>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Quarter">
          <Select value={quarter} onChange={(e) => setQuarter(e.target.value)}>
            {options.map((x) => (
              <option key={x} value={x}>
                {periodLabel(x)}
              </option>
            ))}
          </Select>
        </Field>
        {canMark && data?.statementFiled && (
          <Button variant="secondary" loading={make.isPending} onClick={() => make.mutate()}>
            Make certificate list
          </Button>
        )}
      </div>
      <ErrorBanner error={q.error ?? make.error} />
      {data && (
        <Card
          flush
          title={`${periodLabel(data.quarter)}: due ${formatDate(data.dueOn)}`}
          description={
            data.statementFiled
              ? `Statement filed ${formatDate(data.statementFiled.filedOn)}, token ${data.statementFiled.reference}. ${open} of ${data.rows.length} not given.`
              : 'The statement for this quarter is not marked filed yet. Mark it filed on the due dates list first.'
          }
        >
          {data.rows.length === 0 ? (
            <EmptyState title="No certificates listed" description={data.statementFiled ? 'Press Make certificate list to list the parties from the statement.' : 'The list is made when the statement is marked filed.'} />
          ) : (
            <ul className="divide-y divide-slate-100">
              {data.rows.map((r) => (
                <li key={r.id} aria-label={r.deductee} className="flex flex-wrap items-start justify-between gap-2 px-4 py-3 md:px-5">
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-sm font-medium text-slate-900">
                      {r.deductee}
                      {r.pan ? <span className="ml-2 font-normal text-slate-500">PAN {r.pan}</span> : null}
                    </p>
                    <p className="text-sm text-slate-700">
                      TDS <Money paise={r.tdsPaise} />
                    </p>
                    {r.sections.map((s) => (
                      <p key={s} className="text-label text-slate-500">
                        Section {tdsSectionLabel(s)}
                      </p>
                    ))}
                    {r.givenOn ? (
                      <Badge tone="green" size="sm" dot>
                        Given {formatDate(r.givenOn)}
                        {r.givenByName ? ` by ${r.givenByName}` : ''}
                      </Badge>
                    ) : (
                      <Badge tone={r.dueOn < todayIst() ? 'red' : 'amber'} size="sm" dot>
                        Not given
                      </Badge>
                    )}
                    {r.documentId && r.documentTitle && (
                      <p>
                        <Link to="/documents" search={{ doc: r.documentId } as never} className="text-label font-medium text-blue-700 hover:underline">
                          {r.documentTitle}
                        </Link>
                      </p>
                    )}
                  </div>
                  {!r.givenOn && canMark && (
                    <Button size="sm" variant="secondary" aria-label={`Mark the certificate to ${r.deductee} given`} onClick={() => setGiving(r)}>
                      Mark given
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {giving && <MarkGiven row={giving} onClose={() => setGiving(null)} />}
    </div>
  );
}
