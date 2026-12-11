import { formatINR } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { api } from '../../api';
import { AttachmentList } from '../../components/Attachments';
import { ErrorBanner } from '../../components/ErrorBanner';
import { StatusBadge } from '../../components/StatusBadge';
import { btnSmall } from '../../components/ui';
import { inboxQuery, WorkflowActions, type InboxItem } from '../../components/WorkflowActions';
import { byId, projectLabel, useProjects } from '../../masterData';
import { DOC_API_PATH, DOC_DETAIL_ROUTE, DOC_LABEL, type Attachment } from '../../workflow';

/** The document's attachments, loaded from its detail endpoint when the row is expanded. */
function DocFiles({ item }: { item: InboxItem }) {
  const doc = useQuery({
    queryKey: ['doc', item.docType, item.id],
    queryFn: () => api<{ attachments: Attachment[] }>(`${DOC_API_PATH[item.docType]}/${item.id}`),
  });
  if (doc.error) return <ErrorBanner error={doc.error} />;
  if (!doc.data) return <p>Loading files…</p>;
  return <AttachmentList files={doc.data.attachments} />;
}

function InboxCard({ item, project }: { item: InboxItem; project: string }) {
  const [showFiles, setShowFiles] = useState(false);
  const label = DOC_LABEL[item.docType];
  return (
    <li className="space-y-3 rounded-lg border border-slate-300 bg-white p-4" aria-label={`${label} ${item.narration}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold">{label}</span>
            <StatusBadge status={item.status} />
          </div>
          <p className="text-sm text-slate-700">{item.date}</p>
        </div>
        <p className="text-xl font-bold tabular-nums">{formatINR(item.amountPaise)}</p>
      </div>
      <p className="whitespace-pre-wrap">{item.narration}</p>
      {project && <p className="text-sm text-slate-700">Project: {project}</p>}
      <div className="flex flex-wrap gap-2">
        <Link to={DOC_DETAIL_ROUTE[item.docType]} params={{ id: item.id }} className={`${btnSmall} inline-flex items-center`}>
          Open {label.toLowerCase()}
        </Link>
        <button type="button" className={btnSmall} aria-expanded={showFiles} onClick={() => setShowFiles((s) => !s)}>
          {showFiles ? 'Hide files' : 'Show files'}
        </button>
      </div>
      {showFiles && <DocFiles item={item} />}
      <WorkflowActions docType={item.docType} doc={item} only={['verify', 'approve', 'reject']} awaitingMe />
    </li>
  );
}

/** Documents of every type waiting for the signed-in user's verify or approve step, oldest first. */
export function ApprovalsPage() {
  const inbox = useQuery(inboxQuery);
  const projects = byId(useProjects().data);
  const projectName = (id: string | null) => (id && projects.get(id) ? projectLabel(projects.get(id)!) : '');
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Approvals</h1>
      <ErrorBanner error={inbox.error} />
      {inbox.isPending ? (
        <p>Loading…</p>
      ) : (inbox.data ?? []).length === 0 ? (
        <p className="rounded-lg border border-dashed border-slate-400 p-6 text-center text-slate-700">Nothing is waiting for you.</p>
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {inbox.data!.map((item) => (
            <InboxCard key={`${item.docType}:${item.id}`} item={item} project={projectName(item.projectId)} />
          ))}
        </ul>
      )}
    </div>
  );
}
