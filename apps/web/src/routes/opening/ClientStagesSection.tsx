import { BEFORE_ERP_CA_NOTE, CLIENT_STAGE_KINDS, type ClientStageKind } from '@aghora/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api';
import { MoneyInput } from '../../components/MoneyInput';
import { Input, Select } from '../../components/ui';
import { BOOKINGS_KEY, bookingKey, type BookingDetail, type BookingRow } from '../sales/types';
import { RowsEditor } from './RowsEditor';
import type { RowDraft, SectionProps } from './types';

const KIND_LABEL: Record<ClientStageKind, string> = {
  stage: 'A stage demanded before the ERP',
  advance: 'Money received with no demand (token)',
};

interface Ref {
  bookingId?: string;
  stageId?: string | null;
  kind?: ClientStageKind;
  demandedPaise?: number;
  receivedPaise?: number;
  proofDocumentId?: string;
}
const refOf = (r: RowDraft): Ref => (r.ref ?? {}) as Ref;
const kindOf = (r: RowDraft): ClientStageKind => (refOf(r).kind === 'advance' ? 'advance' : 'stage');

/**
 * The row with its amounts as they post: a stage carries what is still unpaid of it (a debit to
 * the client, an old due), money with no demand what was received (a credit, held as advance).
 */
function withAmounts(r: RowDraft, patch: Partial<Ref>): Partial<RowDraft> {
  const ref = { ...refOf(r), ...patch };
  const kind = ref.kind === 'advance' ? 'advance' : 'stage';
  const received = ref.receivedPaise ?? 0;
  const demanded = kind === 'stage' ? (ref.demandedPaise ?? 0) : 0;
  return {
    ref: { ...ref, kind, demandedPaise: demanded, receivedPaise: received, stageId: kind === 'stage' ? (ref.stageId ?? null) : null },
    debitPaise: kind === 'stage' ? Math.max(demanded - received, 0) : 0,
    creditPaise: kind === 'advance' ? received : 0,
  };
}

function useBookings() {
  return useQuery({ queryKey: BOOKINGS_KEY, queryFn: () => api<BookingRow[]>('/api/bookings') });
}

function StagePicker({ row, set, name }: { row: RowDraft; set: (p: Partial<RowDraft>) => void; name: string }) {
  const id = refOf(row).bookingId;
  const booking = useQuery({ queryKey: bookingKey(id ?? ''), queryFn: () => api<BookingDetail>(`/api/bookings/${id}`), enabled: !!id && kindOf(row) === 'stage' });
  return (
    <Select aria-label={name} disabled={kindOf(row) !== 'stage' || !booking.data} value={refOf(row).stageId ?? ''} onChange={(e) => set(withAmounts(row, { stageId: e.target.value || null }))}>
      <option value="">{kindOf(row) === 'stage' ? 'Choose the stage' : 'No stage'}</option>
      {(booking.data?.stages ?? [])
        .filter((s) => s.state === 'pending' || s.state === 'before_erp')
        .map((s) => (
          <option key={s.id} value={s.id}>
            {s.lineNo}. {s.name}
          </option>
        ))}
    </Select>
  );
}

interface FiledDoc {
  id: string;
  title: string;
}

function ProofPicker({ row, set, name }: { row: RowDraft; set: (p: Partial<RowDraft>) => void; name: string }) {
  const party = row.partyId;
  const project = row.projectId;
  const docs = useQuery({
    queryKey: ['opening', 'client-proofs', party, project],
    enabled: !!party,
    queryFn: async () => {
      const [a, b] = await Promise.all([
        api<FiledDoc[]>(`/api/dms/documents?${new URLSearchParams({ partyId: party! })}`),
        project ? api<FiledDoc[]>(`/api/dms/documents?${new URLSearchParams({ projectId: project })}`) : Promise.resolve([]),
      ]);
      return [...a, ...b.filter((d) => !a.some((x) => x.id === d.id))];
    },
  });
  return (
    <Select aria-label={name} disabled={!party} value={refOf(row).proofDocumentId ?? ''} onChange={(e) => set(withAmounts(row, { proofDocumentId: e.target.value || undefined }))}>
      <option value="">{docs.data?.length === 0 ? 'File the proof in Documents first' : 'Choose the filed proof'}</option>
      {(docs.data ?? []).map((d) => (
        <option key={d.id} value={d.id}>
          {d.title}
        </option>
      ))}
    </Select>
  );
}

