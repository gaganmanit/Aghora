import type { Action, DocStatus, DocType, Role, TransitionContext } from '@aghora/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LucideIcon } from 'lucide-react';
import { CircleCheck, CircleX, Paperclip, Send, ShieldCheck, Trash2, Undo2 } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import { useMe } from '../auth';
import { ACTION_LABEL, actionUrl, allowedActions, DOC_LABEL } from '../workflow';
import { CommentDialog } from './CommentDialog';
import { ErrorBanner } from './ErrorBanner';
import { Button, buttonClass, type ButtonSize } from './ui/Button';
import { Callout } from './ui/Callout';
import { toast } from './ui/Toast';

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
  /** A change waiting on an issued document (a purchase order change), decided on its page. */
  pendingChange?: boolean;
  /** For a pending change: what it adds to the document's amount (negative when it lowers it). `amountPaise` is the total after it. */
  changePaise?: number;
}

/**
 * The money waiting for approval in `items`: a document's amount, but for a change to an issued
 * order only what the change adds (a change that lowers the order adds nothing), not the order's
 * whole new total, which was approved before.
 */
export function inboxAmountPaise(items: InboxItem[]): number {
  return items.reduce((t, d) => t + (d.pendingChange ? Math.max(0, d.changePaise ?? 0) : d.amountPaise), 0);
}

export const inboxQuery = queryOptions({ queryKey: ['approvals'], queryFn: () => api<InboxItem[]>('/api/approvals/inbox') });

/** What the button rules need beyond the document: the user and the owner self-approval setting. */
export function useWorkflowContext() {
  const me = useMe().data;
  const office = !!me && me.role !== 'supervisor';
  const setting = useQuery({
    queryKey: ['settings', 'approval.owner_self_approve'],
    queryFn: () => api<{ key: string; value: unknown }>('/api/settings/approval.owner_self_approve'),
    enabled: office,
  });
  const limit = useQuery({
    queryKey: ['settings', 'po.owner_approval_threshold_paise'],
    queryFn: () => api<{ key: string; value: unknown }>('/api/settings/po.owner_approval_threshold_paise'),
    enabled: office,
  });
  return {
    me,
    ownerSelfApprove: setting.data?.value === true,
    ownerApprovalThresholdPaise: typeof limit.data?.value === 'number' ? limit.data.value : null,
  };
}

const DIALOG: Partial<Record<Action, StepDialog>> = {
  reject: { title: 'Reject document', description: 'It goes back to its maker with your reason.', label: 'Why is it rejected?', confirm: 'Reject', comment: true },
  cancel: {
    title: 'Cancel posted document',
    description: 'A reversal entry is posted, so the books show both the entry and its reversal.',
    label: 'Reason for cancelling (a reversal entry is posted)',
    confirm: 'Cancel document',
    comment: true,
  },
  discard: { title: 'Discard this draft?', description: 'The draft and its attachments are removed. This cannot be undone.', confirm: 'Discard draft', comment: false },
};

const ICON: Record<Action, LucideIcon> = {
  submit: Send,
  verify: ShieldCheck,
  approve: CircleCheck,
  reject: CircleX,
  cancel: Undo2,
  discard: Trash2,
};
const DONE: Record<Action, string> = {
  submit: 'submitted',
  verify: 'verified',
  approve: 'approved',
  reject: 'rejected',
  cancel: 'cancelled and reversed',
  discard: 'discarded',
};
const NEGATIVE = new Set<Action>(['reject', 'cancel', 'discard']);
/** Documents that post no ledger entry, so cancelling one reverses nothing. */
const NO_ENTRY_DOCS = new Set<DocType>(['indent', 'purchase_order', 'work_order', 'measurement', 'dpr', 'qa_inspection', 'handover', 'rectification', 'quotation', 'job_measurement']);

/** Words for a step's confirm dialog, to ask for a comment (e.g. approving a bill that does not match its order). */
export interface StepDialog {
  title: string;
  label?: string;
  description?: string;
  confirm: string;
  comment: boolean;
  /** The comment must be given. */
  required?: boolean;
}

interface WorkflowProps {
  docType: DocType;
  doc: { id: string; status: DocStatus; createdBy: string; createdByRole?: Role | null; amountPaise?: number; rules?: Partial<TransitionContext> };
  /** Replaces or adds a step's dialog (e.g. approve with a comment). */
  dialogs?: Partial<Record<Action, StepDialog>>;
  /** Labels per step, e.g. "Issue order" for approve. */
  labels?: Partial<Record<Action, string>>;
  only?: readonly Action[];
  /** Conditional submission on routes that check the displayed document revision. */
  submitRevision?: string;
  /** All decisions on a version-bound detail view require the reviewed version and operator. */
  reviewHeaders?: Record<string, string>;
  /** The server's inbox lists this document for the user (the inbox page, whose items carry no creator role). */
  awaitingMe?: boolean;
  /** File input to point at when submit fails for want of an attachment. */
  attachmentInputId?: string;
  /** What the missing attachment is, when it is not a bill or receipt (e.g. a photo of the damage). */
  attachmentHint?: { title: string; body: string };
  onDone?: (action: Action) => void;
  /** Lets a detail page refresh a version or assignment refused by the server. */
  onError?: (error: unknown, action: Action) => void;
  size?: ButtonSize;
}

