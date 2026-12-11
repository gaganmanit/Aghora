import { Construction } from 'lucide-react';
import { EmptyState, PageHeader } from '../components/ui';

/** Stands in for screens that later tasks build. */
export function PlaceholderPage({ title }: { title: string }) {
  return (
    <div>
      <PageHeader title={title} />
      <EmptyState bordered icon={Construction} title="This screen is coming soon" description="It is being built and will appear here in an update." />
    </div>
  );
}
