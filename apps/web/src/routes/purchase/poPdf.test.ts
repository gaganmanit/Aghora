import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildPoPdf } from './poPdf';
import { sampleSettings } from '../sales/pdf/quotationPdf.fixture';
import type { PoDetail } from './types';

const T0 = '2026-12-13T00:00:00.000Z';
const po: PoDetail = {
  id: '00000000-0000-4000-8000-000000000052', docNo: 'PO/26-27/00052', vendorId: 'v', vendorName: 'Fictional brick kiln', projectId: 'p', projectCode: 'P001', projectName: 'Fictional tower',
  poDate: '2026-12-13', expectedDate: '2026-12-18', placeOfSupply: '23', interState: false, terms: 'Delivery at site, unloaded.', notes: null, status: 'posted', receiptStatus: 'open', shortCloseReason: null,
  issuedAt: T0, createdAt: T0, updatedAt: T0, createdBy: 'u', taxablePaise: 100_000, cgstPaise: 6_000, sgstPaise: 6_000, igstPaise: 0, roundOffPaise: 0, totalPaise: 112_000,
  vendor: { name: 'Fictional brick kiln', tradeName: null, phone: '9826011122' }, site: { code: 'P001', name: 'Fictional tower', siteAddress: 'Fictional road', stateCode: '23' },
  lines: [{ id: 'l', lineNo: 1, itemId: 'i', itemCode: 'FIC-BRK', description: 'Fictional bricks', hsnSac: '6901', unit: 'nos', qty: '1000.000', ratePaise: 100, gstBps: 1200, taxablePaise: 100_000, cgstPaise: 6_000, sgstPaise: 6_000, igstPaise: 0, receivedQty: '0.000', rejectedQty: '0.000', indentLineId: null, indentId: null, indentNo: null }],
  receipts: [], history: [],
};

describe('order PDF', () => {
  it('carries the order number, lines and total', async () => {
    const bytes = new Uint8Array(buildPoPdf(po, sampleSettings).output('arraybuffer'));
    const task = getDocument({ data: bytes, useSystemFonts: false });
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const text = (await page.getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ');
    await task.destroy();
    expect(text).toContain('PO/26-27/00052');
    expect(text).toContain('Fictional bricks');
    expect(text).toContain('1,120.00');
  });
});