/**
 * Workflow buttons for a document, shown per the shared maker-checker rules, split in two so
 * a page can put the buttons in its header and the feedback (errors) under it. The next
 * step is the primary button; reject, cancel and discard are quieter and ask first (reject
 * and cancel for a reason, discard for a confirmation). `buttons` is null when the user has
 * nothing to do.
 */
export function useWorkflowActions({ docType, doc, only, submitRevision, reviewHeaders, awaitingMe, attachmentInputId, attachmentHint, onDone, onError, size = 'md', dialogs, labels }: WorkflowProps): {
  buttons: ReactNode;
  feedback: ReactNode;
} {
  const qc = useQueryClient();
  const ctx = useWorkflowContext();
  const [dialog, setDialog] = useState<Action | null>(null);

  const run = useMutation({
    mutationFn: ({ action, comment }: { action: Action; comment?: string }) =>
      api(actionUrl(docType, doc.id, action), {
        method: 'POST',
        headers: reviewHeaders ?? (action === 'submit' && submitRevision ? { 'if-match': JSON.stringify(submitRevision) } : undefined),
        body: comment ? { comment } : {},
      }),
    onError: (error, { action }) => onError?.(error, action),
    onSuccess: async (_data, { action }) => {
      setDialog(null);
      const done =
        action === 'cancel' && NO_ENTRY_DOCS.has(docType)
          ? 'cancelled'
          : action === 'cancel' && docType === 'jv_approval'
            ? 'sign-off revoked'
            : DONE[action];
      toast.success(docType === 'work_order' && action === 'approve' ? 'Work order approval recorded' : `${DOC_LABEL[docType]} ${done}`);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['docs'] }),
        qc.invalidateQueries({ queryKey: ['approvals'] }),
        qc.invalidateQueries({ queryKey: ['docs', docType] }),
        qc.invalidateQueries({ queryKey: ['doc', docType, doc.id] }),
      ]);
      onDone?.(action);
    },
  });

  if (!ctx.me) return { buttons: null, feedback: null };
  const actions = allowedActions({
    docType,
    amountPaise: doc.amountPaise,
    ownerApprovalThresholdPaise: ctx.ownerApprovalThresholdPaise,
    role: ctx.me.role,
    userId: ctx.me.id,
    status: doc.status,
    createdBy: doc.createdBy,
    creatorRole: doc.createdByRole ?? undefined,
    rules: doc.rules,
    ownerSelfApprove: ctx.ownerSelfApprove,
    awaitingMe: awaitingMe ?? false,
  }).filter((a) => !only || only.includes(a));
  if (actions.length === 0) return { buttons: null, feedback: null };

  const dialogOf = (a: Action) => dialogs?.[a] ?? DIALOG[a];
  const start = (action: Action) => {
    run.reset();
    if (dialogOf(action)) setDialog(action);
    else run.mutate({ action });
  };
  const err = run.error;
  const needsFile = err instanceof ApiError && err.code === 'ATTACHMENT_REQUIRED';
  const permittedDialog = dialog && actions.includes(dialog) ? dialog : null;
  const open = permittedDialog ? dialogOf(permittedDialog) : undefined;
  // Quiet actions first, the next step last (rightmost, where the eye ends).
  const ordered = [...actions.filter((a) => NEGATIVE.has(a)), ...actions.filter((a) => !NEGATIVE.has(a))];

  const buttons = (
    <>
      {ordered.map((a) => (
        <Button
          key={a}
          size={size}
          icon={ICON[a]}
          variant={NEGATIVE.has(a) ? 'danger-soft' : 'primary'}
          disabled={run.isPending}
          loading={run.isPending && run.variables?.action === a && !open}
          onClick={() => start(a)}
        >
          {labels?.[a] ?? ACTION_LABEL[a]}
        </Button>
      ))}
      {open && permittedDialog && (
        <CommentDialog
          title={open.title}
          label={open.label}
          description={open.description}
          confirmLabel={open.confirm}
          askComment={open.comment}
          required={open.required ?? open.comment}
          pending={run.isPending}
          onClose={() => setDialog(null)}
          onConfirm={(comment) => run.mutate({ action: permittedDialog, comment: comment || undefined })}
        >
          <ErrorBanner error={err} />
        </CommentDialog>
      )}
    </>
  );

  const feedback = open ? null : needsFile ? (
    <Callout
      tone="warning"
      role="alert"
      icon={Paperclip}
      title={attachmentHint?.title ?? 'Attach the bill or receipt first.'}
      action={
        attachmentInputId && (
          <label htmlFor={attachmentInputId} className={buttonClass({ variant: 'secondary', size: 'sm', className: 'cursor-pointer' })}>
            Add a photo or PDF
          </label>
        )
      }
    >
      <p>{attachmentHint?.body ?? `A photo or PDF of the bill or receipt is needed before this ${DOC_LABEL[docType].toLowerCase()} can be submitted.`}</p>
    </Callout>
  ) : err ? (
    <ErrorBanner error={err} />
  ) : null;

  return { buttons, feedback };
}

/** The buttons with their feedback underneath, in one block (the approvals inbox). */
export function WorkflowActions(props: WorkflowProps) {
  const { buttons, feedback } = useWorkflowActions(props);
  if (!buttons) return null;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">{buttons}</div>
      {feedback}
    </div>
  );
}
