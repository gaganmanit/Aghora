import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { auditLog } from '../db/schema/documents.js';
import { attachments } from '../db/schema/files.js';
import { attachReceipt, call, SAMPLE, upload, voucherWorld, type VoucherWorld } from '../test/fixtures.js';
import { detectFileType } from './storage.js';

let w: VoucherWorld;
let voucherId: string;

beforeAll(async () => {
  w = await voucherWorld();
  const res = await call(w.app, w.accountant, 'POST', '/api/vouchers', {
    type: 'payment',
    date: '2026-12-11',
    narration: 'Sand',
    lines: [
      { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 1_000 },
      { accountId: w.A['1110'], creditPaise: 1_000 },
    ],
  });
  expect(res.statusCode, res.body).toBe(201);
  voucherId = res.json().id;
});

afterAll(async () => {
  await w.ctx.close();
});

const doc = () => ({ docType: 'voucher', docId: voucherId });
const attachmentCount = async () =>
  (await w.db.select({ n: sql<number>`count(*)::int` }).from(attachments))[0]!.n;

describe('detectFileType', () => {
  it('recognises jpeg, png, webp and pdf by their magic bytes only', () => {
    expect(detectFileType(SAMPLE.jpeg)).toBe('image/jpeg');
    expect(detectFileType(SAMPLE.png)).toBe('image/png');
    expect(detectFileType(SAMPLE.webp)).toBe('image/webp');
    expect(detectFileType(SAMPLE.pdf)).toBe('application/pdf');
    expect(detectFileType(SAMPLE.exe)).toBeNull();
    expect(detectFileType(Buffer.alloc(0))).toBeNull();
    expect(detectFileType(Buffer.from('RIFF\0\0\0\0WAVE'))).toBeNull();
  });
});

describe('POST /api/files', () => {
  it('stores a jpeg under FILES_DIR/<yyyy>/<mm>/<uuid> with an attachments row and an audit row', async () => {
    const res = await upload(w.app, w.accountant, doc(), { filename: 'receipt.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
    expect(res.statusCode, res.body).toBe(201);
    const body = res.json();
    expect(body).toMatchObject({ docType: 'voucher', docId: voucherId, filename: 'receipt.jpg', mime: 'image/jpeg', size: SAMPLE.jpeg.length });

    const [row] = await w.db.select().from(attachments).where(eq(attachments.id, body.id));
    expect(row!.storageKey).toMatch(/^\d{4}\/\d{2}\/[0-9a-f-]{36}$/);
    const onDisk = join(w.app.config.FILES_DIR, row!.storageKey);
    expect(existsSync(onDisk)).toBe(true);
    expect(readFileSync(onDisk).equals(SAMPLE.jpeg)).toBe(true);

    const [audit] = await w.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.entity, 'attachments'), eq(auditLog.entityId, body.id)));
    expect(audit).toMatchObject({ action: 'upload', actorId: w.accountant.id });
  });

  it('judges the type by content, not the name or the declared mime', async () => {
    const pdf = await upload(w.app, w.accountant, doc(), { filename: 'scan.bin', content: SAMPLE.pdf });
    expect(pdf.statusCode, pdf.body).toBe(201);
    expect(pdf.json().mime).toBe('application/pdf');

    const before = await attachmentCount();
    const disguised = await upload(w.app, w.accountant, doc(), { filename: 'photo.jpg', content: SAMPLE.exe, contentType: 'image/jpeg' });
    expect(disguised.statusCode).toBe(415);
    expect(disguised.json().code).toBe('UNSUPPORTED_FILE');
    expect(await attachmentCount()).toBe(before);
  });

  it('rejects an .exe with 415 UNSUPPORTED_FILE', async () => {
    const res = await upload(w.app, w.accountant, doc(), { filename: 'setup.exe', content: SAMPLE.exe, contentType: 'application/x-msdownload' });
    expect(res.statusCode).toBe(415);
    expect(res.json().code).toBe('UNSUPPORTED_FILE');
  });

  it('rejects a file over 15 MB with 413 FILE_TOO_LARGE', async () => {
    const before = await attachmentCount();
    const big = Buffer.concat([SAMPLE.jpeg, Buffer.alloc(15 * 1024 * 1024 + 1 - SAMPLE.jpeg.length)]);
    const res = await upload(w.app, w.accountant, doc(), { filename: 'huge.jpg', content: big, contentType: 'image/jpeg' });
    expect(res.statusCode).toBe(413);
    expect(res.json().code).toBe('FILE_TOO_LARGE');
    expect(await attachmentCount()).toBe(before);

    // Exactly 15 MB is allowed.
    const max = Buffer.concat([SAMPLE.jpeg, Buffer.alloc(15 * 1024 * 1024 - SAMPLE.jpeg.length)]);
    const ok = await upload(w.app, w.accountant, doc(), { filename: 'max.jpg', content: max, contentType: 'image/jpeg' });
    expect(ok.statusCode, ok.body).toBe(201);
  });

  it('needs a file, a known doc type and an existing document', async () => {
    expect((await upload(w.app, w.accountant, doc())).statusCode).toBe(400);
    const badType = await upload(w.app, w.accountant, { docType: 'nope', docId: voucherId }, { filename: 'a.jpg', content: SAMPLE.jpeg });
    expect(badType.statusCode).toBe(400);
    const missing = await upload(
      w.app,
      w.accountant,
      { docType: 'voucher', docId: '00000000-0000-4000-8000-000000000000' },
      { filename: 'a.jpg', content: SAMPLE.jpeg },
    );
    expect(missing.statusCode).toBe(404);
  });

  it('supervisors cannot attach to vouchers', async () => {
    const res = await upload(w.app, w.supervisor, doc(), { filename: 'a.jpg', content: SAMPLE.jpeg });
    expect(res.statusCode).toBe(403);
  });

  it('only drafts take attachments (409 NOT_EDITABLE once submitted)', async () => {
    const other = await call(w.app, w.accountant, 'POST', '/api/vouchers', {
      type: 'payment',
      date: '2026-12-11',
      narration: 'Bricks',
      lines: [
        { accountId: w.A['2110'], partyId: w.vendorId, debitPaise: 2_000 },
        { accountId: w.A['1110'], creditPaise: 2_000 },
      ],
    });
    const id = other.json().id;
    await attachReceipt(w, id);
    expect((await call(w.app, w.accountant, 'POST', `/api/vouchers/${id}/submit`, {})).statusCode).toBe(200);
    const res = await upload(w.app, w.accountant, { docType: 'voucher', docId: id }, { filename: 'late.jpg', content: SAMPLE.jpeg });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('NOT_EDITABLE');
  });
});

