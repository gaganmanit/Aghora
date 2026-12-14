import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { todayIst } from '../approvals/workflow.js';
import { DiskStorage, newStorageKey } from '../files/storage.js';
import { call, multipart, SAMPLE, voucherWorld, type VoucherWorld } from '../test/fixtures.js';

type Scenario = 'initial document' | 'document version' | 'ordinary attachment';
const scenarios: Scenario[] = ['initial document', 'document version', 'ordinary attachment'];
const ok = (r: { statusCode: number; body: string; json(): any }, status = 200) => { expect(r.statusCode, r.body).toBe(status); return r.json(); };
afterEach(() => vi.restoreAllMocks());

/** Enumerate only this test's freshly allocated directory, never a configured application root. */
function storedFiles(root: string): string[] {
  if (!existsSync(root)) return [];
  const walk = (folder: string, prefix = ''): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry => {
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    return entry.isDirectory() ? walk(join(folder, entry.name), relative) : [relative];
  });
  return walk(root).sort();
}
const diskSnapshot = (root: string) => storedFiles(root).map(key => ({ key, bytes: readFileSync(join(root, key)).toString('hex') }));

async function withFixture(run: (w: VoucherWorld) => Promise<void>) {
  const w = await voucherWorld();
  try {
    const url = new URL(w.app.config.DATABASE_URL);
    if (!/^\/aghora_test_[a-f0-9]+$/.test(url.pathname)) throw Error('Expected a random disposable fixture database.');
    await run(w);
  } finally { await w.ctx.close(); }
}

async function metadata(w: VoucherWorld) {
  const rows = async (table: 'dms_documents' | 'dms_versions' | 'attachments' | 'audit_log') => {
    const query = sql`select to_jsonb(t) as row from ${sql.identifier(table)} t order by id`;
    return (await w.db.execute(query)).rows;
  };
  return { documents: await rows('dms_documents'), versions: await rows('dms_versions'), attachments: await rows('attachments'), audit: await rows('audit_log') };
}

async function prepare(w: VoucherWorld, scenario: Scenario) {
  const key = randomUUID();
  const file = { filename: 'fictional-new-evidence.pdf', content: Buffer.concat([SAMPLE.pdf, Buffer.from('\n% Fictional storage rollback evidence\n')]) };
  const send = (path: string, fields: Record<string, string>, revision?: string, selected = file) => {
    const body = multipart(fields, selected);
    return w.app.inject({ method: 'POST', url: path, headers: { authorization: 'Bearer ' + w.accountant.token, ...body.headers, ...(revision ? { 'if-match': JSON.stringify(revision) } : {}) }, payload: body.payload });
  };
  const meta = { title: 'Fictional storage rollback document', category: 'company', expiryDate: '2027-03-31' };
  if (scenario === 'initial document') {
    return {
      upload: () => send('/api/dms/documents', { meta: JSON.stringify(meta), requestId: key, expectedOperatorId: w.accountant.id }),
      async committed() {
        const found = ok(await call(w.app, w.accountant, 'GET', `/api/dms/documents/requests/${key}?expectedOperatorId=${w.accountant.id}`));
        const detail = ok(await call(w.app, w.accountant, 'GET', '/api/dms/documents/' + found.id));
        expect(detail).toMatchObject({ currentVersion: 1, filename: file.filename });
        return { id: detail.id as string, download: '/api/dms/versions/' + detail.fileId + '/file' };
      },
      retryStatus: 201,
      expectedRetryCode: undefined,
      file,
    };
  }
  if (scenario === 'document version') {
    const first = ok(await send('/api/dms/documents', { meta: JSON.stringify(meta) }, undefined, { filename: 'fictional-original.pdf', content: SAMPLE.pdf }), 201);
    return {
      upload: () => send(`/api/dms/documents/${first.id}/versions`, { note: 'Fictional version note', expiryDate: '2028-03-31' }, first.updatedAt),
      async committed() {
        const detail = ok(await call(w.app, w.accountant, 'GET', '/api/dms/documents/' + first.id));
        expect(detail).toMatchObject({ currentVersion: 2, filename: file.filename, expiryDate: '2028-03-31' });
        return { id: detail.id as string, download: '/api/dms/versions/' + detail.fileId + '/file' };
      },
      retryStatus: 409,
      expectedRetryCode: 'DOCUMENT_CHANGED',
      file,
    };
  }
  const voucher = ok(await call(w.app, w.accountant, 'POST', '/api/vouchers', {
    type: 'payment', date: todayIst(), narration: 'Fictional attachment rollback fixture', projectId: w.projectId,
    lines: [{ accountId: w.A['5100'], projectId: w.projectId, debitPaise: 1000 }, { accountId: w.A['1110'], creditPaise: 1000 }],
  }), 201);
  return {
    upload: () => send('/api/files', { docType: 'voucher', docId: voucher.id, requestId: key }),
    async committed() {
      const found = (await w.db.execute<{ id: string }>(sql`select id from attachments where doc_type='voucher' and doc_id=${voucher.id} and request_id=${key} and uploaded_by=${w.accountant.id}`)).rows;
      expect(found).toHaveLength(1);
      return { id: found[0]!.id, download: '/api/files/' + found[0]!.id };
    },
    retryStatus: 200,
    expectedRetryCode: undefined,
    file,
  };
}

