import type { FastifyInstance } from 'fastify';
import { multipart, type Signed } from '../test/fixtures.js';

/** A valid, synthetic PDF. Staff verification remains a separate action in each test. */
export function agreementPdfFixture(note = 'Fictional agreement evidence'): Buffer {
  const escaped = note.replace(/[\\()]/g, '\\$&');
  const stream = `BT /F1 12 Tf 50 750 Td (${escaped}) Tj 0 -30 Td (Client signature - test fixture) Tj 0 -30 Td (Aghora signature - test fixture) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.7\n';
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  out += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  out += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}

export function uploadSignedAgreement(
  app: FastifyInstance,
  user: Signed,
  bookingId: string,
  fields: Record<string, string>,
  content = agreementPdfFixture(`Agreement evidence for booking ${bookingId}`),
  filename = 'signed-construction-agreement.pdf',
) {
  const body = multipart(fields, { filename, content, contentType: 'application/pdf' });
  return app.inject({
    method: 'POST',
    url: `/api/bookings/${bookingId}/signed-agreement`,
    headers: { authorization: `Bearer ${user.token}`, ...body.headers },
    payload: body.payload,
  });
}
