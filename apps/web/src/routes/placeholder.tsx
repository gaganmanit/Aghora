import { Link } from '@tanstack/react-router';
import { Construction, FileQuestion, House, RotateCw, TriangleAlert } from 'lucide-react';
import { Button, ButtonContent, buttonClass, EmptyState, PageHeader } from '../components/ui';

/** Stands in for screens that later tasks build. */
export function PlaceholderPage({ title }: { title: string }) {
  return (
    <div>
      <PageHeader title={title} />
      <EmptyState bordered icon={Construction} title="This screen is coming soon" description="It is being built and will appear here in an update." />
    </div>
  );
}

/** Shown for a URL that matches no screen. */
export function NotFoundPage() {
  return (
    <div className="mx-auto max-w-xl py-10">
      <EmptyState
        bordered
        icon={FileQuestion}
        title="Page not found"
        description="The link may be old, or the document may have been removed."
        action={
          <Link to="/" className={buttonClass({ variant: 'secondary' })}>
            <ButtonContent icon={House}>Go to dashboard</ButtonContent>
          </Link>
        }
      />
    </div>
  );
}

/** Shown when a screen fails to render, instead of the router's bare error text. */
export function RouteErrorPage({ error, reset }: { error: unknown; reset?: () => void }) {
  return (
    <div className="mx-auto max-w-xl py-10">
      <EmptyState
        bordered
        icon={TriangleAlert}
        title="This screen could not be shown"
        description={error instanceof Error && error.message ? `${error.message}. Reload to try again.` : 'Something went wrong. Reload to try again.'}
        action={
          <Button icon={RotateCw} variant="secondary" onClick={() => (reset ? reset() : window.location.reload())}>
            Try again
          </Button>
        }
      />
    </div>
  );
}
