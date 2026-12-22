import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Db } from '../db/client.js';
import { MIGRATIONS_DIR, runMigrations } from '../db/migrate.js';
import { createTestDb } from '../test/helpers.js';
import { agreementPdfFixture } from './agreementFixture.js';

// Pass 7, 2.1: migration 0043 repairs bookings left executed after their last copy was withdrawn.
let db: Db;
let drop: (() => Promise<void>) | undefined;
let folder: string;
const ids = { user: '', project: '', client: '', lead: '', partner: '' };
let sequence = 0;
const repairSql = readFileSync(join(MIGRATIONS_DIR, '0043_withdrawal_undo_repair.sql'), 'utf8');

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), 'aghora-withdrawal-repair-'));
  cpSync(MIGRATIONS_DIR, folder, { recursive: true });
  const path = join(folder, 'meta/_journal.json'), journal = JSON.parse(readFileSync(path, 'utf8'));
  journal.entries = journal.entries.filter((entry: { tag: string }) => entry.tag < '0043');
  writeFileSync(path, JSON.stringify(journal));
  const fixture = await createTestDb({ migrationsFolder: folder });
  db = fixture.db; drop = fixture.drop;
  const one = async (q: ReturnType<typeof sql>) => (await db.execute<{ id: string }>(q)).rows[0]!.id;
  ids.user = await one(sql`insert into users(name,phone,password_hash,role) values('Fictional repair owner','9800010071','unusable-fixture','owner') returning id`);
  ids.project = await one(sql`insert into projects(code,name,type,site_address,state_code) values('REPAIR-1','Fictional repair site','turnkey','Bhopal','23') returning id`);
  ids.client = await one(sql`insert into parties(type,name) values('client','Fictional repair client') returning id`);
  ids.lead = await one(sql`insert into leads(lead_no,name,phone,source,created_by) values('LD/REPAIR/1','Fictional repair lead','9826000201','referral',${ids.user}) returning id`);
  ids.partner = await one(sql`insert into channel_partners(name,phone,created_by) values('Fictional repair partner','9800010072',${ids.user}) returning id`);
});
afterAll(async () => { await drop?.(); rmSync(folder, { recursive: true, force: true }); });

/** A booked turnkey booking with one signed copy per entry of `withdrawn`, and an eligible commission. */
async function bookedWith(withdrawn: boolean[]) {
  const n = ++sequence;
  const q = (await db.execute<{ id: string }>(sql`insert into quotations(lead_id,quote_date,valid_until,built_up_sqft,gst_bps,created_by)
    values(${ids.lead},'2026-12-10','2027-01-10',1000,1800,${ids.user}) returning id`)).rows[0]!.id;
  const b = (await db.execute<{ id: string }>(sql`insert into bookings(booking_no,kind,project_id,client_party_id,quotation_id,tier,channel_partner_id,stage,booking_date,agreement_date,agreement_value_paise,gst_bps,created_by)
    values(${'BK/REPAIR/' + n},'turnkey',${ids.project},${ids.client},${q},'premium',${ids.partner},'booked','2026-12-12','2026-12-14',170000000,1800,${ids.user}) returning id`)).rows[0]!.id;
  await db.execute(sql`insert into commissions(booking_id,channel_partner_id,base_paise,bps,amount_paise,tds_bps,tds_paise,net_paise,status)
    values(${b},${ids.partner},170000000,100,1700000,200,34000,1666000,'eligible')`);
  for (const [i, gone] of withdrawn.entries()) {
    const pdf = agreementPdfFixture(`Repair copy ${n}.${i}`);
    const copy = (await db.execute<{ id: string }>(sql`insert into signed_construction_agreements(booking_id,quotation_id,quotation_version,agreement_revision,tier,taxable_paise,
        client_signer,aghora_signer,client_signed_on,aghora_signed_on,recorded_by,recorder_name,pdf,bytes,sha256)
      values(${b},${q},1,0,'premium',170000000,'Fictional Client','Fictional Partner','2026-12-14','2026-12-14',${ids.user},'Fictional repair owner',
        ${pdf},${pdf.length},${createHash('sha256').update(pdf).digest('hex')}) returning id`)).rows[0]!.id;
    if (gone) await db.execute(sql`insert into signed_agreement_withdrawals(signed_agreement_id,booking_id,reason,withdrawn_by,withdrawn_by_name)
      values(${copy},${b},'Fictional wrong upload',${ids.user},'Fictional repair owner')`);
  }
  return b;
}
const state = async (id: string) => (await db.execute<{ stage: string; agreement_date: string | null; commission: string; repairs: number }>(sql`
  select b.stage, b.agreement_date::text, c.status as commission,
    (select count(*)::int from audit_log a where a.entity='bookings' and a.entity_id=b.id::text and a.action='withdrawal_repair') as repairs
  from bookings b join commissions c on c.booking_id=b.id where b.id=${id}`)).rows[0]!;
const runRepairSqlAgain = async () => {
  for (const statement of repairSql.split('--> statement-breakpoint')) await db.execute(sql.raw(statement));
};

it('repairs a booked turnkey booking whose only copy is withdrawn', async () => {
  const repaired = await bookedWith([true]);
  const kept = await bookedWith([true, false]);
  await runMigrations(db, folder); // the trimmed journal: nothing new yet
  expect(await state(repaired)).toMatchObject({ stage: 'booked', repairs: 0 });
  await runMigrations(db);
  expect(await state(repaired)).toEqual({ stage: 'pre_booking', agreement_date: null, commission: 'accrued', repairs: 1 });
  const [audit] = (await db.execute<{ before: unknown; after: unknown; actor_id: string | null }>(sql`select before, after, actor_id from audit_log where action='withdrawal_repair' and entity_id=${repaired}`)).rows;
  expect(audit).toEqual({ actor_id: null, before: { stage: 'booked', agreementDate: '2026-12-14' }, after: { stage: 'pre_booking', agreementDate: null, commissionReturnedToAccrued: true } });
  expect(await state(kept)).toMatchObject({ stage: 'booked', repairs: 0 });
});

it('leaves a booking with an active copy alone', async () => {
  const active = await bookedWith([false]);
  const second = await bookedWith([true, false]);
  await runRepairSqlAgain();
  expect(await state(active)).toEqual({ stage: 'booked', agreement_date: '2026-12-14', commission: 'eligible', repairs: 0 });
  expect(await state(second)).toEqual({ stage: 'booked', agreement_date: '2026-12-14', commission: 'eligible', repairs: 0 });
});

it('running twice changes nothing', async () => {
  const once = await bookedWith([true, true]);
  await runRepairSqlAgain();
  const after = await state(once);
  expect(after).toEqual({ stage: 'pre_booking', agreement_date: null, commission: 'accrued', repairs: 1 });
  const total = async () => (await db.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where action='withdrawal_repair'`)).rows[0]!.n;
  const before = await total();
  await runRepairSqlAgain();
  await runMigrations(db);
  expect(await state(once)).toEqual(after);
  expect(await total()).toBe(before);
});