describe('Upload files are written only after ordinary database work succeeds', () => {
  it.each(scenarios)('does not write storage when the %s audit insert fails, and permits a deliberate retry', async scenario => {
    await withFixture(async w => {
      const fixture = await prepare(w, scenario), before = await metadata(w), files = diskSnapshot(w.app.config.FILES_DIR);
      const put = vi.spyOn(DiskStorage.prototype, 'put');
      // This function and trigger exist only in this test's random database and are dropped with it.
      await w.db.execute(sql`create function reject_synthetic_storage_audit() returns trigger language plpgsql as $$ begin raise exception 'Fictional upload audit failure'; end; $$`);
      await w.db.execute(sql`create trigger reject_synthetic_storage_audit before insert on audit_log for each row execute function reject_synthetic_storage_audit()`);
      try {
        expect((await fixture.upload()).statusCode).toBe(500);
        expect(await metadata(w)).toEqual(before);
        expect(put).not.toHaveBeenCalled();
        expect(diskSnapshot(w.app.config.FILES_DIR)).toEqual(files);
      } finally {
        await w.db.execute(sql`drop trigger reject_synthetic_storage_audit on audit_log`);
        await w.db.execute(sql`drop function reject_synthetic_storage_audit()`);
      }
      expect((await fixture.upload()).statusCode).toBe(201);
      expect(put).toHaveBeenCalledTimes(1);
      const saved = await fixture.committed();
      const download = await w.app.inject({ url: saved.download, headers: { authorization: 'Bearer ' + w.accountant.token } });
      expect(download.statusCode).toBe(200); expect(download.rawPayload.equals(fixture.file.content)).toBe(true);
    });
  });

  it.each(scenarios)('rolls back %s metadata and audit if storage fails without touching earlier files', async scenario => {
    await withFixture(async w => {
      const fixture = await prepare(w, scenario), before = await metadata(w), files = diskSnapshot(w.app.config.FILES_DIR);
      const put = vi.spyOn(DiskStorage.prototype, 'put').mockRejectedValueOnce(new Error('Fictional storage interruption'));
      expect((await fixture.upload()).statusCode).toBe(500);
      expect(await metadata(w)).toEqual(before);
      expect(diskSnapshot(w.app.config.FILES_DIR)).toEqual(files);
      put.mockRestore();
      expect((await fixture.upload()).statusCode).toBe(201);
      const saved = await fixture.committed();
      const download = await w.app.inject({ url: saved.download, headers: { authorization: 'Bearer ' + w.accountant.token } });
      expect(download.statusCode).toBe(200); expect(download.rawPayload.equals(fixture.file.content)).toBe(true);
    });
  });

  it.each(scenarios)('preserves the committed %s file when only the commit acknowledgement is lost', async scenario => {
    await withFixture(async w => {
      const fixture = await prepare(w, scenario), files = diskSnapshot(w.app.config.FILES_DIR);
      const run = w.db.transaction.bind(w.db);
      const transaction = vi.spyOn(w.db, 'transaction').mockImplementationOnce(async (fn, config) => {
        await run(fn, config); // The actual isolated database commit has completed successfully.
        throw new Error('Fictional commit acknowledgement lost');
      });
      const put = vi.spyOn(DiskStorage.prototype, 'put');
      expect((await fixture.upload()).statusCode).toBe(500);
      transaction.mockRestore();
      const saved = await fixture.committed();
      const after = diskSnapshot(w.app.config.FILES_DIR);
      expect(after).toHaveLength(files.length + 1);
      for (const original of files) expect(after).toContainEqual(original);
      const download = await w.app.inject({ url: saved.download, headers: { authorization: 'Bearer ' + w.accountant.token } });
      expect(download.statusCode).toBe(200); expect(download.rawPayload.equals(fixture.file.content)).toBe(true);
      const retried = await fixture.upload();
      expect(retried.statusCode, retried.body).toBe(fixture.retryStatus);
      if (fixture.expectedRetryCode) expect(retried.json().code).toBe(fixture.expectedRetryCode);
      expect(diskSnapshot(w.app.config.FILES_DIR)).toEqual(after);
      expect(put).toHaveBeenCalledTimes(1);
    });
  });
});

