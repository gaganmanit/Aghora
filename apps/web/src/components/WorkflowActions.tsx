import type { Action, DocStatus, DocType, Role } from '@aghora/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../api';
import { useMe } from '../auth';
import { ACTION_LABEL, actionUrl, allowedActions } from '../workflow';
import { CommentDialog } from './CommentDialog';
import { ErrorBanner } from './ErrorBanner';
import { btnPrimary, btnSecondary } from './ui';

/** One document waiting in GET /api/approvals/inbox. `narration` carries the narration or party name. */
export interface InboxItem {
  docType: DocType;
  id: string;
  status: DocStatus;
  date: string;
  amountPaise: number;
  narration: string;
  projectId: string | null;
  createdBy: string;
  createdAt: string;
}

export const inboxQuery = queryOptions({ queryKey: ['approvals'], queryFn: () => api<InboxItem[]>('/api/approvals/inbox') });

/**
 * What the button rules need beyond the document: the owner self-approval setting, the
 * creator roles the owner can see (GET /api/users is owner-only) and which documents
 * the server's inbox lists for this user.
 */
export function useWorkflowContext() {
  const me = useMe().data;
  const office = !!me && me.role !== 'supervisor';
  const setting = useQuery({
    queryKey: ['settings', 'approval.owner_self_approve'],
    queryFn: () => api<{ key: string; value: unknown }>('/api/settings/approval.owner_self_approve'),
    enabled: office,
  });
  const users = useQuery({
    queryKey: ['users'],
    queryFn: () => api<{ id: string; name: string; role: Role }[]>('/api/users'),
    enabled: me?.role === 'owner',
  });
  const inbox = useQuery({ ...inboxQuery, enabled: me?.role === 'owner' || me?.role === 'manager' });
  const byId = new Map((users.data ?? []).map((u) => [u.id, u]));
  const waiting = new Set((inbox.data ?? []).map((d) => `${d.docType}:${d.id}`));
  return {
    me,
    ownerSelfApprove: setting.data?.value === true,
    creatorRole: (userId: string): Role | undefined => byId.get(userId)?.role,
    /** "You", the user's name (owner only), or undefined. */
    userName: (userId: string): string | undefined => (userId === me?.id ? 'You' : byId.get(userId)?.name),
    inInbox: (docType: DocType, id: string) => waiting.has(`${docType}:${id}`),
  };
}

const DIALOG: Partial<Record<Action, { title: string; label?: string; confirm: string; comment: boolean }>> = {
  reject: { title: 'Reject document', label: 'Why is it rejected?', confirm: 'Reject', comment: true },
  cancel: { title: 'Cancel posted document', label: 'Reason for cancelling (a reversal entry is posted)', confirm: 'Cancel document', comment: true },
  discard: { title: 'Discard this draft?', confirm: 'Discard draft', comment: false },
};

/**
 * Workflow buttons for a document, shown per the shared maker-checker rules. Reject and
 * cancel ask for a comment; discard asks for confirmation. `only` limits the actions
 * offered (the inbox shows verify/approve/reject).
 */
export function WorkflowActions({
  docType,
  doc,
  only,
  awaitingMe,
  attachmentInputId,
  onDone,
}: {
  docType: DocType;
  doc: { id: string; status: DocStatus; createdBy: string };
  only?: readonly Action[];
  /** Override for whether the inbox lists this document (the inbox page knows it does). */
  awaitingMe?: boolean;
  /** File input to point at when submit fails for want of an attachment. */
  attachmentInputId?: string;
  onDone?: (action: Action) => void;
}) {
  const qc = useQueryClient();
  const ctx = useWorkflowContext();
  const [dialog, setDialog] = useState<Action | null>(null);

  const run = useMutation({
    mutationFn: ({ action, comment }: { action: Action; comment?: string }) =>
      api(actionUrl(docType, doc.id, action), { method: 'POST', body: comment ? { comment } : {} }),
    onSuccess: async (_data, { action }) => {
      setDialog(null);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['approvals'] }),
        qc.invalidateQueries({ queryKey: ['docs', docType] }),
        qc.invalidateQueries({ queryKey: ['doc', docType, doc.id] }),
      ]);
      onDone?.(action);
    },
  });

  if (!ctx.me) return null;
  const actions = allowedActions({
    role: ctx.me.role,
    userId: ctx.me.id,
    status: doc.status,
    createdBy: doc.createdBy,
    creatorRole: ctx.creatorRole(doc.createdBy),
    ownerSelfApprove: ctx.ownerSelfApprove,
    awaitingMe: awaitingMe ?? ctx.inInbox(docType, doc.id),
  }).filter((a) => !only || only.includes(a));
  if (actions.length === 0) return null;

  const start = (action: Action) => {
    run.reset();
    if (DIALOG[action]) setDialog(action);
    else run.mutate({ action });
  };
  const err = run.error;
  const needsFile = err instanceof ApiError && err.code === 'ATTACHMENT_REQUIRED';
  const open = dialog ? DIALOG[dialog] : undefined;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {actions.map((a) => (
          <button
            key={a}
            type="button"
            className={a === 'reject' || a === 'cancel' || a === 'discard' ? btnSecondary : btnPrimary}
            disabled={run.isPending}
            onClick={() => start(a)}
          >
            {ACTION_LABEL[a]}
          </button>
        ))}
      </div>
      {!open &&
        (needsFile ? (
          <div role="alert" className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-amber-950">
            <p className="font-medium">Attach the bill or receipt first.</p>
            <p>A photo or PDF of the bill or receipt is needed before this voucher can be submitted.</p>
            {attachmentInputId && (
              <label htmlFor={attachmentInputId} className={`${btnSecondary} mt-2 inline-flex cursor-pointer items-center`}>
                Add a photo or PDF
              </label>
            )}
          </div>
        ) : (
          <ErrorBanner error={err} />
        ))}
      {open && dialog && (
        <CommentDialog
          title={open.title}
          label={open.label}
          confirmLabel={open.confirm}
          askComment={open.comment}
          required={open.comment}
          pending={run.isPending}
          onClose={() => setDialog(null)}
          onConfirm={(comment) => run.mutate({ action: dialog, comment: comment || undefined })}
        >
          <ErrorBanner error={err} />
        </CommentDialog>
      )}
    </div>
  );
}
