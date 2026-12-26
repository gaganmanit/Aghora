import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { FileCheck2, FileWarning } from 'lucide-react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Badge, Card, LoadingState, PageHeader } from '../../components/ui';
import { useProjects } from '../../masterData';

export interface ProjectFileEntry {
  key: string;
  label: string;
  state: 'filed' | 'missing';
  link: string | null;
  count?: number;
}

/** A link from the API: a path with an optional ?doc= search, opened inside the app. */
function EntryLink({ link, children }: { link: string; children: React.ReactNode }) {
  const [path, query] = link.split('?');
  const doc = new URLSearchParams(query ?? '').get('doc');
  return (
    <Link to={path as never} search={(doc ? { doc } : {}) as never} className="text-sm font-medium text-blue-700 hover:underline">
      {children}
    </Link>
  );
}

/**
 * Pass 10, 4.8 (research D2): the project file, every record of a finished house in one list:
 * Filed with a link, or Missing. Only what the reader may open is listed. No zip file.
 */
export function ProjectFilePage({ id }: { id: string }) {
  const projects = useProjects();
  const project = projects.data?.find((p) => p.id === id);
  const q = useQuery({ queryKey: ['projects', id, 'file'], queryFn: () => api<ProjectFileEntry[]>(`/api/projects/${id}/file`) });
  const rows = q.data ?? [];
  const missing = rows.filter((r) => r.state === 'missing').length;
  return (
    <div className="space-y-4">
      <PageHeader
        title="Project file"
        description={project ? `${project.code} · ${project.name}` : undefined}
        meta={q.data ? (missing === 0 ? 'Everything is filed' : `${missing} of ${rows.length} missing`) : undefined}
      />
      <ErrorBanner error={q.error} />
      {q.isPending && <LoadingState />}
      {q.data && (
        <Card flush title="Records of the finished house" description="Each record is filed in Documents or kept on its own page. This is a list with links; there is no download of everything at once.">
          <ul className="divide-y divide-slate-100">
            {rows.map((r) => (
              <li key={r.key} aria-label={r.label} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 md:px-5">
                <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-slate-900">
                  {r.state === 'filed' ? <FileCheck2 className="size-4 shrink-0 text-emerald-600" aria-hidden="true" /> : <FileWarning className="size-4 shrink-0 text-amber-600" aria-hidden="true" />}
                  <span className="min-w-0 break-words">
                    {r.label}
                    {r.count !== undefined && r.count > 0 ? ` (${r.count})` : ''}
                  </span>
                </span>
                <span className="flex items-center gap-3">
                  <Badge tone={r.state === 'filed' ? 'green' : 'amber'} size="sm">
                    {r.state === 'filed' ? 'Filed' : 'Missing'}
                  </Badge>
                  {r.link && <EntryLink link={r.link}>{r.state === 'filed' ? 'Open' : 'Add'}</EntryLink>}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
