import { useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

/**
 * Guarded screens retire their read epoch in an effect cleanup, so a reply still in flight cannot
 * publish into a screen that has gone. React can run that cleanup and then mount the same component
 * again with its state kept: StrictMode does it on every mount of the development build. The read
 * started by the first mount is then refused as a changed login, and nothing reads again. This
 * cancels that read and starts it afresh under the current epoch, once per remount. Call it after
 * the query and any hook whose cleanup moves the same epoch.
 */
export function useRereadAfterRemount(key: QueryKey, refetch: () => Promise<unknown>, enabled = true) {
  const qc = useQueryClient(), latest = useRef({ key, refetch, enabled }), mountedBefore = useRef(false);
  latest.current = { key, refetch, enabled };
  useEffect(() => {
    if (mountedBefore.current && latest.current.enabled) {
      const { key: queryKey, refetch: read } = latest.current;
      // refetch() alone would join the refused first read while the query has no data yet.
      void qc.cancelQueries({ queryKey, exact: true }).then(() => read()).catch(() => {});
    }
    mountedBefore.current = true;
  }, [qc]);
}
