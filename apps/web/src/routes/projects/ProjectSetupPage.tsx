import { PageHeader } from '../../components/ui';
import { useProjects } from '../../masterData';
import { ProjectSetupPanel } from '../sales/ProjectSetup';

/** Pass 11, 2.4: a new project's setup list, at /projects/$id/setup. The API checks project access. */
export function ProjectSetupPage({ id }: { id: string }) {
  const projects = useProjects();
  const p = projects.data?.find((x) => x.id === id);
  return (
    <div className="space-y-4">
      <PageHeader title={p ? `${p.code} · ${p.name}` : 'Project setup'} description="What the new project still needs. Each step ticks itself when it is done." />
      <ProjectSetupPanel projectId={id} />
    </div>
  );
}
