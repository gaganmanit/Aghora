import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { voucherWorld, call, type VoucherWorld } from '../test/fixtures.js';
import { backupStatus } from './backupStatus.js';

/** Pass 11, 4.8 (research D3): is the data backed up? Read from the status file, never from the schedule. */
let w: VoucherWorld;
let file: string;
const NOW = new Date('2026-12-25T06:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const write = (v: unknown) => writeFileSync(file, typeof v === 'string' ? v : JSON.stringify(v));

beforeAll(async () => {
  w = await voucherWorld();
  file = join(w.app.config.FILES_DIR, '_system', 'backup-status.json');
  mkdirSync(join(w.app.config.FILES_DIR, '_system'), { recursive: true });
}, 90_000);
afterAll(async () => {
  await w?.ctx.close();
});
beforeEach(() => rmSync(file, { force: true }));

describe('backup status', () => {
  it('a failed run shows Last backup failed', async () => {
    write({ finishedAt: hoursAgo(2), ok: false, step: 'database', offsite: 'not_set' });
    const s = await backupStatus(NOW, file);
    expect(s.state).toBe('failed');
    expect(s.label).toBe('Last backup failed while copying the database');
  });

  it('no off-site copy shows On this server only', async () => {
    for (const offsite of ['not_set', 'failed']) {
      write({ finishedAt: hoursAgo(3), ok: true, sizeBytes: 500_000, offsite });
      const s = await backupStatus(NOW, file);
      expect(s.state).toBe('local_only');
      expect(s.label).toMatch(/^On this server only/);
    }
    write({ finishedAt: hoursAgo(3), ok: true, sizeBytes: 500_000, offsite: 'copied' });
    expect((await backupStatus(NOW, file)).state).toBe('ok');
  });

  it('older than 36 hours warns', async () => {
    write({ finishedAt: hoursAgo(36), ok: true, sizeBytes: 1, offsite: 'copied' });
    expect((await backupStatus(NOW, file)).state).toBe('ok');
    write({ finishedAt: hoursAgo(37), ok: true, sizeBytes: 1, offsite: 'copied' });
    const s = await backupStatus(NOW, file);
    expect(s.state).toBe('stale');
    expect(s.label).toBe('No backup for 37 hours');
  });

  it('no file is not reported, never Done', async () => {
    expect((await backupStatus(NOW, file)).state).toBe('not_reported');
    write('not json');
    expect((await backupStatus(NOW, file)).state).toBe('not_reported');
    write({ ok: true });
    expect((await backupStatus(NOW, file)).state).toBe('not_reported');
  });

  it('a manager gets 403', async () => {
    for (const who of [w.manager, w.accountant, w.supervisor]) {
      expect((await call(w.app, who, 'GET', '/api/admin/backup-status')).statusCode).toBe(403);
      expect((await call(w.app, who, 'GET', '/api/admin/export?what=items')).statusCode).toBe(403);
    }
    const res = await call(w.app, w.owner, 'GET', '/api/admin/backup-status');
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ state: 'not_reported', restoreDrillOn: null });
  });

  it("the file's keys are only the four allowed", async () => {
    write({ finishedAt: new Date().toISOString(), ok: true, sizeBytes: 123, offsite: 'copied', remote: 'fictional-remote:bucket', path: '/backups/20261225', recipient: 'age1fictional' });
    const res = await call(w.app, w.owner, 'GET', '/api/admin/backup-status');
    expect(res.json().state).toBe('ok');
    expect(res.body).not.toMatch(/fictional-remote|\/backups|age1fictional|_system/);
    expect(Object.keys(res.json()).sort()).toEqual(['ageHours', 'finishedAt', 'label', 'offsite', 'restoreDrillOn', 'sizeBytes', 'state', 'step']);
  });

  it('the files route does not serve the status file', async () => {
    write({ finishedAt: new Date().toISOString(), ok: true, sizeBytes: 123, offsite: 'copied' });
    for (const url of ['/api/files/_system/backup-status.json', '/api/files/_system%2Fbackup-status.json', '/api/files/..%2F_system%2Fbackup-status.json']) {
      const res = await call(w.app, w.owner, 'GET', url);
      expect(res.statusCode).not.toBe(200);
      expect(res.body).not.toContain('finishedAt');
    }
  });

  it('the owner exports items, the chart of accounts and a year of journal lines as CSV', async () => {
    const items = await call(w.app, w.owner, 'GET', '/api/admin/export?what=items');
    expect(items.statusCode).toBe(200);
    expect(items.headers['content-type']).toMatch(/^text\/csv/);
    expect(items.body.split('\r\n')[0]).toBe('code,name,category,uom,hsn,gst_pct,active');
    const accounts = await call(w.app, w.owner, 'GET', '/api/admin/export?what=accounts');
    expect(accounts.body.split('\r\n')[0]).toBe('code,name,kind,parent_code,is_group,is_cash_bank,active');
    expect(accounts.body).toContain('1110,');
    const journal = await call(w.app, w.owner, 'GET', '/api/admin/export?what=journal&fy=26-27');
    expect(journal.statusCode).toBe(200);
    expect(journal.headers['content-disposition']).toContain('journal-26-27.csv');
    expect(journal.body.split('\r\n')[0]).toBe('entry_no,date,narration,account_code,account_name,debit,credit,party,project');
    const parties = await call(w.app, w.owner, 'GET', '/api/admin/export?what=parties');
    expect(parties.body).toContain('Shree Cement');
    expect((await call(w.app, w.owner, 'GET', '/api/admin/export?what=journal')).statusCode).toBe(400);
  });
});