describe('DiskStorage owns only the partial output of its current attempt', () => {
  async function disk(run: (storage: DiskStorage, root: string) => Promise<void>) {
    const root = mkdtempSync(join(tmpdir(), 'aghora-storage-owned-partial-'));
    try { await run(new DiskStorage(root), root); } finally { rmSync(root, { recursive: true, force: true }); }
  }
  const interrupted = (root: string, key: string) => Readable.from((async function* () {
    yield Buffer.alloc(128 * 1024, 65);
    // Prove this attempt created a partial file before interrupting its input stream.
    await vi.waitFor(() => expect(storedFiles(root).some(path => path.startsWith(key) && path.endsWith('.part'))).toBe(true));
    throw new Error('Fictional input stream interruption');
  })());

  it('removes its incomplete output on a stream failure', async () => {
    await disk(async (storage, root) => {
      const key = newStorageKey();
      await expect(storage.put(key, interrupted(root, key))).rejects.toThrow('Fictional input stream interruption');
      expect(storedFiles(root)).toEqual([]);
    });
  });

  it('also cleans an output opened while the input fails immediately', async () => {
    await disk(async (storage, root) => {
      const stream = new Readable({ read() { this.destroy(new Error('Fictional immediate input failure')); } });
      await expect(storage.put(newStorageKey(), stream)).rejects.toThrow('Fictional immediate input failure');
      expect(storedFiles(root)).toEqual([]);
    });
  });

  it('preserves another active writer when an exclusive partial open fails', async () => {
    await disk(async (storage, root) => {
      const key = newStorageKey();
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const original = storage.put(key, Readable.from((async function* () { yield SAMPLE.pdf; await gate; })()));
      try {
        await vi.waitFor(() => expect(existsSync(join(root, key) + '.part')).toBe(true));
        await expect(storage.put(key, Readable.from([SAMPLE.jpeg]))).rejects.toMatchObject({ code: 'EEXIST' });
        expect(existsSync(join(root, key) + '.part')).toBe(true);
      } finally { release(); await original; }
      expect(readFileSync(join(root, key)).equals(SAMPLE.pdf)).toBe(true);
      expect(storedFiles(root)).toEqual([key]);
    });
  });

  it('never overwrites or removes a pre-existing final file', async () => {
    await disk(async (storage, root) => {
      const key = newStorageKey();
      await storage.put(key, Readable.from([SAMPLE.pdf]));
      await expect(storage.put(key, Readable.from([SAMPLE.jpeg]))).rejects.toMatchObject({ code: 'EEXIST' });
      expect(readFileSync(join(root, key)).equals(SAMPLE.pdf)).toBe(true);
      expect(storedFiles(root)).toEqual([key]);
    });
  });

  it('does not remove a pre-existing partial that it could not exclusively create', async () => {
    await disk(async (storage, root) => {
      const key = newStorageKey(), partial = join(root, key) + '.part';
      mkdirSync(dirname(partial), { recursive: true }); writeFileSync(partial, 'Fictional other writer bytes');
      await expect(storage.put(key, Readable.from([SAMPLE.pdf]))).rejects.toMatchObject({ code: 'EEXIST' });
      expect(readFileSync(partial, 'utf8')).toBe('Fictional other writer bytes');
      expect(existsSync(join(root, key))).toBe(false);
    });
  });

  it('removes only its own failed partial while preserving an existing final file', async () => {
    await disk(async (storage, root) => {
      const key = newStorageKey();
      await storage.put(key, Readable.from([SAMPLE.pdf]));
      await expect(storage.put(key, interrupted(root, key))).rejects.toThrow('Fictional input stream interruption');
      expect(readFileSync(join(root, key)).equals(SAMPLE.pdf)).toBe(true);
      expect(storedFiles(root)).toEqual([key]);
    });
  });

  it('publishes a complete successful file without leaving a partial behind', async () => {
    await disk(async (storage, root) => {
      const key = newStorageKey();
      await storage.put(key, Readable.from([SAMPLE.pdf]));
      expect(readFileSync(join(root, key)).equals(SAMPLE.pdf)).toBe(true);
      expect(storedFiles(root)).toEqual([key]);
    });
  });
});
