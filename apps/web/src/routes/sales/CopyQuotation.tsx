import { formatINR, OPEN_LEAD_STAGES, TRADE_LABEL } from '@aghora/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Copy } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../api';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Callout, Dialog, Field, Input, Select } from '../../components/ui';
import { LEADS_KEY, QUOTES_KEY, SALES_ROOT, type LeadRow, type QuoteDetail, type QuoteLine } from './types';

/**
 * Pass 12, 1.3: copy a works quotation to another lead. The copy is a new draft priced from today's
 * rate list; each line whose rate changed, or that is no longer on the list, is named on the draft.
 */

const rupees = (paise: number) => formatINR(paise).replace(/\.00$/, '');

export type CopiedQuote = Omit<QuoteDetail, 'lines'> & {
  lines: Array<QuoteLine & { copiedRatePaise: number | null; keptAsTyped: boolean }>;
  copiedFrom: { id: string; docNo: string | null; version: number };
};

/** Where the copy's notes wait for the draft's page. */
export const copyNotesKey = (id: string) => ['sales', 'quotation-copy', id] as const;

/** One sentence per line of a copy that differs from its source. */
export function copyNotes(copy: CopiedQuote): string[] {
  return copy.lines.flatMap((l, i) => {
    const name = `Line ${i + 1}, ${TRADE_LABEL[l.trade]}`;
    if (l.keptAsTyped) return [`${name}: List line no longer active; kept as typed`];
    if (l.copiedRatePaise != null) return [`${name}: Rate changed from ${rupees(l.copiedRatePaise)} to ${rupees(l.ratePaise)} since the source quotation`];
    return [];
  });
}

export function CopyQuotationButton({ quote }: { quote: QuoteDetail }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={Copy} onClick={() => setOpen(true)}>
        Copy to another lead
      </Button>
      {open && <CopyDialog quote={quote} onClose={() => setOpen(false)} />}
    </>
  );
}

function CopyDialog({ quote, onClose }: { quote: QuoteDetail; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const leads = useQuery({ queryKey: LEADS_KEY, queryFn: () => api<LeadRow[]>('/api/leads') });
  const [search, setSearch] = useState('');
  const [leadId, setLeadId] = useState('');
  const term = search.trim().toLowerCase();
  const candidates = (leads.data ?? []).filter(
    (l) => l.path === 'turnkey' && OPEN_LEAD_STAGES.includes(l.stage) && l.id !== quote.leadId && (!term || `${l.name} ${l.leadNo} ${l.phone}`.toLowerCase().includes(term)),
  );
  const copy = useMutation({
    mutationFn: () => api<CopiedQuote>(`/api/quotations/${quote.id}/copy`, { method: 'POST', body: { leadId } }),
    onSuccess: async (made) => {
      qc.setQueryData(copyNotesKey(made.id), { from: made.copiedFrom, notes: copyNotes(made) });
      await Promise.all([qc.invalidateQueries({ queryKey: QUOTES_KEY }), qc.invalidateQueries({ queryKey: SALES_ROOT })]);
      onClose();
      void navigate({ to: '/quotations/$id', params: { id: made.id } });
    },
  });
  return (
    <Dialog
      title="Copy to another lead"
      description="The copy is a new draft at today's rates from the list. This quotation stays as it is."
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!leadId} loading={copy.isPending} onClick={() => copy.mutate()}>
            Copy
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorBanner error={copy.error ?? leads.error} />
        <Field label="Find the lead">
          <Input type="search" value={search} placeholder="Name, lead number or phone" onChange={(e) => setSearch(e.target.value)} />
        </Field>
        <Field label="Lead" hint={candidates.length === 0 && leads.data ? 'No open lead matches' : undefined}>
          <Select value={leadId} onChange={(e) => setLeadId(e.target.value)}>
            <option value="">Choose a lead</option>
            {candidates.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} · {l.leadNo}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}

/** On the copy's draft: where it came from and which lines differ from the source. */
export function CopyNotes({ id }: { id: string }) {
  const notes = useQueryClient().getQueryData<{ from: CopiedQuote['copiedFrom']; notes: string[] }>(copyNotesKey(id));
  if (!notes) return null;
  return (
    <Callout tone="info" title={`Copied from ${notes.from.docNo ? `${notes.from.docNo}${notes.from.version > 1 ? ` v${notes.from.version}` : ''}` : 'a draft'}`}>
      {notes.notes.length === 0 ? (
        <p>Every line is at the same rate as the source.</p>
      ) : (
        <ul aria-label="Lines changed since the source" className="list-disc pl-4">
          {notes.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </Callout>
  );
}
