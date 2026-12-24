import { can, HANDOVER_PAPER_LABEL, HANDOVER_PAPER_KINDS, type HandoverPaperKind } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FileCheck2, FileWarning } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Button, Card, Field, Select, Textarea, toast } from '../../components/ui';
import { docKey, type HandoverDetail } from './types';

export interface HandoverPaper {
  documentId: string | null;
  title: string | null;
  fileId: string | null;
  archived: boolean;
}
export interface HandoverPapersData {
  signedCertificate: HandoverPaper | null;
  testRecords: HandoverPaper | null;
}
const FIELD: Record<HandoverPaperKind, keyof HandoverPapersData> = { signed_certificate: 'signedCertificate', test_records: 'testRecords' };

/** One paper: Filed (with a link to it in Documents) or Missing. */
function PaperState({ paper }: { paper: HandoverPaper | null }) {
  if (!paper) return <Badge tone="amber" size="sm">Missing</Badge>;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      <Badge tone={paper.archived ? 'amber' : 'green'} size="sm">{paper.archived ? 'Filed, archived' : 'Filed'}</Badge>
      {paper.documentId ? (
        <Link to="/documents" search={{ doc: paper.documentId } as never} className="truncate text-sm font-medium text-blue-700 hover:underline">
          {paper.title}
        </Link>
      ) : (
        <span className="text-label text-slate-500">You may not open it</span>
      )}
    </span>
  );
}

interface ProjectDocument {
  id: string;
  title: string;
  folder: string | null;
}

/** Link a project document as one paper, or (the owner) take it off with a reason. */
function PaperRow({ h, kind, paper }: { h: HandoverDetail; kind: HandoverPaperKind; paper: HandoverPaper | null }) {
  const me = useMe().data!;
  const qc = useQueryClient();
  const [choice, setChoice] = useState('');
  const [unlinking, setUnlinking] = useState(false);
  const [reason, setReason] = useState('');
  const manage = can(me.role, 'handover.manage');
  const allowed = kind === 'test_records' || h.status === 'posted';
  const docs = useQuery({
    queryKey: ['dms', 'documents', { projectId: h.projectId }],
    enabled: manage && !paper && allowed,
    queryFn: () => api<ProjectDocument[]>(`/api/dms/documents?projectId=${h.projectId}`),
  });
  const save = useMutation({
    mutationFn: (body: { kind: HandoverPaperKind; documentId: string | null; reason?: string }) => api<HandoverDetail>(`/api/handovers/${h.id}/papers`, { method: 'PUT', body }),
    onSuccess: async (saved) => {
      qc.setQueryData(docKey('handover', h.id), saved);
      setChoice('');
      setUnlinking(false);
      setReason('');
      toast.success(paper ? 'Paper taken off' : 'Paper linked');
    },
  });
  const label = HANDOVER_PAPER_LABEL[kind];
  return (
    <li className="space-y-2 px-4 py-3 md:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-medium text-slate-900">
          {paper ? <FileCheck2 className="size-4 text-emerald-600" aria-hidden="true" /> : <FileWarning className="size-4 text-amber-600" aria-hidden="true" />}
          {label}
        </p>
        <PaperState paper={paper} />
      </div>
      {!paper && manage && !allowed && <p className="text-label text-slate-500">File the copy the client signed once the certificate is issued.</p>}
      {!paper && manage && allowed && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label={`Document for ${label.toLowerCase()}`} hint="File the scan in Documents under this project (folder Handover), then choose it here." className="min-w-0 flex-1">
            <Select value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">Choose a project document</option>
              {(docs.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.title}
                  {d.folder ? ` · ${d.folder}` : ''}
                </option>
              ))}
            </Select>
          </Field>
          <Button variant="secondary" disabled={!choice} loading={save.isPending} onClick={() => save.mutate({ kind, documentId: choice })}>
            Link
          </Button>
        </div>
      )}
      {paper && me.role === 'owner' && !unlinking && (
        <Button size="sm" variant="ghost" onClick={() => setUnlinking(true)}>
          Take off
        </Button>
      )}
      {paper && unlinking && (
        <div className="space-y-2">
          <Field label="Why is it taken off?" hint="5 to 300 characters. It stays in Documents.">
            <Textarea rows={2} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => setUnlinking(false)}>
              Keep it
            </Button>
            <Button size="sm" variant="danger" disabled={reason.trim().length < 5} loading={save.isPending} onClick={() => save.mutate({ kind, documentId: null, reason: reason.trim() })}>
              Take off
            </Button>
          </div>
        </div>
      )}
      <ErrorBanner error={save.error} />
    </li>
  );
}

/**
 * Pass 10, 4.3 (research QA2): the signed handover certificate and the test records, filed in
 * Documents and linked here. Taking one off is the owner's, with a reason.
 */
export function HandoverPapersCard({ h }: { h: HandoverDetail }) {
  const papers = h.papers ?? { signedCertificate: null, testRecords: null };
  return (
    <Card flush title="Handover papers" description="Filed in Documents and linked here. The pack names them; no file is sent.">
      <ul className="divide-y divide-slate-100">
        {HANDOVER_PAPER_KINDS.map((k) => (
          <PaperRow key={k} h={h} kind={k} paper={papers[FIELD[k]]} />
        ))}
      </ul>
    </Card>
  );
}

interface BookingPapers {
  handoverId: string;
  unit: string;
  status: string;
  docNo: string | null;
  papers: HandoverPapersData;
}

/** Pass 10, 4.3: the papers of the booking's live handover, on the booking page (office roles). */
export function BookingHandoverPapers({ bookingId }: { bookingId: string }) {
  const q = useQuery({ queryKey: ['quality', 'booking-papers', bookingId], queryFn: () => api<BookingPapers | null>(`/api/bookings/${bookingId}/handover-papers`) });
  return (
    <Card flush title="Handover papers" description="The signed handover certificate and the test records, filed in Documents.">
      {q.error && <p className="px-4 py-3 text-sm text-slate-500 md:px-5">The handover papers could not be read. Open the handover to see them.</p>}
      {q.data === null && <p className="px-4 py-3 text-sm text-slate-500 md:px-5">No handover yet.</p>}
      {q.data && (
        <ul className="divide-y divide-slate-100">
          {HANDOVER_PAPER_KINDS.map((k) => (
            <li key={k} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 md:px-5">
              <span className="text-sm font-medium text-slate-900">{HANDOVER_PAPER_LABEL[k]}</span>
              <PaperState paper={q.data!.papers[FIELD[k]]} />
            </li>
          ))}
          <li className="px-4 py-2.5 md:px-5">
            <Link to="/handover/$id" params={{ id: q.data.handoverId }} className="text-sm font-medium text-blue-700 hover:underline">
              Handover of {q.data.unit}
              {q.data.docNo ? ` · ${q.data.docNo}` : ''}
            </Link>
          </li>
        </ul>
      )}
    </Card>
  );
}
