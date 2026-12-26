import { ITEM_IMPORT_HEADER } from '@aghora/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ListPlus } from 'lucide-react';
import { useState } from 'react';
import { CsvImportDialog } from '../../components/CsvImport';
import { Button, toast } from '../../components/ui';
import { ITEMS_KEY } from './types';

/**
 * Pass 9, 1.10 (on the shared list import since Pass 11, 1.6): add items from a list (paste or a
 * CSV file). The list is checked first: each row is new, already there (the same code, name and
 * unit), has a name like an existing item (added only when ticked), or has a mistake (nothing is
 * added until it is corrected). Then one press adds them all.
 */
export function ItemImportButton() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" icon={ListPlus} onClick={() => setOpen(true)}>
        Add from a list
      </Button>
      {open && (
        <CsvImportDialog
          title="Add items from a list"
          description={`One item a line, with the first line ${ITEM_IMPORT_HEADER.join(',')}. GST is a percentage, like 18. Up to 500 items.`}
          header={ITEM_IMPORT_HEADER}
          example="CEM-OPC53,Cement OPC 53 grade (50 kg bag),material,bag,2523,18"
          previewPath="/api/items/import/preview"
          importPath="/api/items/import"
          noun={['item', 'items']}
          onClose={() => setOpen(false)}
          onImported={async (r) => {
            await qc.invalidateQueries({ queryKey: ITEMS_KEY });
            toast.success(r.added === 1 ? '1 item added' : `${r.added} items added`);
            setOpen(false);
          }}
        />
      )}
    </>
  );
}
