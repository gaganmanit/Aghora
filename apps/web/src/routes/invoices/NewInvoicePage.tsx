import { useNavigate } from '@tanstack/react-router';
import { BackLink, PageHeader } from '../../components/ui';
import { InvoiceForm } from './InvoiceForm';

// The section routes are built from NAV_ITEMS, so their paths are plain strings to the router's types.
const INVOICES_PATH: string = '/invoices';

/** /invoices/new: enter a sales invoice; after saving, its page. */
export function NewInvoicePage() {
  const navigate = useNavigate();
  return (
    <div>
      <PageHeader
        eyebrow={<BackLink to={INVOICES_PATH}>All invoices</BackLink>}
        title="New sales invoice"
        description="A running or final bill to a client. The place of supply follows the project's site."
      />
      <InvoiceForm onSaved={(i) => void navigate({ to: '/invoices/$id', params: { id: i.id } })} onCancel={() => void navigate({ to: INVOICES_PATH })} />
    </div>
  );
}
