import { newId, PROJECT } from '../../test-fixtures';
import type { BookingDetail } from './types';

/** Pass 9, Group 2 tests: a fictional turnkey booking with two stages, nothing demanded. */
export function turnkeyBooking(patch: Partial<BookingDetail> = {}): BookingDetail {
  return {
    id: newId(), bookingNo: 'BK/26-27/0004', kind: 'turnkey', projectId: PROJECT.id,
    unitId: null, clientPartyId: newId(), leadId: newId(), quotationId: newId(), tier: 'smart',
    channelPartnerId: null, stage: 'booked', bookingDate: '2026-12-20', holdUntil: null,
    agreementDate: '2026-12-20', agreementValuePaise: 270_000_000, gstBps: 1800,
    tokenAmountPaise: null, registeredOn: null, notes: null, cancelledAt: null,
    cancelReason: null, createdAt: '2026-12-20T05:00:00.000Z',
    client: { id: newId(), name: 'Mrs A. Sharma', phone: '9826012345', address: null, gstin: null, pan: null, stateCode: '23' },
    project: { ...PROJECT, siteAddress: 'Kolar Road, Bhopal', stateCode: '23' },
    unit: null, lead: { id: newId(), leadNo: 'LD/26-27/0009', name: 'Mrs A. Sharma' },
    quotation: { id: newId(), docNo: 'QT/26-27/0003', version: 2, builtUpSqft: '1800' },
    channelPartner: null, receipts: [], commission: null, leadAttachments: [],
    stages: [
      { id: newId(), lineNo: 1, name: 'Plinth', bps: 2000, amountPaise: 54_000_000, gstPaise: 9_720_000, dueDate: null, demandedAt: null,
        invoiceId: null, invoiceNo: null, invoiceStatus: null, invoiceDate: null, invoiceTotalPaise: null, state: 'pending', siteDone: null },
      { id: newId(), lineNo: 2, name: 'Slab 1', bps: 8000, amountPaise: 216_000_000, gstPaise: 38_880_000, dueDate: null, demandedAt: null,
        invoiceId: null, invoiceNo: null, invoiceStatus: null, invoiceDate: null, invoiceTotalPaise: null, state: 'pending', siteDone: null },
    ],
    money: { agreementValuePaise: 270_000_000, gstPaise: 48_600_000, contractTotalPaise: 318_600_000,
      demandedPaise: 0, receivedPaise: 0, advanceHeldPaise: 0, adjustedPaise: 0, outstandingPaise: 0, collectedPaise: 0 },
    ...patch,
  } as BookingDetail;
}
