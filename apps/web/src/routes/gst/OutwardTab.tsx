import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Download, FileText, Printer } from 'lucide-react';
import type { ReactNode } from 'react';
import { api } from '../../api';
import { csvRupees, downloadCsv } from '../../components/charts';
import { ErrorBanner } from '../../components/ErrorBanner';
import { Button, Card, DataTable, EmptyState, FootCell, formatDate, formatPortalDate, Money, type Column } from '../../components/ui';
import { GST_KEY, GST_STATE, stateName, taxOf, type Gstr1, type Gstr1CreditNote, type RateRow } from './types';

const rate = (bps: number) => `${bps / 100}%`;
const sum = (rows: RateRow[], k: keyof RateRow) => rows.reduce((t, r) => t + (r[k] as number), 0);

function Section({ title, description, count, children }: { title: string; description: string; count: number; children: ReactNode }) {
  return (
    <Card
      title={
        <span className="flex items-center gap-2">
          {title}
          <span className="rounded-full bg-slate-100 px-2 py-px text-micro font-semibold text-slate-600 tabular-nums">{count}</span>
        </span>
      }
      description={description}
      flush
      className="break-inside-avoid"
    >
      {children}
    </Card>
  );
}

const taxCols = <T extends RateRow>(): Column<T>[] => [
  { header: 'Taxable', numeric: true, cell: (r) => <Money paise={r.taxablePaise} /> },
  { header: 'IGST', numeric: true, hideOnSmall: true, cell: (r) => <Money paise={r.igstPaise} muted /> },
  { header: 'CGST', numeric: true, hideOnSmall: true, cell: (r) => <Money paise={r.cgstPaise} muted /> },
  { header: 'SGST', numeric: true, hideOnSmall: true, cell: (r) => <Money paise={r.sgstPaise} muted /> },
];

function TaxFoot({ rows, lead }: { rows: RateRow[]; lead: number }) {
  return (
    <tr>
      <FootCell colSpan={lead}>Total</FootCell>
      <FootCell numeric>
        <Money paise={sum(rows, 'taxablePaise')} />
      </FootCell>
      <FootCell numeric hideOnSmall>
        <Money paise={sum(rows, 'igstPaise')} />
      </FootCell>
      <FootCell numeric hideOnSmall>
        <Money paise={sum(rows, 'cgstPaise')} />
      </FootCell>
      <FootCell numeric hideOnSmall>
        <Money paise={sum(rows, 'sgstPaise')} />
      </FootCell>
    </tr>
  );
}

type B2bRow = Gstr1['b2b'][number] & RateRow & { key: string };
type NoteRow = Gstr1CreditNote & RateRow & { key: string };

/** Review I-5: where a credit note goes on the portal. */
const SUPPLY_LABEL = {
  inter_registered: 'Inter-state, registered',
  intra_registered: 'Intra-state, registered',
  inter_unregistered: 'Inter-state, unregistered',
  intra_unregistered: 'Intra-state, unregistered',
} as const;
const NOTE_TABLE: Record<Gstr1CreditNote['table'], string> = { cdnr: 'CDNR', cdnur: 'CDNUR', b2cs: 'In B2C others' };
/** The portal's place of supply, "23-Madhya Pradesh". */
const portalState = (code: string) => (GST_STATE[code] ? `${code}-${GST_STATE[code]}` : code);

