import { PARTY_IMPORT_HEADER, type PartyType } from '@aghora/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ListPlus } from 'lucide-react';
import { useState } from 'react';
import { useMe } from '../../auth';
import { CsvImportDialog } from '../../components/CsvImport';
import { Button, Callout, toast } from '../../components/ui';
import { CsvButton } from '../reports/controls';

/**
 * Pass 11, 1.7: vendors, contractors and clients from a list (checked first, then added under
 * one request id), and the list out as a CSV for the owner and the accountant. Bank details go
 * out in the download only, and never come in from a list: they are typed on the party.
 */
export function PartyImportButton() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={ListPlus} onClick={() => setOpen(true)}>
        Add from a list
      </Button>
      {open && (
        <CsvImportDialog
          title="Add parties from a list"
          description={`One party a line, with the first line ${PARTY_IMPORT_HEADER.join(',')}. Type is vendor, contractor or client. Up to 500 at a time.`}
          header={PARTY_IMPORT_HEADER}
          example="vendor,Shree Sand Suppliers,,,9800000000,23,Bhopal,30,"
          previewPath="/api/parties/import/preview"
          importPath="/api/parties/import"
          noun={['party', 'parties']}
          onClose={() => setOpen(false)}
          onImported={async (r) => {
            await qc.invalidateQueries({ queryKey: ['parties'] });
            await qc.invalidateQueries({ queryKey: ['vendors'] });
            toast.success(r.added === 1 ? '1 party added' : `${r.added} parties added`);
            setOpen(false);
          }}
        >
          <Callout tone="info">Bank details are not taken from a list. Type them on each party, where the account number is checked.</Callout>
        </CsvImportDialog>
      )}
    </>
  );
}

/** The parties of a type as a CSV, bank details included (owner and accountant). */
export function PartyExportButton({ type }: { type: PartyType }) {
  const me = useMe().data;
  if (!me || (me.role !== 'owner' && me.role !== 'accountant')) return null;
  return <CsvButton path={`/api/parties/export?type=${type}`} />;
}
