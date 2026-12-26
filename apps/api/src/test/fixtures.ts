import { randomBytes } from 'node:crypto';
import { expect } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Role } from '@aghora/shared';
import { testApp } from './helpers.js';
import { seed } from '../db/seed.js';
import type { Db } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { parties, projects } from '../db/schema/masters.js';
import { systemAccount } from '../accounting/accounts.js';
import { accounts, journalLines } from '../db/schema/accounting.js';
import { setSetting } from '../masters/settings.js';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT';

export interface Signed {
  id: string;
  role: Role;
  token: string;
}

/**
 * A migrated, seeded app with one signed-in user per role, a vendor, a client, a
 * project (assigned to the supervisor) and account ids by chart code.
 */
export async function voucherWorld() {
  const ctx = await testApp();
  const { app, db } = ctx;
  await seed(db, { ownerPhone: '9800000001', ownerPassword: 'owner-pass-1' });
  // Pass 11, 2.1: a quotation goes out only with the firm's address in Settings.
  await setSetting(db, 'company.address', '1 Fictional Office Road, Bhopal');
  const [ownerRow] = await db.select().from(users);
  const owner: Signed = { id: ownerRow!.id, role: 'owner', token: await login(app, '9800000001', 'owner-pass-1') };

  const [project] = await db
    .insert(projects)
    .values({ code: 'P-1', name: 'Verma House', type: 'turnkey', siteAddress: 'Bhopal', stateCode: '23' })
    .returning({ id: projects.id });
  const [vendor] = await db.insert(parties).values({ type: 'vendor', name: 'Shree Cement' }).returning({ id: parties.id });
  const [client] = await db.insert(parties).values({ type: 'client', name: 'Mr Verma' }).returning({ id: parties.id });

  const newUser = async (phone: string, role: Role, projectIds: string[] = []): Promise<Signed> => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { authorization: `Bearer ${owner.token}` },
      payload: { name: role, phone, password: 'user-pass-123', role },
    });
    expect(res.statusCode, res.body).toBe(201);
    const id: string = res.json().id;
    if (projectIds.length > 0) {
      const put = await app.inject({
        method: 'PUT',
        url: `/api/users/${id}/projects`,
        headers: { authorization: `Bearer ${owner.token}` },
        payload: { projectIds },
      });
      expect(put.statusCode, put.body).toBe(200);
    }
    return { id, role, token: await login(app, phone, 'user-pass-123') };
  };

  const A: Record<string, string> = {};
  for (const code of ['1110', '1130', '1160', '2110', '4100', '4200', '5100', '5800', '5850']) {
    A[code] = (await systemAccount(db, code)).id;
  }

  return {
    ctx,
    app,
    db,
    A,
    projectId: project!.id,
    vendorId: vendor!.id,
    clientId: client!.id,
    owner,
    accountant: await newUser('9800000021', 'accountant'),
    manager: await newUser('9800000022', 'manager'),
    manager2: await newUser('9800000024', 'manager'),
    supervisor: await newUser('9800000023', 'supervisor', [project!.id]),
    newUser,
  };
}

export type VoucherWorld = Awaited<ReturnType<typeof voucherWorld>>;

async function login(app: FastifyInstance, phone: string, password: string): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, password, device: 'vitest' } });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().accessToken;
}

/** An authenticated JSON request. */
export function call(app: FastifyInstance, user: Signed, method: Method, url: string, payload?: unknown) {
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${user.token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
}

/** A multipart/form-data body: text fields first, then an optional file part named "file". */
export function multipart(
  fields: Record<string, string>,
  file?: { filename: string; content: Buffer; contentType?: string },
): { payload: Buffer; headers: Record<string, string> } {
  const boundary = `----aghora${randomBytes(8).toString('hex')}`;
  const chunks: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  if (file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\n` +
          `Content-Type: ${file.contentType ?? 'application/octet-stream'}\r\n\r\n`,
      ),
      file.content,
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

/** Uploads a file to a document as `user`. */
export function upload(
  app: FastifyInstance,
  user: Signed,
  fields: Record<string, string>,
  file?: { filename: string; content: Buffer; contentType?: string },
) {
  const body = multipart(fields, file);
  return app.inject({
    method: 'POST',
    url: '/api/files',
    headers: { authorization: `Bearer ${user.token}`, ...body.headers },
    payload: body.payload,
  });
}

/** Smallest byte strings that pass magic-byte detection. */
export const SAMPLE = {
  jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
  webp: Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]),
  pdf: Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n', 'latin1'),
  exe: Buffer.concat([Buffer.from('MZ'), Buffer.alloc(62)]),
};

/** Attaches a receipt photo to a voucher (as its creator by default) and returns the attachment id. */
export async function attachReceipt(w: VoucherWorld, voucherId: string, user: Signed = w.accountant): Promise<string> {
  const res = await upload(w.app, user, { docType: 'voucher', docId: voucherId }, { filename: 'bill.jpg', content: SAMPLE.jpeg, contentType: 'image/jpeg' });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id;
}

export type { Db };

/**
 * The voucher world plus what bills need: the company's GSTIN (MP, state 23; a sales
 * invoice charging GST cannot be posted without it), GST-registered parties (a contractor
 * and a client in MP; a vendor in Maharashtra, 27), a second project the supervisor is
 * not on, and the GST/TDS account ids.
 */
export async function billWorld() {
  const w = await voucherWorld();
  await setSetting(w.db, 'company.gstin', COMPANY_GSTIN);
  const party = async (type: 'vendor' | 'contractor' | 'client', name: string, gstin: string | null) => {
    const [row] = await w.db
      .insert(parties)
      .values({ type, name, gstin, stateCode: gstin ? gstin.slice(0, 2) : null })
      .returning({ id: parties.id });
    return row!.id;
  };
  const [otherProject] = await w.db
    .insert(projects)
    .values({ code: 'P-2', name: 'Sharma Villa', type: 'turnkey', siteAddress: 'Indore', stateCode: '23' })
    .returning({ id: projects.id });
  for (const code of ['1000', '1170', '1171', '1172', '1200', '1210', '2130', '2131', '2132', '2140', '5000', '5900']) {
    w.A[code] = (await systemAccount(w.db, code)).id;
  }
  return {
    ...w,
    otherProjectId: otherProject!.id,
    contractorId: await party('contractor', 'Ram Civil Works', '23ABCDE1234F1Z5'),
    mhVendorId: await party('vendor', 'Pune Steel', '27ABCDE1234F1Z5'),
    gstClientId: await party('client', 'Verma Developers', '23AAACV1234K1Z2'),
  };
}

export type BillWorld = Awaited<ReturnType<typeof billWorld>>;

/** The company GSTIN billWorld sets. */
export const COMPANY_GSTIN = '23AAAFA1234B1Z9';

/** The lines of a journal entry as `{code, debit, credit, partyId, projectId}`, ordered by account code then side. */
export async function entryLines(db: Db, entryId: string) {
  const rows = await db
    .select({
      code: accounts.code,
      debit: journalLines.debitPaise,
      credit: journalLines.creditPaise,
      partyId: journalLines.partyId,
      projectId: journalLines.projectId,
    })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(eq(journalLines.entryId, entryId));
  return rows.sort((a, b) => a.code.localeCompare(b.code) || b.debit - a.debit);
}