/** GSTR-1 style summary of outward supplies from approved sales invoices, for the CA to file from. */
export function OutwardTab({ period }: { period: string }) {
  const q = useQuery({ queryKey: [...GST_KEY, 'gstr1', period], queryFn: () => api<Gstr1>(`/api/gst/gstr1?period=${period}`) });
  if (q.error) return <ErrorBanner error={q.error} />;
  const g = q.data;
  if (q.isPending || !g) return <DataTable columns={[{ header: 'Invoice', cell: () => null }]} rows={[]} rowKey={() => ''} loading />;
  const creditNotes = g.creditNotes ?? [];
  const exempt = g.exemptNonGst?.rows ?? [];
  if (g.totals.invoiceCount === 0 && exempt.length === 0 && g.advancesReceived.length === 0 && g.advancesAdjusted.length === 0 && creditNotes.length === 0)
    return <EmptyState bordered icon={FileText} title={`No tax invoices in ${period}`} description="Approved sales invoices of the month are summarised here the way GSTR-1 asks for them." />;

  // Pass 10, 1.6: older servers send only the single map; treat it as all B2C then.
  const hsnB2b = g.hsnB2b ?? [];
  const hsnB2c = g.hsnB2c ?? (g.hsnB2b ? [] : g.hsn);
  const b2bRows: B2bRow[] = g.b2b.flatMap((i) => i.rates.map((r) => ({ ...i, ...r, key: `${i.invoiceId}:${r.gstBps}` })));
  const noteRows: NoteRow[] = creditNotes.flatMap((n) => n.rates.map((r) => ({ ...n, ...r, key: `${n.noteId}:${r.gstBps}` })));
  const cdnr = noteRows.filter((r) => r.table === 'cdnr');
  const cdnur = noteRows.filter((r) => r.table === 'cdnur');
  const exportCsv = () => {
    downloadCsv(
      `GSTR1-B2B-${period}.csv`,
      ['GSTIN of recipient', 'Receiver name', 'Invoice number', 'Invoice date', 'Invoice value', 'Place of supply', 'Reverse charge', 'Rate', 'Taxable value', 'IGST', 'CGST', 'SGST'],
      b2bRows.map((r) => [r.gstin, r.recipientName, r.invoiceNo, formatPortalDate(r.date), csvRupees(r.valuePaise), stateName(r.placeOfSupply), r.reverseCharge, r.gstBps / 100, csvRupees(r.taxablePaise), csvRupees(r.igstPaise), csvRupees(r.cgstPaise), csvRupees(r.sgstPaise)]),
    );
    // Review N-4: every GSTR-1 CSV writes dates dd-mmm-yyyy (formatPortalDate), as the offline tool reads them.
    // Review I-5: table 9B in the portal's CDNR and CDNUR columns (notes netted into B2C others are in table 7 already).
    if (cdnr.length > 0)
      downloadCsv(
        `GSTR1-CDNR-${period}.csv`,
        ['GSTIN/UIN of Recipient', 'Receiver Name', 'Note Number', 'Note Date', 'Note Type', 'Place Of Supply', 'Reverse Charge', 'Note Supply Type', 'Note Value', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount'],
        cdnr.map((r) => [r.gstin, r.recipientName, r.noteNo, formatPortalDate(r.date), r.noteType, portalState(r.placeOfSupply), 'N', 'Regular B2B', csvRupees(r.valuePaise), '', r.gstBps / 100, csvRupees(r.taxablePaise), 0]),
      );
    if (cdnur.length > 0)
      downloadCsv(
        `GSTR1-CDNUR-${period}.csv`,
        ['UR Type', 'Note Number', 'Note Date', 'Note Type', 'Place Of Supply', 'Note Value', 'Applicable % of Tax Rate', 'Rate', 'Taxable Value', 'Cess Amount'],
        cdnur.map((r) => ['B2CL', r.noteNo, formatPortalDate(r.date), r.noteType, portalState(r.placeOfSupply), csvRupees(r.valuePaise), '', r.gstBps / 100, csvRupees(r.taxablePaise), 0]),
      );
    for (const [name, rows] of [['b2b', hsnB2b], ['b2c', hsnB2c]] as const)
      downloadCsv(
        `hsn-${name}-${period}.csv`,
        ['SAC/HSN', 'Rate', 'Invoices', 'Taxable value', 'IGST', 'CGST', 'SGST'],
        rows.map((h) => [h.sac, h.gstBps / 100, h.count, csvRupees(h.taxablePaise), csvRupees(h.igstPaise), csvRupees(h.cgstPaise), csvRupees(h.sgstPaise)]),
      );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-card print:hidden">
        <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
          <div>
            <dt className="text-label text-slate-500">Invoices</dt>
            <dd className="font-semibold text-slate-900 tabular-nums">{g.totals.invoiceCount}</dd>
          </div>
          <div>
            <dt className="text-label text-slate-500">Taxable value</dt>
            <dd className="font-semibold text-slate-900">
              <Money paise={g.totals.all.taxablePaise} />
            </dd>
          </div>
          <div>
            <dt className="text-label text-slate-500">Output tax</dt>
            <dd className="font-semibold text-slate-900">
              <Money paise={taxOf(g.totals.all)} />
            </dd>
          </div>
        </dl>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" icon={Download} onClick={exportCsv}>
            CSV for the CA
          </Button>
          <Button variant="secondary" size="sm" icon={Printer} onClick={() => window.print()}>
            Print
          </Button>
        </div>
      </div>

      <Section title="B2B invoices (table 4A)" description="Supplies to GST-registered clients, invoice-wise and rate-wise." count={g.b2b.length}>
        <DataTable<B2bRow>
          bare
          label="B2B invoices"
          rows={b2bRows}
          rowKey={(r) => r.key}
          empty="No invoices to registered clients this month."
          columns={[
            {
              header: 'Invoice',
              cell: (r) => (
                <div className="leading-5">
                  <Link to="/invoices/$id" params={{ id: r.invoiceId }} className="font-medium text-slate-900 tabular-nums hover:text-blue-700 hover:underline">
                    {r.invoiceNo}
                  </Link>
                  <p className="text-label text-slate-500">{formatDate(r.date)}</p>
                </div>
              ),
            },
            {
              header: 'Recipient',
              cell: (r) => (
                <div className="min-w-[10rem] leading-5">
                  <p className="truncate font-medium text-slate-900">{r.recipientName}</p>
                  <p className="text-label text-slate-500 tabular-nums">{r.gstin}</p>
                </div>
              ),
            },
            { header: 'Place of supply', cell: (r) => <span className="whitespace-nowrap text-slate-600">{stateName(r.placeOfSupply)}</span> },
            { header: 'Rate', numeric: true, cell: (r) => rate(r.gstBps) },
            ...taxCols<B2bRow>(),
          ]}
          foot={b2bRows.length > 0 ? <TaxFoot rows={b2bRows} lead={4} /> : undefined}
        />
      </Section>

      {g.b2cl.length > 0 && (
        <Section title="B2C large (table 5)" description="Inter-state invoices to unregistered clients above ₹1 lakh." count={g.b2cl.length}>
          <DataTable<Gstr1['b2cl'][number] & RateRow & { key: string }>
            bare
            label="B2C large invoices"
            rows={g.b2cl.flatMap((i) => i.rates.map((r) => ({ ...i, ...r, key: `${i.invoiceId}:${r.gstBps}` })))}
            rowKey={(r) => r.key}
            columns={[
              { header: 'Invoice', cell: (r) => <span className="font-medium tabular-nums">{r.invoiceNo}</span> },
              { header: 'Date', cell: (r) => formatDate(r.date) },
              { header: 'Place of supply', cell: (r) => stateName(r.placeOfSupply) },
              { header: 'Rate', numeric: true, cell: (r) => rate(r.gstBps) },
              ...taxCols(),
            ]}
          />
        </Section>
      )}

      {creditNotes.length > 0 && (
        <Section
          title="Credit notes (table 9B)"
          description="Posted credit notes of the month, note-wise and rate-wise. Registered buyers go in CDNR; others in CDNUR, or in B2C others, which is shown net of them. The HSN summary is net of every note."
          count={creditNotes.length}
        >
          <DataTable<NoteRow>
            bare
            label="Credit notes"
            rows={noteRows}
            rowKey={(r) => r.key}
            columns={[
              {
                header: 'Note',
                cell: (r) => (
                  <div className="leading-5">
                    <span className="font-medium text-slate-900 tabular-nums">{r.noteNo}</span>
                    <p className="text-label text-slate-500">{formatDate(r.date)}</p>
                  </div>
                ),
              },
              {
                header: 'Against invoice',
                cell: (r) => (
                  <Link to="/invoices/$id" params={{ id: r.invoiceId }} className="tabular-nums hover:text-blue-700 hover:underline">
                    {r.invoiceNo}
                  </Link>
                ),
              },
              {
                header: 'Recipient',
                cell: (r) => (
                  <div className="min-w-[8rem] leading-5">
                    <p className="truncate font-medium text-slate-900">{r.recipientName ?? 'Unregistered buyer'}</p>
                    {r.gstin && <p className="text-label text-slate-500 tabular-nums">{r.gstin}</p>}
                  </div>
                ),
              },
              { header: 'Table', cell: (r) => <span className="whitespace-nowrap">{NOTE_TABLE[r.table]}</span> },
              { header: 'Rate', numeric: true, cell: (r) => rate(r.gstBps) },
              ...taxCols<NoteRow>(),
            ]}
            foot={<TaxFoot rows={noteRows} lead={5} />}
          />
        </Section>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Section title="B2C others (table 7)" description="Unregistered clients, by place of supply and rate." count={g.b2cs.length}>
          <DataTable
            bare
            label="B2C others"
            rows={g.b2cs}
            rowKey={(r) => `${r.placeOfSupply}:${r.gstBps}`}
            empty="No supplies to unregistered clients."
            columns={[
              { header: 'Place of supply', cell: (r) => <span className="whitespace-nowrap">{stateName(r.placeOfSupply)}</span> },
              { header: 'Rate', numeric: true, cell: (r) => rate(r.gstBps) },
              { header: 'Taxable', numeric: true, cell: (r) => <Money paise={r.taxablePaise} /> },
              { header: 'Tax', numeric: true, cell: (r) => <Money paise={taxOf(r)} /> },
            ]}
          />
        </Section>
        {(
          [
            ['registered buyers', 'B2B', 'Invoices to buyers with a GSTIN, by service code and rate.', hsnB2b],
            ['other buyers', 'B2C', 'Invoices to all other buyers, by service code and rate.', hsnB2c],
          ] as const
        ).map(([who, part, description, rows]) => (
          <Section key={part} title={`HSN / SAC summary, ${part} (table 12)`} description={description} count={rows.length}>
            <DataTable
              bare
              label={`HSN summary, ${who}`}
              rows={[...rows]}
              rowKey={(r) => `${r.sac}:${r.gstBps}`}
              empty="No lines."
              columns={[
                { header: 'SAC', cell: (r) => <span className="font-medium tabular-nums">{r.sac}</span> },
                { header: 'Rate', numeric: true, cell: (r) => rate(r.gstBps) },
                { header: 'Invoices', numeric: true, cell: (r) => r.count },
                { header: 'Taxable', numeric: true, cell: (r) => <Money paise={r.taxablePaise} /> },
                { header: 'Tax', numeric: true, cell: (r) => <Money paise={taxOf(r)} /> },
              ]}
            />
          </Section>
        ))}
        <Section title="Advances (table 11)" description="Tax on client advances received (11A) and set off against invoices (11B)." count={g.advancesReceived.length + g.advancesAdjusted.length}>
          <DataTable
            bare
            label="Advances"
            rows={[...g.advancesReceived.map((r) => ({ ...r, part: '11A received' })), ...g.advancesAdjusted.map((r) => ({ ...r, part: '11B adjusted' }))]}
            rowKey={(r) => `${r.part}:${r.placeOfSupply}:${r.gstBps}`}
            empty="No advances this month."
            columns={[
              { header: 'Table', cell: (r) => <span className="font-medium whitespace-nowrap">{r.part}</span> },
              { header: 'Place of supply', hideOnSmall: true, cell: (r) => stateName(r.placeOfSupply) },
              { header: 'Rate', numeric: true, cell: (r) => rate(r.gstBps) },
              { header: 'Taxable', numeric: true, cell: (r) => <Money paise={r.taxablePaise} /> },
              { header: 'Tax', numeric: true, cell: (r) => <Money paise={taxOf(r)} /> },
            ]}
          />
        </Section>
        {exempt.length > 0 && (
          <Section title="Nil rated, exempted and non-GST (table 8)" description="Bills of supply for the sale of land, outside GST. CA to confirm." count={exempt.length}>
            <DataTable
              bare
              label="Nil rated, exempted and non-GST"
              rows={exempt}
              rowKey={(r) => r.supply}
              columns={[
                { header: 'Supply', cell: (r) => <span className="whitespace-nowrap">{SUPPLY_LABEL[r.supply]}</span> },
                { header: 'Nil rated', numeric: true, hideOnSmall: true, cell: (r) => <Money paise={r.nilPaise} /> },
                { header: 'Exempted', numeric: true, hideOnSmall: true, cell: (r) => <Money paise={r.exemptPaise} /> },
                { header: 'Non-GST', numeric: true, cell: (r) => <Money paise={r.nonGstPaise} /> },
              ]}
            />
          </Section>
        )}
        <Section title="Documents issued (table 13)" description="Invoice and receipt voucher number series used this month." count={g.documents.length}>
          <p className="px-4 pt-3 text-xs text-amber-800 md:px-5">CA to confirm which series belong in table 13.</p>
          <DataTable
            bare
            label="Documents issued"
            rows={g.documents}
            rowKey={(r) => `${r.nature}:${r.from}`}
            empty="No documents."
            columns={[
              { header: 'Nature', cell: (r) => r.nature },
              { header: 'From', cell: (r) => <span className="tabular-nums">{r.from}</span> },
              { header: 'To', cell: (r) => <span className="tabular-nums">{r.to}</span> },
              { header: 'Total', numeric: true, cell: (r) => r.total },
              { header: 'Cancelled', numeric: true, cell: (r) => r.cancelled },
            ]}
          />
        </Section>
      </div>
    </div>
  );
}