describe('who may attach', () => {
  const big = () => Buffer.concat([SAMPLE.jpeg, Buffer.alloc(15 * 1024 * 1024 + 1 - SAMPLE.jpeg.length)]);

  it('checks the document and the caller before reading the file', async () => {
    const before = await attachmentCount();
    const missing = await upload(
      w.app,
      w.accountant,
      { docType: 'voucher', docId: '00000000-0000-4000-8000-000000000000' },
      { filename: 'huge.jpg', content: big() },
    );
    expect(missing.statusCode).toBe(404);
    expect(missing.json().code).toBe('DOC_NOT_FOUND');
    const outsider = await upload(w.app, w.supervisor, doc(), { filename: 'huge.jpg', content: big() });
    expect(outsider.statusCode).toBe(403);
    const reader = await upload(w.app, w.manager, doc(), { filename: 'huge.jpg', content: big() });
    expect(reader.statusCode).toBe(403);
    expect(await attachmentCount()).toBe(before);
  });

  it("a reader who neither created the document nor may create its type cannot attach; the owner can", async () => {
    // The manager can read vouchers but lacks vouchers.create.
    const res = await upload(w.app, w.manager, doc(), { filename: 'a.jpg', content: SAMPLE.jpeg });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('FORBIDDEN');
    const owner = await upload(w.app, w.owner, doc(), { filename: 'a.jpg', content: SAMPLE.jpeg });
    expect(owner.statusCode, owner.body).toBe(201);
  });
});

describe('GET /api/files/:id', () => {
  it('returns the bytes with the detected content type to readers of the document', async () => {
    const id = await attachReceipt(w, voucherId);
    const res = await call(w.app, w.manager, 'GET', `/api/files/${id}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-disposition']).toContain('bill.jpg');
    expect(res.rawPayload.equals(SAMPLE.jpeg)).toBe(true);
  });

  it('is 403 for supervisors on vouchers, 404 for unknown files, 401 unauthenticated', async () => {
    const id = await attachReceipt(w, voucherId);
    expect((await call(w.app, w.supervisor, 'GET', `/api/files/${id}`)).statusCode).toBe(403);
    expect((await call(w.app, w.owner, 'GET', '/api/files/00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await w.app.inject({ method: 'GET', url: `/api/files/${id}` })).statusCode).toBe(401);
  });

  it('voucher detail lists its attachments', async () => {
    const res = await call(w.app, w.accountant, 'GET', `/api/vouchers/${voucherId}`);
    expect(res.json().attachments.length).toBeGreaterThan(0);
    expect(res.json().attachments[0]).toMatchObject({ filename: expect.any(String), mime: expect.any(String) });
    expect(res.json().attachments[0].storageKey).toBeUndefined();
  });
});
