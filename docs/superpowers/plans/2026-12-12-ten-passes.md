# Ten full passes: Aghora ERP (from 12 Dec 2026)

Owner's ask (12 Dec 2026): 10 passes. Each pass is a full, large capability build across the product (not a one-feature change), verified by running it, with no unverified claims. Each pass also rebuilds the dashboard after studying 10 real dashboard designs found on the internet (100 in total), citing only sources actually opened.

Source of scope: the master prompt (13 modules) and spec docs/superpowers/specs/2026-12-11-aghora-erp-design.md. Release 1 already covers accounts, vouchers, approvals, GST bills/invoices, labour attendance/wages/kharchi, reports, SSO, the new design.

## Correction (owner, 12 Dec 2026)
One pass = the WHOLE ERP. Every pass builds or deepens all 13 master-prompt modules; splitting one module per pass was wrong. Every dashboard design is kept and selectable in Settings.

## Pass 1 (baseline of all 13 modules)
Done first: vendors + verification, items, indents, POs, GRN, site stock, 3-way match (M5, M6).
Then four parallel streams:
- A: contractors, rate cards, work orders, measurement book, RA bills (M8); DPR + sub-contractor daily alignment (M10); attendance task linking + photo (M9).
- B: stock reconciliation, physical audits, wastage with photo + contractor recovery, transfers, site asset/tool tracker (M7); QA checklists gating billing, snags, handover certificate, warranty register, DLP tickets gating retention (M11).
- C: three-tier quotation engine (M1); leads, follow-ups, dual-path booking, payment schedules, receivables aging, channel partner commission (M2); JV land (M3).
- D: GSTR-2B import/reconciliation, bank reconciliation, GST on advances (M4); DMS with expiry, escalation matrix, notification centre (M12); executive analytics (M13); selectable dashboard designs in Settings + design #1 from pass-01 research.

## Passes 2-10
Each pass deepens every module (gaps from the previous pass's review, missing master-prompt details, workflow polish, reports) and adds dashboard design #N from 10 newly researched designs.

## Each pass (definition of done)
1. Dashboard research: 10 real dashboard designs on the theme, each with its URL actually opened, what it does well, and what we take. Saved to docs/research/dashboards/pass-NN.md. No invented sources.
2. Design note for the capability (data model, workflow, roles, accounting postings) checked against the master prompt and spec.
3. Build: API + DB migration + web screens in the established design system, phone-usable where site staff use it.
4. Tests for the new behaviour; full suite and typecheck green; real-browser screenshots checked.
5. Dashboard rebuilt with the new module's widgets and the research applied.
6. Independent review; fixes.
7. Deploy to erp.urjaai.in with post-deploy checks; report with evidence (test counts, screenshots, sources).
