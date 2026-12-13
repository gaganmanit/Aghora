# Common rules for pass-2 build streams (A, B, C, D run in parallel in separate git worktrees)

Product: Aghora Buildcon ERP (Indian construction partnership firm, Bhopal MP, state code 23). Live at erp.urjaai.in. Pass 2 of 10. The owner's rule: **every pass deepens all 13 master-prompt modules** (never one module per pass) and adds **one new selectable dashboard design**. Pass 1 laid the baseline of all 13. Pass 2 closes the gaps in `gaps-02.md` and makes the product usable by real site staff (Hindi, phone, offline) and real accountants (books, registers, exports, prints).

These briefs live in the main repo only (`.superpowers/` is git-ignored, so it is **not** in your worktree). Read from `/home/user/aghora-erp/.superpowers/passes/`:
1. this file; 2. your stream brief `stream-<x>-02.md`; 3. `gaps-02.md` (what is missing, with file references); 4. `review-01.md` (pass-1 review: the accounting decisions at the end are binding); 5. `common.md` (pass-1 rules, still valid where this file does not change them).

Also read: master prompt `/mnt/user-data/uploads/c98c5e70-Agora_Buildcon_Crm_Erp_Project_Prompt.md`; spec `docs/superpowers/specs/2026-12-11-aghora-erp-design.md`; plan `docs/superpowers/plans/2026-12-12-ten-passes.md`; design rules `/home/user/aghora-erp/.superpowers/sdd/redesign/brief.md`.

Business facts that override the master prompt: tiers are **Essential / Smart / Premium** (never Budget/Premium/Platinum); client rate card ₹1,450 / 1,550 / 1,700 per sq ft ex-GST; write "civil labour contract", never "theka"; roles are owner, manager, accountant, supervisor (+ channel partner portal, stream C, outside the staff role enum).

## Your worktree, ports, databases

| Stream | Worktree | Branch | API port | Web port | Dev DB | Test DB | Files dir | Screenshots |
|---|---|---|---|---|---|---|---|---|
| A | /home/user/wt2-a | pass2-a | 3111 | 5211 | dev2_a | test2_a | /tmp/files2_a | /tmp/shots/pass02-a/ |
| B | /home/user/wt2-b | pass2-b | 3112 | 5212 | dev2_b | test2_b | /tmp/files2_b | /tmp/shots/pass02-b/ |
| C | /home/user/wt2-c | pass2-c | 3113 | 5213 | dev2_c | test2_c | /tmp/files2_c | /tmp/shots/pass02-c/ |
| D | /home/user/wt2-d | pass2-d | 3114 | 5214 | dev2_d | test2_d | /tmp/files2_d | /tmp/shots/pass02-d/ |

All four branches start at **ab953e6** (release-1). Worktrees, databases and `pnpm install` are already done. Baseline at ab953e6: `pnpm typecheck` green; `pnpm -r test` green with 850 tests (shared 176, web 179, api 495).

- Postgres: `postgres://postgres:postgres@localhost:5432/<db>`, `PGPASSWORD=postgres`. `service postgresql start` if it is down.
- Tests: `export TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/test2_<x>`; `pnpm -r test`.
- API dev: `cd apps/api && DATABASE_URL=postgres://postgres:postgres@localhost:5432/dev2_<x> JWT_SECRET=$(openssl rand -hex 32) FILES_DIR=/tmp/files2_<x> PORT=<api> SEED_OWNER_PHONE=9800000001 SEED_OWNER_PASSWORD=owner-pass-123 nohup pnpm dev > /tmp/api2_<x>.log 2>&1 &`
- Web dev: `cd apps/web && VITE_API_PROXY=http://localhost:<api> nohup pnpm dev --port <web> --strictPort > /tmp/web2_<x>.log 2>&1 &`
- Stop only the processes you started (by PID). Never touch another stream's ports, DBs or worktree.

## Quality bar (unchanged, restated)
The owner rejects anything thin or unpolished. Each item is a real, complete working feature: data model, workflow with maker-checker where money or approval is involved, permissions per role, audit, postings only through `postEntry`/`reverseEntry`, phone-first screens for site roles, list/detail/form screens in the design system (`apps/web/src/components/ui`), printable documents where the business needs paper. No placeholders, no TODO stubs, no "coming soon". Every claim in your report must be backed by a command you ran.

