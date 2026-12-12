import type { DocSettings } from '../../masterData';
import type { QuoteDetail } from './types';

/** Document contacts stay with their approved version. Operational lead fields remain current. */
export function quotationDocumentContacts(quote: QuoteDetail, settings: DocSettings) {
  return {
    client: quote.documentContacts?.client ?? quote.lead,
    company: { ...settings, ...quote.documentContacts?.company },
  };
}
