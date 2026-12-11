import { Link, useNavigate } from '@tanstack/react-router';
import { BillForm } from './BillForm';

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const BILLS_PATH: string = '/bills';

/** /bills/new: enter a purchase bill; after saving, its page (to attach the photo and submit). */
export function NewBillPage() {
  const navigate = useNavigate();
  return (
    <div className="space-y-4">
      <Link to={BILLS_PATH} className="text-sm underline">
        ← All bills
      </Link>
      <h1 className="text-2xl font-bold">New purchase bill</h1>
      <BillForm onSaved={(b) => void navigate({ to: '/bills/$id', params: { id: b.id } })} />
    </div>
  );
}
