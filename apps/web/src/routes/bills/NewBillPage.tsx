import { useNavigate } from '@tanstack/react-router';
import { BackLink, PageHeader } from '../../components/ui';
import { BillForm } from './BillForm';

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const BILLS_PATH: string = '/bills';

/** /bills/new: enter a purchase bill; after saving, its page (to attach the photo and submit). ?poId= starts it against that order. */
export function NewBillPage({ poId }: { poId?: string } = {}) {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={BILLS_PATH}>All bills</BackLink>}
        title="New purchase bill"
        description="Enter the supplier's bill line by line. GST and TDS are worked out as you type."
      />
      <BillForm poId={poId} onSaved={(b) => void navigate({ to: '/bills/$id', params: { id: b.id } })} onCancel={() => void navigate({ to: BILLS_PATH })} />
    </div>
  );
}