Follow the existing patterns exactly: `apps/api/src/{procurement, contracts, inventory, bills, vouchers, approvals/workflow.ts, accounting/posting.ts, audit}`, `packages/shared` (permissions, money, gst, schemas), the newest screens as the visual bar (purchase, contracts, site). Money is integer paise; quantities `numeric(14,3)`; IDs uuid; no hard deletes of financial/stock/approved records (reversal or cancel); every write in one transaction with `writeAudit`.

## Rules for parallel work

1. Commit in your worktree on your branch, often, with clear messages. **Do not push. Do not merge other branches.** The only cross-branch git operation allowed is `git cherry-pick` of stream D's tagged platform-contract commits (below).
2. Stay in your own module folders. Shared files you may edit **additively and minimally** (one line or one block per addition, so the merge can union them): `packages/shared/src/permissions.ts` (new permissions/doc types), `packages/shared/src/index.ts`, `apps/web/src/nav.ts`, `apps/web/src/router.tsx`, `apps/api/src/app.ts` (route registration), `apps/api/src/db/schema/index` exports, `apps/api/src/db/seed.ts` (CHART_OF_ACCOUNTS / DEFAULT_SETTINGS entries from your range), approvals inbox tabs, quick-create menu, `DocIcon`, `apps/web/src/routes/settings.tsx` (add your settings as entries in the `SECTIONS` array of your module's section, or one new section), `apps/web/src/i18n/registry.ts`, `apps/web/src/offline/cacheable.ts`, `apps/web/src/reports/catalog.ts`, `apps/web/src/entityLinks.ts`. Never reformat or reorder these files.
3. **Do NOT edit** the dashboard page, `apps/web/src/dashboards/*`, `/api/dashboard/summary`, `Layout.tsx` (except one-line entries in its quick-create menu), `vite.config.ts`, root/package `package.json` dependencies, or the lockfile — stream D owns them. Expose your module's figures at your own role-checked, tested read-only endpoints (the "summary contract" below).
4. **Dependencies**: only stream D adds npm dependencies, in its contract commits. If you need a package, append a line under "Requests" in `/home/user/aghora-erp/.superpowers/passes/contracts-02.md` (create the section if absent) and carry on; D adds it in its next contract commit. Do not add it yourself.
5. **Migrations**: schema in your own files under `apps/api/src/db/schema/<module>.ts` (existing files of your modules are yours to extend). Generate with drizzle-kit as usual; your first generated file will be `0023_…` (or `0024_…` after you cherry-pick D's contract migration). Numbers collide across streams on purpose: the merge renumbers and combines them, as in pass 1. Hand-written SQL (triggers, append-only rules, backfills, seeds) goes in its own migration file (`drizzle-kit generate --custom`) so the merge can re-add it. Any change to an existing table must be additive (new nullable column or column with default, new table, new index); never rename or drop. Prove on your dev DB that migrating ab953e6's head → your head works on a database that already has data.
6. **Chart of accounts**: new ledgers only through the `system_key` mechanism added in pass 1 (`apps/api/src/db/seed.ts` CHART_OF_ACCOUNTS; the seed adopts or relocates by `system_key`, never overwrites). Look accounts up with `systemAccount(db, '<key>')`, **never by code**. Use codes only from your range and check the current seed first (codes already taken are listed):

   | Stream | Ranges | Already used in range |
   |---|---|---|
   | A | 1300–1349, 2300–2349, 5300–5349 | 5300, 5310 |
   | B | 1350–1399, 2350–2399, 5600–5699 | 5600, 5610, 5620, 5630, 5640 |
   | C | 1400–1449, 2400–2449, 4300–4399, 5700–5749 | 1400, 1410, 2400, 5710 |
   | D | 1450–1499, 2450–2499, 3300–3399, 4400–4449, 5750–5799 | 1450 |

   Every new posting rule must be written down in your report under "Accounting decisions" for the CA (Dr/Cr, when, which project), in the style of review-01's decisions.
7. Approvable documents use the shared workflow (`registerDocType`), appear in the approvals inbox, and notify the next approvers (existing notification hooks). Maker ≠ checker everywhere money or a sign-off is involved.
8. Supervisors never see money (rates, values, totals) in any API response or screen; test it for every new endpoint a supervisor can call. Supervisors are scoped to their assigned projects (`user_projects`).
9. Escalations: register your module's SLA sources with `registerEscalationSource(id, …)` from `apps/api/src/alerts/escalations.ts` (the interface is documented at the top of that file) and add a label; resolve with `resolveEscalation` when the item clears. Add default rules in a hand-written migration (pattern: `0015_default_escalation_rules.sql`).
10. Notifications: use `notify()` / `activeUsersWithRoles()` from `apps/api/src/alerts/notifications.ts` with a deep link to the exact record.

## Stream D platform contracts (cherry-pick protocol)

Stream D builds shared platform pieces that A, B and C use. To avoid merge conflicts, D lands them as **single, self-contained commits, each tagged**, and the other streams cherry-pick them unchanged:

- `pass2-d-contracts-1` (target: within D's first ~2 hours): new npm dependencies for the whole pass, ESLint config + `lint` scripts (green on the current code), route-level code splitting of `router.tsx` (lazy routes) + vendor chunking, i18n core, export/import helpers (API + web components), search registry (API) + `/api/search`, reports catalog, entity-links map, and the summary-contract types (below) as TypeScript interfaces in `apps/web/src/dashboards/` (D-only file).
- `pass2-d-contracts-2` (target: within D's first ~5 hours): offline outbox (web) + idempotency + client time/GPS headers (API middleware and audit columns, with its migration), service-worker runtime cache for allow-listed GETs, install prompt, offline banner, outbox page, language switch UI.

D records each tag in `/home/user/aghora-erp/.superpowers/passes/contracts-02.md` with: commit hash, what it contains, exact usage examples for each helper. Check with `git -C /home/user/aghora-erp tag -l 'pass2-d-contracts-*'` (tags are shared by all worktrees). Then in your worktree: `git cherry-pick <tag>` for each tag in order, run `pnpm install` (the lockfile changes), `pnpm typecheck`, `pnpm lint`.

Rules: D never amends or moves a published tag; a fix becomes a new tagged commit (`pass2-d-contracts-1b`, …) listed in contracts-02.md, which everyone cherry-picks too. A, B, C cherry-pick contracts-1 **before** adding routes to `router.tsx` (the lazy-route style changes how routes are declared; add yours in that style) — do backend and page components first. If a cherry-pick conflicts, resolve keeping both sides. If contracts-1 is not there after 3 hours, carry on and wire i18n/export/search last; report it if still missing at the end.

### Contract interfaces (D implements exactly these names; others code against them)
- **i18n** (`apps/web/src/i18n/`): `useT(namespace)` → `t(key, vars?)`; `useLocale()` → `{ locale: 'en' | 'hi', setLocale }`; dictionaries one file per namespace `apps/web/src/i18n/<ns>.ts` exporting `{ en: Record<string,string>, hi: Record<string,string> }`, registered by one line each in `apps/web/src/i18n/registry.ts`. A test fails if `en` and `hi` key sets differ. Missing Hindi falls back to English. Locale is a per-user preference (server-side, owner can set a user's default), switchable on login and in the account menu. Numbers and money stay in Indian format in both languages. Namespaces: D `common`, `nav`, `account`; A `site`, `labour`, `mb`, `dpr`; B `stores`, `grn`, `assets`, `quality`.
- **Offline outbox** (`apps/web/src/offline/`): `enqueue({ label, link?, projectId?, steps: [{ method, path, body?, files? }] })` where a later step may reference an earlier step's response (e.g. `"$0.id"`), files are Blobs stored in IndexedDB and uploaded via `POST /api/files`; `useOfflineSubmit()` hook that sends directly when online and enqueues when offline or on network failure; `useOutbox()` for counts. Each request carries `Idempotency-Key` (uuid per step), `X-Client-Time` (ISO) and `X-Client-Geo` (`lat,lng,accuracyM` when known). API: a global hook makes any POST/PUT/PATCH with `Idempotency-Key` replay-safe (same user + key → stored response, no second write) and `auditContext(req)` records client time and GPS into `audit_log`. Allow-listed GETs for offline reference data are patterns in `apps/web/src/offline/cacheable.ts` (one line per pattern; A and B add theirs).
- **Export** (API `apps/api/src/platform/export.ts`): `sendExport(reply, { filename, sheet, columns: [{ key, label, type: 'text'|'money'|'qty'|'date'|'number'|'percent' }], rows, format })` where `format` comes from `?format=csv|xlsx`; money exported in rupees (2 decimals, numeric cells in xlsx). Web: `<ExportButton path="/api/…" />` (menu: CSV / Excel), fetched with the session token.
- **Import** (API `apps/api/src/platform/import.ts`): `parseTable(buffer, filename)` → `{ headers, rows }` for .csv and .xlsx; convention per importable entity: `POST /api/<entity>/import/preview` (multipart file + column mapping → per-row result `{ row, ok, errors[], value }`, nothing written) and `POST /api/<entity>/import` (same input; all-or-nothing in one transaction; one audit row `import` with counts). Web: `<ImportDialog title columns templateName previewPath commitPath />` (upload → map columns → preview with row errors → commit; template download).
- **Search** (API `apps/api/src/platform/search.ts`): `registerSearchProvider(id, { label, roles?, search(db, user, q, limit) → SearchHit[] })`, `SearchHit = { type, id, title, subtitle?, link, projectId? }`; providers must apply the same role/project/money rules as the module's list endpoint. `GET /api/search?q=&types=` groups hits. Each stream registers providers for its own entities in `apps/api/src/<module>/search.ts`, imported from its route registration. Web: Ctrl/⌘-K palette + top-bar search (D).
- **Reports catalog** (`apps/web/src/reports/catalog.ts`): entries `{ id, module, title, description, to, allowed(role) }`; the Reports hub (D) lists them by module. Each stream adds one line per report it builds.
- **Entity links** (`apps/web/src/entityLinks.ts`): `entity type → (id) => path`, used by the audit viewer and search. Add a line for each new entity/doc type.

### Summary contract (read by D's dashboards; tolerant: a missing field or 403/404 hides the tile)
Existing endpoints keep their current fields; add these (tested, role-checked):
- A `GET /api/dpr/summary` + `progress: Array<{ projectId, projectCode, projectName, plannedPct: number|null, actualPct: number|null, asOf: string|null }>`, `attendanceTrend: Array<{ date, present: number }>` (last 14 days), `dprMissingToday: Array<{ projectId, projectCode }>`.
- A `GET /api/contracts/summary` + `retentionReleasable: { count, valuePaise }`, `advancesOutstanding: { count, valuePaise }`, `qaBlockedBills: number`.
- A `GET /api/site/today` (supervisor-safe, money-free, own projects): `{ projects: Array<{ projectId, projectCode, projectName, attendanceMarked: boolean, present: number, dpr: { id, status } | null, mbDrafts: number, mbAwaitingVerification: number, openHindrances: number, imprestOpen: boolean }> }` (`imprestOpen`: the supervisor has an unsettled imprest advance; no amounts).
- B `GET /api/inventory/summary` + `wastageByProject: Array<{ projectId, projectCode, receiptsPaise, wastagePaise, pctBps }>`, `assetsOnSite: Array<{ projectId, projectCode, count }>`, `stockLockedThrough: Array<{ projectId, projectCode, date }>`.
- B `GET /api/stores/today` (supervisor-safe, money-free): `{ projects: Array<{ projectId, projectCode, projectName, deliveriesDueToday, deliveriesOverdue, lowStock, wastageDrafts, assetsDueVerification, inspectionsDraft, failedOpen, snagsAssignedToMe, transfersToReceive }> }`.
- C `GET /api/sales/summary` + `funnel: { leads, siteVisits, quoted, preBooked, booked }` (period), `collectionsByMonth: Array<{ month, demandedPaise, collectedPaise }>` (last 6 months), `holdsExpiring7d: number`.
- C `GET /api/jv/summary` + `landownerDuePaise: number`, `autoDraftedTranches: number`.

## Every stream also delivers (cross-cutting, for its own modules)
- **Registers and reports** for its modules (listed in each brief), with filters, totals, CSV/Excel export via `sendExport`, linked from the reports catalog.
- **Print documents** for the papers its modules produce (listed in each brief): A4, firm letterhead from settings (name, address, GSTIN), document number and date, signatures block, draft watermark until approved, `@media print` clean.
- **Imports** listed in each brief, through the import convention.
- **Search providers** for its main entities.
- **Escalation sources** and notifications listed in each brief.
- Site-role screens (A, B): Hindi strings for every label a supervisor sees, offline submit through the outbox, one-hand phone layout at 390 px, large tap targets, camera capture for photos.

## Proof, screenshots, finish
- Seed realistic demo data for your modules **through the API** with a script saved at `/tmp/seed2_<x>/seed.mjs` (the merge reuses it): at least two projects, several weeks of activity, every status a list can show.
- Screenshot every new or changed screen at 1440 and 390 px (Playwright, deviceScaleFactor 2). Login via `POST /api/auth/login {phone,password,device}` and localStorage key `aghora.session` = JSON `{accessToken, refreshToken}`. Use `require('playwright')` with `NODE_PATH=/opt/node22/lib/node_modules` if the worktree's is missing. Save to `/tmp/shots/pass02-<x>/`. **Look at each screenshot** and iterate until it meets the design bar; for site screens also shoot the Hindi version.
- Print pages: screenshot the print preview (`page.emulateMedia({ media: 'print' })`) and save a PDF with `page.pdf()` for each document type into the same folder.
- Tests: every new endpoint gets role tests (incl. supervisor money stripping and project scoping), validation/negative paths, and posting/balance assertions where money moves; web tests for new forms' logic. Shared maths in `packages/shared` with unit tests.
- Finish with all green in your worktree, and quote the lines in your report: `pnpm typecheck`, `pnpm lint` (after contracts-1), `pnpm -r test` (with your TEST_DATABASE_URL), `pnpm build`.
- Commit messages end with:
  ```
  Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
  Claude-Session: https://claude.ai/code/session_01P8qN5B3kmkjT29YeuRi3zq
  ```
- No subagents. Your final message is your report: branch, commit list, migrations (generated and hand-written), new accounts (code, system_key, purpose), new settings, endpoints, screens, print documents, imports/exports, escalation sources, test counts (before → after per package), lint/typecheck/build output lines, screenshot dir, accounting decisions for the CA, decisions for the owner, known gaps, and any contract request you made of D.

## Module coverage this pass (every module is deepened)

| Module | Stream(s) | Main pass-2 work |
|---|---|---|
| M1 Quotations | C | add-on library, spec overrides, estimate/margin gate, expiry, public share link |
| M2 Sales & booking | C | lead import/merge, assignment, visits calendar, hold expiry, batch demands + letters + interest, receipts/statement, cancellation & refund, settlement, unit grid & price lists, partner portal, commission payouts |
| M3 JV land | C | tranche prerequisites with auto-drafted voucher, approval expiry, landowner share, partner infusions, prints |
| M4 Finance & GST | D (+ A retention/advances postings, C refunds) | P&L, BS, project P&L, cash flow, payables ageing, registers, opening balances, year-end working, CN/DN, voucher print & categories, ITC hold enforced, GSTR-1 JSON, 3B, Rule 42/43, TDS master/register/challans/26Q, bank reco print |
| M5 Vendors | B | duplicate GSTIN/PAN, re-verification, RFQ & comparative statement, rate history, scorecard, imports |
| M6 PO & GRN | B (+ D debit notes) | PO amendment, dispatch, indent stock view, reorder per project, weighment, GRN & rejection prints, offline GRN |
| M7 Stock, wastage, assets | B | stock-period lock, tagged issue slips + returns, excess vs norms, negative-stock override, wastage threshold, stock card/summary, opening stock, QR tags, maintenance, hire-in, utilisation |
| M8 Contractors | A | advances per WO, final bill & edge cases, WO close rules, variations, retention release, QA gate on billing, labour-only manpower billing, MB from DPR + test check, registers & prints |
| M9 Labour | A | check-in/out, selfie, contractor labour count, site imprest, muster roll & wage prints, roster import, offline + Hindi |
| M10 DPR | A | structured equipment, alignment with tools and tagged issues, BOQ schedule & progress vs plan, S-curve, DPR & weekly report prints, escalations, offline + Hindi |
| M11 Quality & DLP | B | failed-QA escalation, rework assignment, per-contractor DLP, warranty alerts & claims, prints & reports, template versioning, offline + Hindi |
| M12 DMS & alerts | D (+ every stream's escalation sources) | project documents view, ticket detail & override, notification preferences & digest, audit viewer, global search |
| M13 Dashboards | D (+ every stream's summary fields) | design #2 (project control), supervisor site home, accountant view, analytics additions |

Merge wiring to leave for the merge (do not try across branches): DPR materials prefill from B's `/api/stock/issues` (A fetches it tolerantly), DPR equipment rows ↔ B's hire-in records, debit notes ↔ B's GRN rejections (D fetches tolerantly), B's handover form ↔ C's `/api/bookings/handover-ready`, design #2 % complete server-side from A's tasks.
