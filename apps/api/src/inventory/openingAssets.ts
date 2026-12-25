import { and, eq, inArray, ne } from 'drizzle-orm';
import { capitalises, ERROR_MESSAGES, openingAssetRefSchema, type OpeningAssetRef } from '@aghora/shared';
import { systemAccount } from '../accounting/accounts.js';
import type { PostLine } from '../accounting/posting.js';
import { rupeesText } from '../alerts/text.js';
import { writeAudit } from '../audit/audit.js';
import type { DbOrTx } from '../db/client.js';
import { users } from '../db/schema/identity.js';
import { siteAssetEvents, siteAssets } from '../db/schema/inventory.js';
import { parties, projects } from '../db/schema/masters.js';
import { items } from '../db/schema/procurement.js';
import { DomainError } from '../errors.js';
import { getSetting } from '../masters/settings.js';
import { registerOpeningSection, type OpeningRowRecord } from '../opening/openingBalances.js';
import { assetAccount, createAsset, getAsset } from './assets.js';

/**
 * Pass 11, 3.2 (research S2): the tools and machines the firm already owns, the `assets` section of
 * the one opening. Each row is an asset (or a batch of identical pieces) at a site with its holder,
 * and its cost is debited to 1210 Plant & Machinery or 1220 Tools & Equipment. When the opening
 * posts, each row is entered in the asset register with its cost already in the books. A tool
 * under the capitalisation threshold a piece is not an asset: it is entered as opening stock.
 * Partners' own tools brought in are capital introduced; their values: CA to confirm.
 */

const rowNo = (r: OpeningRowRecord) => ((r.lineNo - 1) % 1000) + 1;
const bad = (code: string, message: string) => new DomainError(code, 422, message);

