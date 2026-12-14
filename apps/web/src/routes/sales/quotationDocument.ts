import { RECOVERY } from '@aghora/shared';
import { ApiError } from '../../api';
import type { DocSettings } from '../../masterData';
import type { QuoteDetail } from './types';

/** Document contacts stay with their approved version. Operational lead fields remain current. */
export function quotationDocumentContacts(quote: QuoteDetail, settings: DocSettings) {
  return {
    client: quote.documentContacts?.client ?? quote.lead,
    company: { ...settings, ...quote.documentContacts?.company },
  };
}

/** A successful response must describe the exact document that was opened. */
export function checkQuotationId(id: string, quote: QuoteDetail | undefined) {
  if (!quote || quote.id !== id) {
    throw new ApiError(409, 'QUOTATION_MISMATCH', RECOVERY.unexpectedReply('quotation'));
  }
  return quote;
}

export function quotationDocumentStatus(quote: QuoteDetail, today: string) {
  return quote.status === 'cancelled' ? 'WITHDRAWN'
    : quote.superseded || quote.outcome === 'superseded' ? 'SUPERSEDED'
      : quote.status !== 'posted' ? 'DRAFT - NOT APPROVED'
        : quote.outcome === 'declined' ? 'DECLINED'
          : !quote.outcome && quote.validUntil < today ? 'EXPIRED' : null;
}
