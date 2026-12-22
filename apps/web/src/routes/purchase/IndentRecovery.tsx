import { indentCreateSchema, type IndentCreate, RECOVERY } from '@aghora/shared';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { z } from 'zod';
import { api, ApiError } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card } from '../../components/ui';
import { refreshProcurement } from './refresh';
import { indentKey, type IndentDetail } from './types';

const request = z.object({
  expectedOperatorId: z.string().uuid(), requestId: z.string().uuid(), body: indentCreateSchema,
}).strict();
type Intent = z.infer<typeof request>;
type Result = IndentDetail & { requestId: string; replayed?: boolean };
const storageKey = (actor: string) => 'aghora.indent.v1.' + actor;
const unavailable = () => new ApiError(503, 'INDENT_STORAGE', 'This tab could not confirm the saved request. Check browser storage and try again.');

function read(actor: string) {
  try {
    const raw = sessionStorage.getItem(storageKey(actor));
    if (raw === null) return null;
    const entry = request.parse(JSON.parse(raw));
    if (entry.expectedOperatorId !== actor) throw unavailable();
    return entry;
  } catch { throw unavailable(); }
}
function remember(actor: string, body: IndentCreate) {
  if (read(actor)) throw new ApiError(409, 'INDENT_PENDING', RECOVERY.earlierFirst('indent'));
  const intent = request.parse({ expectedOperatorId: actor, requestId: crypto.randomUUID(), body });
  try {
    const raw = JSON.stringify(intent);
    sessionStorage.setItem(storageKey(actor), raw);
    if (sessionStorage.getItem(storageKey(actor)) !== raw) throw unavailable();
  } catch { throw unavailable(); }
  return intent;
}
function clear(intent: Intent) {
  const actor = intent.expectedOperatorId;
  if (read(actor)?.requestId === intent.requestId) {
    try { sessionStorage.removeItem(storageKey(actor)); } catch { throw unavailable(); }
  }
}
function confirm(intent: Intent, saved: Result) {
  if (saved?.requestId !== intent.requestId || saved.createdBy !== intent.expectedOperatorId ||
      !z.string().uuid().safeParse(saved.id).success || !Number.isFinite(Date.parse(saved.updatedAt))) {
    throw new ApiError(502, 'INDENT_UNCONFIRMED', RECOVERY.unexpectedReply('indent'));
  }
  clear(intent);
  return saved;
}
async function post(intent: Intent) {
  const { requestId, expectedOperatorId, body } = intent;
  const saved = await api<Result>('/api/indents', { method: 'POST', body: { ...body, requestId, expectedOperatorId } });
  return confirm(intent, saved);
}

/** Only the initial creation needs a browser request identity. Later edits use the saved revision. */
export function useIndentCreation(actor: string, creating: boolean) {
  const hasPending = () => {
    if (!creating) return false;
    try { return !!read(actor); } catch { return true; }
  };
  const [pending, setPending] = useState(hasPending);
  const create = async (body: IndentCreate) => {
    let intent: Intent | undefined;
    try {
      intent = remember(actor, body);
      return await post(intent);
    } catch (error) {
      // An explicit refusal of the first write leaves a correctable, unsaved form.
      try {
        if (intent && error instanceof ApiError && ([400, 422].includes(error.status) || error.code === 'INDENT_OPERATOR_CHANGED')) clear(intent);
      } finally { setPending(hasPending()); }
      throw error;
    }
  };
  return { pending, create };
}

export function IndentRecovery({ actor, checkOperator, onSaved, error }: {
  actor: string; checkOperator: () => Promise<void>; onSaved: (doc: IndentDetail) => void; error: unknown;
}) {
  const qc = useQueryClient();
  const [retryId, setRetryId] = useState<string>();
  const check = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async (retry: boolean) => {
      const intent = read(actor);
      if (!intent || (retry && retryId !== intent.requestId)) throw unavailable();
      setRetryId(undefined);
      await checkOperator();
      if (retry) return post(intent);
      try {
        const saved = await api<Result>(`/api/indents/requests/${intent.requestId}?expectedOperatorId=${actor}`);
        return confirm(intent, saved);
      } catch (err) {
        if (err instanceof ApiError && err.status === 404 && err.code === 'INDENT_REQUEST_NOT_FOUND') {
          setRetryId(intent.requestId);
          return null;
        }
        throw err;
      }
    },
    onSuccess: async saved => {
      if (!saved) return;
      qc.setQueryData(indentKey(saved.id), saved);
      await refreshProcurement(qc);
      onSaved(saved);
    },
  });
  const shown = check.error ?? (check.isIdle ? error : undefined);
  // An unexpected reply already says to check the saved indent: it replaces the card's own line.
  const unexpected = shown instanceof ApiError && shown.code === 'INDENT_UNCONFIRMED';
  return (
    <Card title="Check the original indent" description={unexpected ? undefined : 'The first save is unconfirmed. Check for the saved indent before making another request.'}>
      <div className="space-y-3">
        <ErrorBanner error={shown} />
        {retryId && <p className="text-sm">No matching indent is visible. You can retry the same request as a draft. Review it before submitting.</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={check.isPending} onClick={() => check.mutate(false)}>Check saved request</Button>
          {retryId && <Button disabled={check.isPending} onClick={() => check.mutate(true)}>Retry as draft</Button>}
        </div>
      </div>
    </Card>
  );
}
