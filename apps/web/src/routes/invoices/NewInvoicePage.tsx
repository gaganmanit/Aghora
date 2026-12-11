import { Link, useNavigate } from '@tanstack/react-router';
import { InvoiceForm } from './InvoiceForm';

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const INVOICES_PATH: string = '/invoices';

/** /invoices/new: enter a sales invoice; after saving, its page. */
export function NewInvoicePage() {
  const navigate = useNavigate();
  return (
    <div className="space-y-4">
      <Link to={INVOICES_PATH} className="text-sm underline">
        ← All invoices
      </Link>
      <h1 className="text-2xl font-bold">New sales invoice</h1>
      <InvoiceForm onSaved={(i) => void navigate({ to: '/invoices/$id', params: { id: i.id } })} />
    </div>
  );
}