/**
 * Pass 11, 2.3: client money taken before the ERP, one row per stage demanded before the books
 * started (what was demanded, what of it was received, the old demand's number and date) or per
 * token received with no demand. Each row needs a proof filed in Documents on the client or the
 * project. No invoice is raised and GSTR-1 is unchanged.
 */
export function ClientStagesSection({ opening, rows, editable }: SectionProps) {
  const bookings = (useBookings().data ?? []).filter((b) => b.stage !== 'cancelled');
  return (
    <RowsEditor
      section="client_stages"
      opening={opening}
      rows={rows}
      editable={editable}
      noun="entry"
      blank={{ ref: { kind: 'stage', stageId: null, demandedPaise: 0, receivedPaise: 0 }, debitPaise: 0, creditPaise: 0 }}
      intro={
        <div className="space-y-1 text-sm text-slate-600">
          <p>
            One row for each stage a client was asked to pay before the books started, and each token taken with no demand. The money is already in the bank balance, so a stage fully paid posts nothing; what is still unpaid is an old due from its own date; a token is held as the client's advance. No invoice is raised, and nothing goes to GSTR-1.
          </p>
          <p className="text-label text-slate-500">{BEFORE_ERP_CA_NOTE}</p>
        </div>
      }
      fields={[
        {
          label: 'Booking',
          wide: true,
          cell: (r, set, name) => (
            <Select
              aria-label={name}
              value={refOf(r).bookingId ?? ''}
              onChange={(e) => {
                const b = bookings.find((x) => x.id === e.target.value);
                set({ partyId: b?.clientPartyId ?? null, projectId: b?.projectId ?? null, ...withAmounts(r, { bookingId: b?.id, stageId: null, proofDocumentId: undefined }) });
              }}
            >
              <option value="">Choose the booking</option>
              {bookings.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.bookingNo} · {b.clientName} · {b.projectName}
                </option>
              ))}
            </Select>
          ),
        },
        {
          label: 'What it is',
          cell: (r, set, name) => (
            <Select aria-label={name} value={kindOf(r)} onChange={(e) => set(withAmounts(r, { kind: e.target.value as ClientStageKind }))}>
              {CLIENT_STAGE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </Select>
          ),
        },
        { label: 'Stage', cell: (r, set, name) => <StagePicker row={r} set={set} name={name} /> },
        {
          label: 'Old demand or receipt no.',
          cell: (r, set, name) => <Input aria-label={name} maxLength={40} value={r.docNo ?? ''} onChange={(e) => set({ docNo: e.target.value })} />,
        },
        {
          label: 'Its date',
          cell: (r, set, name) => <Input aria-label={name} type="date" max={opening.asOf} value={r.docDate ?? ''} onChange={(e) => set({ docDate: e.target.value || null })} />,
        },
        {
          label: 'Demanded',
          cell: (r, set, name) => (
            <MoneyInput aria-label={name} align="right" disabled={kindOf(r) !== 'stage'} value={kindOf(r) === 'stage' ? refOf(r).demandedPaise || null : null} onChange={(p) => set(withAmounts(r, { demandedPaise: p != null && Number.isFinite(p) ? p : 0 }))} />
          ),
        },
        {
          label: 'Received',
          cell: (r, set, name) => (
            <MoneyInput aria-label={name} align="right" value={refOf(r).receivedPaise ?? null} onChange={(p) => set(withAmounts(r, { receivedPaise: p != null && Number.isFinite(p) ? p : 0 }))} />
          ),
        },
        { label: 'Proof in Documents', wide: true, cell: (r, set, name) => <ProofPicker row={r} set={set} name={name} /> },
      ]}
    />
  );
}
