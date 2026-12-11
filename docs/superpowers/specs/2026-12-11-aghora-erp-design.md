# Aghora Buildcon ERP: Design

Date: 11 Dec 2026 · Status: DRAFT for Gaggan's approval · Source brief: `Agora_Buildcon_Crm_Erp_Project_Prompt.md` (13 modules)

Marking: **[G]** = decided by Gaggan. **[C]** = Claude's call, open to correction.

## 1. Intent

Aghora Buildcon needs one system where every site event (delivery, wastage, labour attendance, measurement, daily progress) lands directly in bills, vouchers, GST and project cost, with maker-checker approvals and an audit trail. Today this lives in Excel costing sheets and RFQ PDFs. The goal is to know, for each project, true cost vs quote at any moment, and to stop money leaking through unverified bills, wastage and unbilled labour.

## 2. Users and roles

| Role | Device | Does |
|---|---|---|
| Owner (Gaggan) | Web + Android | Final approvals: payments, budgets, rate overrides, settings |
| Manager | Web + Android | Approves POs, GRNs, MBs, wastage, QA, DPR; verifies vouchers. Cannot release payments |
| Accountant | Web | Drafts vouchers, bills, GST work, GSTR-2B matching, reports |
| Site Supervisor | Android | Attendance, GRN, DPR, wastage, tool custody, QA photos. No financial totals |
| Channel Partner | Web portal (phase 6) | Submit leads, see own commission |

Year one: about 3–10 users **[C, unconfirmed]**. Approval thresholds (e.g. POs above ₹X need Owner) are settings, not code **[C]**.

## 3. Goals, non-goals, anti-goals

**Goals**
- Full double-entry accounting for one company: ledgers, GST, TDS, P&L, balance sheet, project-wise P&L **[G]**.
- Turnkey construction line usable first (Ruchika house is live) **[C]**; own-development line (JV land, unit sales, channel partners) added later on the same base **[G both lines]**.
- Android app for site staff that works offline **[G Android]**.
- Self-hosted on Gaggan's VPS **[G]**.

**Non-goals (for now)** **[C]**
- Direct GST portal filing via a GSP/API. System produces GSTR-1 JSON and GSTR-3B figures; filing is done on the portal.
- Payroll for salaried staff, e-invoicing/e-way bill APIs, iOS app, multi-company.
- BIM/IFC integration (design tools stay separate; quantities can be imported as CSV later).

**Anti-goals (failure even if it "works")**
- Books that don't tie to the rupee, or that a CA can't audit (trial balance must always balance; every entry traceable to a source document).
- Site app too slow or fiddly for a supervisor with one hand and weak signal, so data stops being entered.
- Any record silently edited or deleted after approval.

## 4. Constraints

