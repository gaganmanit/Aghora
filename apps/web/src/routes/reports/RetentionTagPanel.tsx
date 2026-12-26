import { can, formatINR } from '@aghora/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ArrowRightLeft, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { useMe } from '../../auth';
import { ErrorBanner } from '../../components/ErrorBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { Button, Callout, Card, Dialog, EmptyState, Field, formatDate, Input, Select } from '../../components/ui';
import { projectLabel, useParties, useProjects } from '../../masterData';
import { todayIst } from '../../workflow';

export interface UntaggedRow {
  projectId: string | null;
  projectCode: string | null;
  projectName: string | null;
  partyId: string | null;
  partyName: string | null;
  heldPaise: number;
  firstDate: string;
  lastDate: string;
}

const scopeText = (r: UntaggedRow) =>
  `${r.projectCode ? `${r.projectCode} ${r.projectName}` : 'No project'} · ${r.partyName ?? 'No contractor'}`;

/**
 * Retention payable (2150) recorded without a project or contractor: opening balances and older
 * entries. Releases are checked per project and contractor, so these balances cannot be paid out
 * until the office moves them, with a journal voucher that goes through the usual approvals.
 */
export function RetentionTagPanel() {
  const me = useMe();
  const list = useQuery({
    queryKey: ['reports', 'retention-untagged'],
    queryFn: () => api<{ accountId: string; rows: UntaggedRow[] }>('/api/reports/retention-untagged'),
    staleTime: 0,
  });
  const [moving, setMoving] = useState<UntaggedRow | null>(null);
  const canMove = !!me.data && can(me.data.role, 'vouchers.create');
  const rows = list.data?.rows ?? [];
  return (
    <Card title="Retention to tag" description="Retention held without a project or contractor cannot be released to anyone. Move each amount to the contractor it belongs to. The move is a journal voucher: it is checked and approved like any other." actions={
      <Button variant="ghost" size="sm" icon={RefreshCw} loading={list.isFetching} onClick={() => void list.refetch()}>Refresh</Button>
    }>
      <ErrorBanner error={list.error} />
      {list.isSuccess && rows.length === 0 && (
        <EmptyState icon={ArrowRightLeft} title="Nothing to tag" description="Every retention amount names its project and contractor." />
      )}
      {rows.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {rows.map((r) => (
            <li key={`${r.projectId}:${r.partyId}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="font-medium text-slate-900">{scopeText(r)}</p>
                <p className="text-sm text-slate-500">Entries from {formatDate(r.firstDate)} to {formatDate(r.lastDate)}</p>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-lg font-semibold tabular-nums text-slate-900">{formatINR(r.heldPaise)}</span>
                {canMove && r.heldPaise > 0 && (
                  <Button size="sm" variant="secondary" icon={ArrowRightLeft} onClick={() => setMoving(r)}>Move to a contractor</Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {moving && list.data && <MoveDialog row={moving} accountId={list.data.accountId} onClose={() => setMoving(null)} />}
    </Card>
  );
}

function MoveDialog({ row, accountId, onClose }: { row: UntaggedRow; accountId: string; onClose: () => void }) {
  const navigate = useNavigate();
  const projects = useProjects();
  const parties = useParties();
  const [projectId, setProjectId] = useState(row.projectId ?? '');
  const [partyId, setPartyId] = useState(row.partyId ?? '');
  const [amount, setAmount] = useState<number | null>(row.heldPaise);
  const [date, setDate] = useState(todayIst());
  const contractors = (parties.data ?? []).filter((p) => p.type === 'contractor');
  const valid = !!projectId && !!partyId && !!amount && amount > 0 && amount <= row.heldPaise;
  const create = useMutation({
    mutationFn: () => {
      const to = contractors.find((p) => p.id === partyId)?.name ?? 'contractor';
      return api<{ id: string }>('/api/vouchers', {
        method: 'POST',
        body: {
          // No voucher-level project: each line keeps its own, so the untagged line stays untagged.
          type: 'journal', date, narration: `Tag retention to ${to} (was: ${scopeText(row)})`,
          lines: [
            { accountId, ...(row.projectId ? { projectId: row.projectId } : {}), ...(row.partyId ? { partyId: row.partyId } : {}), debitPaise: amount },
            { accountId, projectId, partyId, creditPaise: amount },
          ],
        },
      });
    },
    onSuccess: (v) => void navigate({ to: '/vouchers/$id', params: { id: v.id } }),
  });
  return (
    <Dialog
      title="Move retention to a contractor"
      description={`From: ${scopeText(row)} (${formatINR(row.heldPaise)} held)`}
      icon={ArrowRightLeft}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!valid} loading={create.isPending} onClick={() => create.mutate()}>Prepare journal</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Project">
          <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">Choose the project</option>
            {(projects.data ?? []).map((p) => <option key={p.id} value={p.id}>{projectLabel(p)}</option>)}
          </Select>
        </Field>
        <Field label="Contractor">
          <Select value={partyId} onChange={(e) => setPartyId(e.target.value)}>
            <option value="">Choose the contractor</option>
            {contractors.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Amount" hint={`Up to ${formatINR(row.heldPaise)}`}>
            <MoneyInput value={amount} onChange={setAmount} invalid={!!amount && amount > row.heldPaise} />
          </Field>
          <Field label="Date">
            <Input type="date" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} />
          </Field>
        </div>
        <Callout tone="info" title="Nothing is moved yet">
          This prepares a draft journal voucher. Submit it, and it moves the amount once it is verified and approved.
        </Callout>
        <ErrorBanner error={create.error} />
      </div>
    </Dialog>
  );
}