registerOpeningSection({
  key: 'assets',
  refSchema: openingAssetRefSchema,
  async lines(db, rows, ctx) {
    if (rows.length === 0) return [];
    const refs = rows.map((r) => r.ref as OpeningAssetRef);
    const threshold = await getSetting<number>(db, 'assets.capitalisation_threshold_paise');
    const active = new Set(
      (await db.select({ id: projects.id }).from(projects).where(and(inArray(projects.id, [...new Set(rows.map((r) => r.projectId).filter((p): p is string => !!p))]), eq(projects.status, 'active')))).map((p) => p.id),
    );
    const ids = <T>(list: Array<T | null | undefined>) => [...new Set(list.filter((v): v is T => !!v))];
    const itemIds = ids(refs.map((r) => r.itemId?.toLowerCase()));
    const assetItems = new Set(
      itemIds.length === 0 ? [] : (await db.select({ id: items.id }).from(items).where(and(inArray(items.id, itemIds), inArray(items.category, ['tool', 'machinery'])))).map((i) => i.id),
    );
    const userIds = ids(refs.map((r) => (r.custodianType === 'user' ? r.custodianUserId?.toLowerCase() : null)));
    const holders = new Set(userIds.length === 0 ? [] : (await db.select({ id: users.id }).from(users).where(and(inArray(users.id, userIds), eq(users.active, true)))).map((u) => u.id));
    const contractorIds = ids(refs.map((r) => (r.custodianType === 'contractor' ? r.custodianContractorId?.toLowerCase() : null)));
    for (const c of contractorIds.length === 0 ? [] : await db.select({ id: parties.id }).from(parties).where(and(inArray(parties.id, contractorIds), eq(parties.type, 'contractor')))) holders.add(c.id);
    const out: PostLine[] = [];
    for (const [i, r] of rows.entries()) {
      const n = rowNo(r);
      const ref = refs[i]!;
      const holder = ref.custodianType === 'user' ? ref.custodianUserId : ref.custodianContractorId;
      if (!r.projectId || !active.has(r.projectId) || !holder || !holders.has(holder.toLowerCase()) || r.debitPaise <= 0 || r.creditPaise !== 0 || ref.acquiredOn > ctx.asOf) {
        throw bad('OPENING_ASSET_ROW', ERROR_MESSAGES.OPENING_ASSET_ROW(n));
      }
      if (ref.itemId && !assetItems.has(ref.itemId.toLowerCase())) throw bad('OPENING_ASSET_ITEM', ERROR_MESSAGES.OPENING_ASSET_ITEM(n));
      // As createAsset decides: machinery always; a tool only at or above the threshold a piece.
      if (!capitalises(ref.category, r.debitPaise, ref.qty, threshold)) {
        throw bad('OPENING_ASSET_BELOW_THRESHOLD', ERROR_MESSAGES.OPENING_ASSET_BELOW_THRESHOLD(n, rupeesText(threshold)));
      }
      out.push({ accountId: (await systemAccount(db, assetAccount(ref.category))).id, projectId: r.projectId, debitPaise: r.debitPaise });
    }
    return out;
  },

  /** After the journal has put the cost on 1210 / 1220: one register entry per row, its cost already in the books. */
  async onPosted(tx, rows, ctx) {
    const actor = { id: ctx.actor.id, role: ctx.actor.role, projectIds: [] };
    for (const r of rows) {
      const ref = r.ref as OpeningAssetRef;
      await createAsset(
        tx,
        {
          source: 'direct',
          name: ref.name,
          category: ref.category,
          itemId: ref.itemId ?? null,
          makeModel: ref.makeModel ?? null,
          serialNo: ref.serialNo ?? null,
          qty: ref.qty,
          costPaise: r.debitPaise,
          acquiredOn: ref.acquiredOn,
          purchaseRef: `Opening ${ctx.entryNo}`,
          costInBooks: true,
          projectId: r.projectId!,
          custodianType: ref.custodianType,
          custodianUserId: ref.custodianType === 'user' ? ref.custodianUserId : null,
          custodianContractorId: ref.custodianType === 'contractor' ? ref.custodianContractorId : null,
          notes: r.note,
        },
        actor,
        {},
        { openingId: ctx.openingId },
      );
    }
  },

  /**
   * The opening's reversal took the cost off the ledgers; the register entries it made go out of
   * use with it. Refused while any of them has moved, changed hands or been checked since (409
   * OPENING_ASSETS_MOVED). The asset history is append-only, so an entry is not deleted: it is
   * taken out of the register (no pieces, no cost) with a last event and an audit row each.
   */
  async onCancelled(tx, _rows, ctx) {
    const made = await tx.select().from(siteAssets).where(eq(siteAssets.openingId, ctx.openingId)).for('update');
    if (made.length === 0) return;
    const moved = await tx
      .selectDistinct({ assetId: siteAssetEvents.assetId })
      .from(siteAssetEvents)
      .where(and(inArray(siteAssetEvents.assetId, made.map((a) => a.id)), ne(siteAssetEvents.event, 'register')));
    if (moved.length > 0) {
      const tags = made.filter((a) => moved.some((m) => m.assetId === a.id)).map((a) => `${a.tag} ${a.name}`);
      throw new DomainError('OPENING_ASSETS_MOVED', 409, ERROR_MESSAGES.OPENING_ASSETS_MOVED(tags.join(', ')));
    }
    for (const a of made) {
      const before = await getAsset(tx, a.id);
      await tx.update(siteAssets).set({ qty: 0, costPaise: 0, condition: 'written_off', updatedAt: new Date() }).where(eq(siteAssets.id, a.id));
      await tx.insert(siteAssetEvents).values({
        assetId: a.id,
        event: 'write_off',
        date: ctx.asOf < a.acquiredOn ? a.acquiredOn : ctx.asOf,
        fromProjectId: a.projectId,
        fromCondition: a.condition,
        toCondition: 'written_off',
        qty: a.qty,
        note: 'The opening that registered it was cancelled',
        sourceId: ctx.openingId,
        createdBy: ctx.actor.id,
      });
      await writeAudit(tx, {
        actor: ctx.actor,
        action: 'remove',
        entity: 'site_assets',
        entityId: a.id,
        before: { ...before, events: undefined, verifications: undefined, writeoffs: undefined },
        after: { qty: 0, costPaise: 0, condition: 'written_off', reason: 'opening cancelled', openingId: ctx.openingId },
      });
    }
  },
});
