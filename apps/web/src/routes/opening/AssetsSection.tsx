import { OPENING_ASSETS_NOTE, type AssetCategory, type CustodianType } from '@aghora/shared';
import { MoneyInput } from '../../components/MoneyInput';
import { Input, Select } from '../../components/ui';
import { projectLabel, useProjects } from '../../masterData';
import { ContractorSelect, PersonSelect } from '../site/parts';
import { RowsEditor } from './RowsEditor';
import type { RowDraft, SectionProps } from './types';

interface Ref {
  name?: string;
  category?: AssetCategory;
  qty?: number;
  makeModel?: string | null;
  acquiredOn?: string;
  custodianType?: CustodianType;
  custodianUserId?: string | null;
  custodianContractorId?: string | null;
}
const refOf = (r: RowDraft): Ref => (r.ref ?? {}) as Ref;
const withRef = (r: RowDraft, patch: Partial<Ref>): Partial<RowDraft> => ({ ref: { ...refOf(r), ...patch } as Record<string, unknown> });

/**
 * Pass 11, 3.2: the tools and machines the firm already owns on the start date, one row each (or a
 * batch of identical pieces): the site and who holds it, what it is, when it was bought and what it
 * cost. The cost goes on 1210 or 1220, and when the opening posts each row enters the asset register.
 */
export function AssetsSection({ opening, rows, editable }: SectionProps) {
  const projects = (useProjects().data ?? []).filter((p) => p.status === 'active');
  return (
    <RowsEditor
      section="assets"
      opening={opening}
      rows={rows}
      editable={editable}
      noun="tool or machine"
      blank={{ ref: { category: 'machinery', qty: 1, custodianType: 'user' }, debitPaise: 0, creditPaise: 0 }}
      intro={
        <div className="space-y-1 text-sm text-slate-600">
          <p>
            Each tool or machine the firm owns on the start date. When the opening posts, each row goes into the asset register with its cost already in the books. Small tools under the capitalisation limit a piece go in as opening stock instead.
          </p>
          <p className="text-label text-slate-500">{OPENING_ASSETS_NOTE}</p>
        </div>
      }
      fields={[
        {
          label: 'Name',
          wide: true,
          cell: (r, set, name) => <Input aria-label={name} maxLength={150} value={refOf(r).name ?? ''} onChange={(e) => set(withRef(r, { name: e.target.value }))} />,
        },
        {
          label: 'Kind',
          cell: (r, set, name) => (
            <Select aria-label={name} value={refOf(r).category ?? 'machinery'} onChange={(e) => set(withRef(r, { category: e.target.value as AssetCategory }))}>
              <option value="machinery">Machinery</option>
              <option value="tool">Tool</option>
            </Select>
          ),
        },
        {
          label: 'Pieces',
          cell: (r, set, name) => (
            <Input aria-label={name} inputMode="numeric" value={refOf(r).qty ?? ''} onChange={(e) => set(withRef(r, { qty: /^\d+$/.test(e.target.value) ? Number(e.target.value) : undefined }))} />
          ),
        },
        {
          label: 'Site',
          cell: (r, set, name) => (
            <Select aria-label={name} value={r.projectId ?? ''} onChange={(e) => set({ projectId: e.target.value || null, ...withRef(r, { custodianUserId: null }) })}>
              <option value="">Choose the site</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {projectLabel(p)}
                </option>
              ))}
            </Select>
          ),
        },
        {
          label: 'Held by',
          cell: (r, set, name) => (
            <Select
              aria-label={name}
              value={refOf(r).custodianType ?? 'user'}
              onChange={(e) => set(withRef(r, { custodianType: e.target.value as CustodianType, custodianUserId: null, custodianContractorId: null }))}
            >
              <option value="user">A person of the firm</option>
              <option value="contractor">A contractor</option>
            </Select>
          ),
        },
        {
          label: 'Holder',
          cell: (r, set, name) =>
            refOf(r).custodianType === 'contractor' ? (
              <ContractorSelect aria-label={name} value={refOf(r).custodianContractorId ?? ''} onChange={(id) => set(withRef(r, { custodianContractorId: id || null }))} placeholder="Choose the contractor" />
            ) : (
              <PersonSelect
                aria-label={name}
                projectId={r.projectId ?? ''}
                disabled={!r.projectId}
                value={refOf(r).custodianUserId ?? ''}
                onChange={(id) => set(withRef(r, { custodianUserId: id || null }))}
                placeholder={r.projectId ? 'Choose a person' : 'Choose the site first'}
              />
            ),
        },
        {
          label: 'Bought on',
          cell: (r, set, name) => <Input aria-label={name} type="date" max={opening.asOf} value={refOf(r).acquiredOn ?? ''} onChange={(e) => set(withRef(r, { acquiredOn: e.target.value || undefined }))} />,
        },
        {
          label: 'Cost',
          cell: (r, set, name) => (
            <MoneyInput aria-label={name} align="right" value={r.debitPaise || null} onChange={(p) => set({ debitPaise: p != null && Number.isFinite(p) ? p : 0, creditPaise: 0 })} />
          ),
        },
        {
          label: 'Make and model',
          wide: true,
          cell: (r, set, name) => <Input aria-label={name} maxLength={100} value={refOf(r).makeModel ?? ''} onChange={(e) => set(withRef(r, { makeModel: e.target.value || null }))} />,
        },
      ]}
    />
  );
}
