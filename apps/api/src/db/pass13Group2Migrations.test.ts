import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_DIR } from './migrate.js';
import { createTestDb } from '../test/helpers.js';

/**
 * Pass 13, Group 2: migrations 0168 to 0174 (0175 is spare). Each journal `when` is
 * 1797304900000 + (n − 93) × 100000, later than Group 1's last (0166, 1797312200000), and each
 * `idx` follows the one before. Every file only adds and runs a second time without error.
 */
const journal = JSON.parse(readFileSync(join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8')) as {
  entries: Array<{ idx: number; when: number; tag: string }>;
};
const group = journal.entries.filter((e) => e.tag >= '0168' && e.tag < '0176');

describe('Pass 13 Group 2 migrations', () => {
  it('each is in the journal with the agreed time and the next idx', () => {
    expect(group.length).toBeGreaterThan(0);
    expect(group[0]!.tag).toMatch(/^0168_/);
    expect(group.some((e) => e.tag.startsWith('0175'))).toBe(false);
    group.forEach((e, i) => {
      expect(e.when, e.tag).toBe(1797304900000 + (Number(e.tag.slice(0, 4)) - 93) * 100000);
      expect(e.idx, e.tag).toBe(155 + i);
      expect(Number(e.tag.slice(0, 4)), e.tag).toBe(168 + i);
    });
    const whens = journal.entries.map((e) => e.when);
    for (let i = 1; i < whens.length; i++) expect(whens[i]!, journal.entries[i]!.tag).toBeGreaterThan(whens[i - 1]!);
  });

  describe('on a migrated database', () => {
    let fixture: Awaited<ReturnType<typeof createTestDb>>;
    beforeAll(async () => {
      fixture = await createTestDb();
    }, 60_000);
    afterAll(async () => {
      await fixture?.drop();
    });

    it('each Group 2 file runs a second time without error', async () => {
      for (const e of group) {
        const text = readFileSync(join(MIGRATIONS_DIR, `${e.tag}.sql`), 'utf8');
        for (const statement of text.split('--> statement-breakpoint')) {
          if (statement.trim()) await fixture.db.execute(sql.raw(statement));
        }
      }
    });

    it('0168: every existing quotation line reads as included', async () => {
      const rows = await fixture.db.execute<{ column_default: string; is_nullable: string }>(sql`select column_default, is_nullable from information_schema.columns where table_name = 'quotation_lines' and column_name = 'optional'`);
      expect(rows.rows[0]).toMatchObject({ column_default: 'false', is_nullable: 'NO' });
    });

    it('0170: run twice, the promise rule is there once, and a promise needs a date and an amount', async () => {
      const rules = await fixture.db.execute<{ n: number }>(sql`select count(*)::int as n from escalation_rules where source = 'promise_to_pay_due'`);
      expect(rules.rows[0]!.n).toBe(1);
      const checks = await fixture.db.execute<{ conname: string }>(sql`select conname from pg_constraint where conrelid = 'collection_notes'::regclass and contype = 'c' order by conname`);
      expect(checks.rows.map((r) => r.conname)).toEqual(['collection_notes_promise_check', 'collection_notes_request_check']);
    });

    it('0171: run twice, the cheque rule is there once; a cheque in hand has no voucher', async () => {
      const rules = await fixture.db.execute<{ n: number }>(sql`select count(*)::int as n from escalation_rules where source = 'cheque_to_deposit'`);
      expect(rules.rows[0]!.n).toBe(1);
      const idx = await fixture.db.execute<{ indexname: string }>(sql`select indexname from pg_indexes where tablename = 'receipt_instruments' order by indexname`);
      expect(idx.rows.map((r) => r.indexname)).toEqual(expect.arrayContaining(['receipt_instruments_number_unique', 'receipt_instruments_request_unique']));
      const checks = await fixture.db.execute<{ def: string }>(sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'receipt_instruments_flow_check'`);
      expect(checks.rows[0]!.def).toContain('voucher_id IS NULL');
    });

    it('0172: run twice, one referral rule, the review link setting, and a referrer only on a referral lead', async () => {
      const rules = await fixture.db.execute<{ n: number }>(sql`select count(*)::int as n from escalation_rules where source = 'after_job_follow_up'`);
      expect(rules.rows[0]!.n).toBe(1);
      const setting = await fixture.db.execute<{ n: number }>(sql`select count(*)::int as n from settings where key = 'company.google_review_url'`);
      expect(setting.rows[0]!.n).toBe(1);
      const check = await fixture.db.execute<{ def: string }>(sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'leads_referrer_check'`);
      expect(check.rows[0]!.def).toContain('referral');
    });

    it('0173: run twice, every unit a flat, every invoice a tax invoice, and a bill of supply cannot carry GST', async () => {
      const cols = await fixture.db.execute<{ table_name: string; column_name: string; column_default: string | null }>(
        sql`select table_name, column_name, column_default from information_schema.columns where (table_name, column_name) in (('units','kind'),('sales_invoices','document_kind'),('projects','gst_scheme')) order by table_name`,
      );
      expect(cols.rows).toEqual([
        { table_name: 'projects', column_name: 'gst_scheme', column_default: null },
        { table_name: 'sales_invoices', column_name: 'document_kind', column_default: "'tax_invoice'::text" },
        { table_name: 'units', column_name: 'kind', column_default: "'flat'::text" },
      ]);
      const check = await fixture.db.execute<{ def: string }>(sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'sales_invoices_document_kind_check'`);
      expect(check.rows[0]!.def).toContain('cgst_paise = 0');
      const setting = await fixture.db.execute<{ n: number }>(sql`select count(*)::int as n from settings where key = 'sales.land_extra_gst_bps'`);
      expect(setting.rows[0]!.n).toBe(1);
    });
  });
});