- One legal entity, one GSTIN, one set of books; business lines differ only by **project type** (`turnkey` / `development`) **[G]**.
- Indian FY (Apr–Mar), INR, sequential voucher numbering per FY per type, period locking after close.
- **GST differs by line (confirm with CA):** turnkey house construction is a works contract (typically 18% with full ITC); residential unit sales by a developer typically pay 1%/5% **without** ITC. On one GSTIN this means ITC must be tagged by project and common ITC reversed proportionally (Rules 42/43). The data model must carry project on every purchase line from day one. *(Inference from current GST rules; Gaggan's CA must confirm rates and treatment.)*
- TDS on contractor payments (sec 194C) and others, configurable by section and rate.
- Site connectivity is poor: GRN, attendance, DPR, wastage, QA photos must capture offline and sync later with device time + GPS, server time on receipt.
- Languages: Hindi + English in the Android app; English web **[C, unconfirmed]**.
- Tiers are **Essential / Smart / Premium** (not Budget/Premium/Platinum) **[G, from costing work]**.
- Wording: say "civil labour contract", never "theka".

## 5. Approaches considered

| | Approach | Trade-off | Outcome |
|---|---|---|---|
| A | ERPNext v16 + India Compliance + custom construction modules + custom Android | Accounting/GST already proven; fastest. Locked into ERPNext's model and UI | Recommended by Claude, **not chosen** |
| B | Fully custom (TypeScript, PostgreSQL, web, React Native) | Total control of every screen and workflow; accounting/GST written from zero, slower, must be correct to the rupee | **Chosen by Gaggan [G]** |
| — | Odoo Community | Indian accounting needs paid edition | Dropped |
| — | Tally for books, ERP for operations | Less to build, but Gaggan wants ERP as full accounting | Dropped **[G]** |

Consequence of B: accounting core is the highest-risk part, so it is built first, test-heavy, and checked against a CA-reviewed sample before any real project goes live on it.

## 6. Architecture [C]

```
Android app (React Native/Expo, SQLite, offline outbox)  ─┐
Web app (React + Vite, TanStack Query/Router, Tailwind)   ─┼─ HTTPS ─ Caddy ─ API (Fastify, TypeScript)
                                                           │                   ├─ PostgreSQL 17 (all data)
                                                           │                   ├─ Redis + BullMQ (jobs, alerts, escalations, PDFs)
                                                           │                   └─ File storage (VPS disk behind S3-style interface)
```

- **Monorepo** (pnpm + Turborepo): `apps/api`, `apps/web`, `apps/mobile`, `packages/shared` (types, Zod schemas, GST/money maths shared by all three); Drizzle schema + migrations live in `apps/api/src/db`. Fastify chosen over NestJS for less ceremony and faster delivery [C].
- **Deploy:** Docker Compose on the VPS; Caddy for automatic TLS; nightly encrypted `pg_dump` + files copied off the VPS; restore tested monthly.
- **PDFs** (quotes, POs, vouchers, RA bills, invoices, certificates): HTML templates rendered server-side with headless Chromium.
- **Auth:** email/phone + password (argon2), short-lived access token + refresh token, per-device sessions revocable by Owner, TOTP 2FA for Owner and Accountant.
- **Money:** stored as integer paise (`bigint`); quantities as `numeric(14,3)`. GST rounding rules in `packages/shared`, one implementation.
- **IDs:** UUIDv7 generated client-side, so offline records keep their identity through sync.

## 7. Core design rules

1. **Single posting engine.** No module writes journal lines directly. Every financial event (purchase bill, RA bill, client invoice, voucher, wastage write-off) calls one posting service that creates a balanced journal entry (debits = credits, enforced by DB constraint/trigger) linked to its source document.
2. **Approval state machine** shared by all approvable documents: `draft → submitted → verified → approved → posted`, with `rejected` back to draft. Who can move which step is RBAC + threshold config. Posting happens only at the final step.
3. **No hard deletes** on financial, stock or approved records. Corrections are reversals, credit/debit notes or adjustment entries. Closed periods are locked.
4. **Audit log** (append-only table): user, role, action, before/after JSON, time, IP/device, GPS where present.
5. **Project on everything.** Every cost line, stock movement, attendance and journal line carries `project_id` (and optional BOQ/task), so project P&L and ITC split by project type fall out naturally.
6. **Site stock per project, no warehouse:** `opening + GRN − consumption − wastage ± transfers = closing`. Negative stock blocked unless Manager overrides (logged).
7. **Validation:** GSTIN/PAN format, duplicate vendor invoice number per vendor per FY, vouchers blocked without supporting document, unverified vendors can't get approved POs.
8. **Offline sync:** mobile writes to local SQLite and an outbox; sync pushes records idempotently (UUID), server validates and returns accepted/rejected with reason; mobile pulls reference data (projects, vendors, open POs, labour, BOQ tasks) for assigned projects only. Field records are create-only from mobile; edits after submit go through web approval. Geofence check runs on device and is re-checked on server.

## 8. Modules and phases [C order, G scope]

Each phase ends with something used on a real project.

| Phase | Scope | Done when |
|---|---|---|
| **0. Foundation** | Repo, CI, VPS deploy, backups, auth, RBAC, audit log, settings, projects (with type), parties (clients/vendors/contractors), documents (DMS), in-app alerts | Gaggan logs in on his VPS, creates a project, invites a user with a role |
| **1. Accounting core** | Chart of accounts (construction template), vouchers (payment/receipt/contra/journal) with 3-step maker-checker, purchase bills and client tax invoices with GST (CGST/SGST/IGST), credit/debit notes, TDS, retention, bank/cash books, day book, ledgers, trial balance, P&L, balance sheet, project P&L, GST summary + GSTR-1 JSON, period close | A CA-reviewed sample month (incl. Ruchika transactions) produces correct TB, P&L and GST figures |
| **2. Procurement + site stock + Android v1** | Vendor onboarding with physical verification, product/tool mapping and rates, indent → PO → approval → PDF to vendor, **GRN on Android (offline, photo, challan)**, 3-way match PO/GRN/bill, site stock ledger, consumption, wastage with photo, site asset/tool tracker, GSTR-2B import and matching with GST hold on mismatched bills | Ruchika materials ordered, received on phone, billed and paid through the system |
| **3. Contractors, labour, DPR** | Contractor types (sq-ft rate / labour-only), rate cards, work orders, digital MB (L×B×H, deductions, photos), RA bills auto-built from verified MBs (retention, advance recovery, TDS, GST, wastage deductions), geo-fenced labour attendance on Android with task tag, kharchi/petty cash ledger, DPR, daily contractor output vs material norms | A full week of Ruchika site work reconciles: attendance → cost, MB → RA bill → voucher |
| **4. Sales + quotations (turnkey)** | Leads, site visits, 3-tier quotation engine (Essential/Smart/Premium spec matrices + rate per sq ft + BOQ add-ons, GST, PDF comparison, versions, discount approval), client contract with milestone payment schedule, demand letters, receipts, receivables ageing | Next client quoted and booked from the system |
| **5. Quality, handover, control** | Stage QA checklists that block milestone/RA billing on fail, snag list, handover certificate, warranty register, DLP with retention release gate, escalation matrix with SLA timers, dashboards (cash, project margin, wastage %, ITC at risk, site ops) | Owner dashboard shows live margin per project; failed QA blocks a bill |
| **6. Development line** | JV land due-diligence checklist with document-gated dual sign-off, tranche engine linked to checklist, unit inventory and reservation with expiry, EOI/token, allotment letter, agreement, construction-linked demand schedule, channel partners with KYC and 1% commission ledger, partner portal, GST treatment for development projects | First JV/development project run end to end |

Existing data to seed from: costing models v4/v7 (rates, specs per tier), RFQ trade list (vendor categories), Ruchika house quantities CSV (BOQ).

## 9. Left to the builder

Folder layout inside each app, component library, exact table names, test framework (must include property tests for the posting engine and GST maths), CI provider, logging/monitoring tool, Android build pipeline (EAS or local Gradle), report layouts.

## 10. Answers and calls after reviewer check

**From Gaggan [G], 11 Dec 2026**
- Aghora Buildcon is a **new partnership firm**. No existing books: system starts the books from the firm's first transaction, no opening-balance import beyond partners' capital and any bank balance.
- Chart of accounts must carry partnership items: partners' capital and current accounts, profit-sharing ratio, interest on capital and partner remuneration (sec 40(b) limits) at year end.
- Labour is **both direct and through contractors, decided per segment/trade**. So the system needs a direct-labour wage register (attendance → wages → kharchi/cash payout) *and* contractor billing, chosen per work package.
- **Must be usable next week** (target: Fri 18 Dec 2026). See section 11.

**Claude's calls [C]** (correct any)
- ITC is tagged by project from Phase 1; the Rule 42/43 reversal report is added before the first development project starts.
- GST filing frequency (monthly / quarterly QRMP) is a setting. E-invoicing deferred until turnover nears ₹5 Cr; invoice data kept in a shape that can take an IRN later.
- Materials received at site are held as site stock and charged to project cost on consumption. Revenue on turnkey work is recognised when the milestone invoice is raised. **CA to confirm both.**
- Bank reconciliation (CSV statement import + matching) is in Phase 1. The system **records** payments; it does not move money or call bank APIs.
- Ruchika house is the pilot project (stage not yet known).
- Before real GST returns are filed from the system, a CA reviews one sample month. Until then GST figures are for working, not filing.

## 11. Release 1: usable by 18 Dec 2026 [C]

A full custom ERP cannot be done in a week. What can be live on the VPS by 18 Dec, on a base that the later phases extend without rework:

- Login, roles (Owner, Manager, Accountant, Supervisor), audit log, per-user approval rights.
- Projects (type turnkey/development), parties (clients, vendors, contractors, labour), partners.
- Double-entry posting engine + construction/partnership chart of accounts.
- Vouchers (payment, receipt, contra, journal) with draft → verified → approved flow and attached bill photo/PDF.
- Purchase bills and client invoices with CGST/SGST/IGST and TDS, every line tagged to a project.
- Direct labour: daily attendance per project, wage calculation, kharchi/cash payouts.
- Contractor payments recorded against a project (full MB/RA bills come in Phase 3).
- Reports: day book, party ledger, cash/bank book, trial balance, project cost summary, GST summary.
- **Android:** the web app is mobile-friendly and installable on Android phones (PWA) from day one, so site staff can enter attendance and bills. The native offline Android app follows in Phase 2.
- Deployed with Docker on the VPS, HTTPS, nightly off-server backup.

Not in Release 1: quotations, POs/GRN/stock, MB/RA bills, DPR, QA, dashboards, development-line modules, GSTR-1 JSON, bank reconciliation. Phases 1–6 above continue after it, re-ordered around what Release 1 already covers.

Needed from Gaggan to deploy: VPS provider, OS, RAM, and a domain/subdomain to point at it.
