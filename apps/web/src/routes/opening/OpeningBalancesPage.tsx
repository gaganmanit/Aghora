import { can, formatINR, OPENING_CA_NOTE, OPENING_SECTION_LABEL, type OpeningSection } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Scale } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { useRequestId } from '../../components/useRequestId';
import { useWorkflowActions } from '../../components/WorkflowActions';
import { Button, Callout, Card, Field, formatDate, Input, LoadingState, PageHeader, StatusBadge, Tabs, Textarea, cn, toast } from '../../components/ui';
import { todayIst } from '../../workflow';
import { OPENING_SECTION_VIEWS } from './sections';
import { OPENING_KEY, type Opening, type OpeningCurrent } from './types';

/** The totals of the whole opening: red until debits and credits agree. */
function TotalsBar({ opening }: { opening: Opening }) {
  const balanced = opening.differencePaise === 0;
  return (
    <div
      role="status"
      aria-label="Totals"
      className={cn('rounded-lg border px-4 py-3 text-sm font-medium tabular-nums', balanced ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : 'border-red-200 bg-red-50 text-red-800')}
    >
      Debits {formatINR(opening.debitPaise)} · Credits {formatINR(opening.creditPaise)} · Difference {formatINR(Math.abs(opening.differencePaise))}
      {!balanced && <span className="mt-1 block font-normal">Submit waits until the difference is zero. Nothing is parked in a difference account.</span>}
    </div>
  );
}

function StartOpening() {
  const qc = useQueryClient();
  const [asOf, setAsOf] = useState('');
  const [note, setNote] = useState('');
  const requestId = useRequestId({ asOf, note });
  const start = useMutation({
    mutationFn: () => api('/api/opening-balances', { method: 'POST', body: { asOf, note: note.trim() || null, requestId } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: OPENING_KEY });
      toast.success('Opening started');
    },
  });
  return (
    <Card className="max-w-xl space-y-4 p-5">
      <p className="text-sm text-slate-600">
        Pick the day the books start. Every balance on that day goes here: cash and bank, old bills and invoices still open, partners' capital and any other ledger. It posts as one journal on that day once the owner approves it.
      </p>
      <Field label="Start date" hint="On or before the first entry in the books, and not after today.">
        <Input type="date" max={todayIst()} value={asOf} onChange={(e) => setAsOf(e.target.value)} />
      </Field>
      <Field label="Note (optional)">
        <Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <ErrorBanner error={start.error} />
      <Button disabled={!asOf} loading={start.isPending} onClick={() => start.mutate()}>
        Start the opening
      </Button>
    </Card>
  );
}

function OpeningView({ opening, sections }: { opening: Opening; sections: OpeningSection[] }) {
  const qc = useQueryClient();
  const me = useMe().data;
  const views = OPENING_SECTION_VIEWS.filter((v) => sections.includes(v.key));
  const [tab, setTab] = useState<OpeningSection>(views[0]?.key ?? 'cash_bank');
  const editable = opening.status === 'draft' && !!me && me.id === opening.createdBy && can(me.role, 'vouchers.create');
  const balanced = opening.differencePaise === 0;
  const workflow = useWorkflowActions({
    docType: 'opening_balance',
    doc: { id: opening.id, status: opening.status, createdBy: opening.createdBy, createdByRole: opening.createdByRole, amountPaise: opening.debitPaise },
    only: balanced ? undefined : ['discard', 'reject', 'cancel'],
    dialogs: {
      cancel: {
        title: 'Cancel the opening',
        description: 'A reversal is posted on the start date. This is refused once anything else has been posted; then correct it with a voucher.',
        label: 'Why is it cancelled?',
        confirm: 'Cancel the opening',
        comment: true,
      },
    },
    onDone: () => void qc.invalidateQueries({ queryKey: OPENING_KEY }),
  });
  const current = views.find((v) => v.key === tab) ?? views[0];
  return (
    <>
      <PageHeader
        title="Opening balances"
        badge={<StatusBadge status={opening.status} />}
        meta={
          <>
            <span>As on {formatDate(opening.asOf)}</span>
            {opening.docNo && <span>· {opening.docNo}</span>}
            {opening.createdByName && <span>· made by {opening.createdByName}</span>}
          </>
        }
        actions={workflow.buttons}
      />
      <div className="space-y-4">
        {workflow.feedback}
        <TotalsBar opening={opening} />
        <Callout tone="info">{OPENING_CA_NOTE}</Callout>
        {views.length > 0 && current && (
          <Card className="p-4 md:p-5">
            <Tabs
              label="Sections of the opening"
              value={current.key}
              onChange={setTab}
              tabs={views.map((v) => ({ id: v.key, label: OPENING_SECTION_LABEL[v.key], count: opening.bySection[v.key]?.rows.length ?? 0 }))}
            />
            <current.Component key={current.key} opening={opening} rows={opening.bySection[current.key]?.rows ?? []} editable={editable} />
          </Card>
        )}
      </div>
    </>
  );
}

/**
 * Pass 11, 1.1: the one opening of the firm. The owner and the accountant make it and fill its
 * sections; a manager or the owner checks it; the owner approves it and it posts as one journal on
 * the start date. Submit waits until debits and credits agree.
 */
export function OpeningBalancesPage() {
  const q = useQuery({ queryKey: OPENING_KEY, queryFn: () => api<OpeningCurrent>('/api/opening-balances/current') });
  const me = useMe().data;
  if (q.isPending) return <LoadingState />;
  if (q.error || !q.data) return <ErrorBanner error={q.error} />;
  if (q.data.opening) return <OpeningView opening={q.data.opening} sections={q.data.sections} />;
  return (
    <>
      <PageHeader title="Opening balances" description="What the firm has and owes on the day the books start." />
      {me && can(me.role, 'vouchers.create') ? (
        <StartOpening />
      ) : (
        <Callout tone="info" icon={Scale}>
          No opening has been started. The owner or the accountant starts it.
        </Callout>
      )}
    </>
  );
}
