import { FileQuestion, Lock, TriangleAlert } from 'lucide-react';
import { ApiError } from '../api';
import { BackLink, EmptyState } from './ui';

/**
 * A document page whose document could not be loaded: a back link, then "not found" for a
 * 404 or the server's message otherwise, in place of the page.
 */
export function DocLoadError({ error, backTo, backLabel }: { error: unknown; backTo: string; backLabel: string }) {
  const missing = error instanceof ApiError && error.status === 404;
  const forbidden = error instanceof ApiError && error.status === 403;
  return (
    <div>
      <div className="mb-4">
        <BackLink to={backTo}>{backLabel}</BackLink>
      </div>
      <div role="alert">
        <EmptyState
          bordered
          icon={missing ? FileQuestion : forbidden ? Lock : TriangleAlert}
          title={error instanceof ApiError ? error.message : 'Could not load this page'}
          description={
            missing
              ? 'It may have been deleted, or the link may be wrong.'
              : forbidden
                ? 'Your role or site assignment does not cover this. Ask the owner if you need access.'
                : 'Check your connection and reload the page to try again.'
          }
        />
      </div>
    </div>
  );
}
