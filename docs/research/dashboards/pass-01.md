# Dashboard research, pass 01: procurement, purchasing and supply-chain dashboards

Method: WebSearch for candidates, then WebFetch of each page below. Every entry is described only from what the fetched page said. Important limit: WebFetch returns text, not images, so these are descriptions of real product dashboards from vendor documentation, not visual inspection. Colour, typography and pixel-level layout claims are therefore not made; where a page does not state layout, that is said.

## The 10 designs

### 1. Infor LN, Procurement dashboard
URL: https://docs.infor.com/lnafnd/10.5/en-us/lnafndolh/c_ba_procurement_dashboard.html
Shows: six panes. Order Information (order count and amount for the quarter with sparklines for current plus five prior quarters; counts of suppliers, items, buyers), Order Amount by Status (bars), Top Suppliers 5 of N (bars plus share-of-total pie), Order Reference (% of amount tied to contract/requisition etc.), Delivery Information (orders delivered, lines undershipped/overshipped/complete, average lead time), On-Time Delivery by order line (early/on time/late bars, switchable between actual vs confirmed, planned, required date).
Does well: (a) a headline number paired with a six-period sparkline; (b) "Top 5 of N" heading tells you how much is hidden; (c) every pane heading opens linked detail reports.
Adopt: a Purchase Orders card with total PO value this month plus a 6-month sparkline, and a "Top 5 vendors of N" list with share-of-total bars.

### 2. Zoho Procurement, Dashboard
URL: https://www.zoho.com/sa/procurement/help/home/dashboard/
Shows: global date-range filter (this/previous year or quarter). Sections in order: Spend Summary (Total vs PO spend vs non-PO spend), Attention Required, Key Procurement Metrics (orders issued, bills processed, new vendors, avg order-to-receive time, order-to-bill compliance %), Payables Summary donut with aging buckets (current, 1-15, 16-30, 31-45, 45+ days), Budget Consumption (allocated, % consumed, progress), Top Spend (vendors/items/accounts), Payment Modes.
Does well: (a) "Attention Required" sits second, above analytics; (b) one date range drives everything; (c) payables aging in fixed buckets; budget as a progress bar.
Adopt: an "Attention required" card near the top listing counts that link to filtered lists (POs awaiting approval, deliveries overdue, bills due), plus a payables aging bar with 0-15/16-30/31-45/45+ buckets for the accountant.

### 3. Oracle PeopleSoft (Insights), Purchasing dashboards
URL: https://docs.oracle.com/en/applications/peoplesoft/financials-and-supply-chain-management/9.2.056/peoplesoft-purchasing/analyzing-purchasing-using-peoplesoft-insights.html
Shows: four dashboards (Procurement Contracts, Purchasing Effectiveness, Purchasing Operations, Supplier Activity Analytics). Purchasing Operations has POs by status, Pending vs Past Due deliveries, PO count by period. Purchasing Effectiveness has Delivery Performance (on time/early/late), Rejections and Supplier Returns (top 5 suppliers), Top 5 suppliers. Each ends with a detail table.
Does well: (a) clicking a bar or segment filters every other chart; (b) charts open full-screen from a hover icon; (c) every dashboard ends in a detail table with a "View" link.
Adopt: clicking a vendor or status segment filters the rest of the dashboard (cross-filter), and every chart block has a detail table or "View all" beneath it.

### 4. Zoho Inventory, Dashboard
URL: https://www.zoho.com/inventory/help/reports/dashboard.html
Shows: Top Selling Items (top 5, with % change vs previous period coloured green/red), Top Stocked Items, Sales by Channel, Sales Order Summary graph (quantity or value toggle), Top Vendors (top 5, % by quantity or value), Receive History (25 latest receives, each linking to receive and vendor), Pending Actions (counts: To Be Received, Receive in Progress, Unconfirmed Items, Transfer in Progress, each linking to a list), Recent Activities (latest 100).
Does well: (a) Pending Actions is a grouped checklist of counts by workflow state; (b) period-over-period delta with colour; (c) Receive History is a live feed of goods received.
Adopt: a "Recent deliveries (GRN)" feed with vendor, site, and quantity, linking to the GRN, and a "Pending actions" block: To Be Received, Partially Received, Awaiting Approval.

### 5. Oracle E-Business Suite, Procurement Command Center
URL: https://docs.oracle.com/cd/E26401_01/doc.122/e48931/T446883T674169.htm
Shows (first 100k characters read; Item Analysis and later content not read): nine dashboards. Pattern per dashboard is summary bars of metrics on top, then charts, then results tables with row-level actions. Orders dashboard: Orders to Watch, Overdue Shipments, Shipments Due (next 15 days), Overdue Deliverables, Invoices on Hold; Performance tab with on-time delivery, quality, price compliance; stacked bar of order amount by status. Agreement Utilization shows amount agreed vs amount released. Sidebar refinements filter by value.
Does well: (a) overdue and due-in-15-days given as explicit metrics; (b) metrics grouped into Summary and Performance tabs; (c) dual-measure bar for committed vs used.
Adopt: a "Deliveries due in next 15 days / Overdue" pair of tiles, and committed-vs-received bar (PO value vs value received) per vendor.

### 6. Microsoft Dynamics 365 Supply Chain Management, Supply risk assessment workspace
URL: https://learn.microsoft.com/en-us/dynamics365/supply-chain/procurement/supply-risk-assessment-workspace
Shows: three tabs (Overview, Performance, Risk). Overview has Key insights as four metric tiles (Late confirmed, Not on time, Not in full, Single sourced), then Details and impact with one tile per product or vendor that missed on-time in-full (OTIF), each showing ordered vs delivered quantity and the number of lines behind it. Selecting a tile lists the underlying order lines.
Does well: (a) OTIF split into "on time" and "in full" separately; (b) exception tiles list only problem vendors/items; (c) each tile shows its sample size.
Adopt: a "Vendors not OTIF" exception list: vendor, ordered vs delivered qty, number of lines, click to see the PO lines.

### 7. Zoho Creator, Procurement app dashboards (procurement and vendor)
URLs: https://help.zoho.com/portal/en/kb/creator/procurement/understanding-dashboards/articles/procurement-dashboard and https://help.zoho.com/portal/en/kb/creator/procurement/understanding-dashboards/articles/vendor-dashboard
Shows: Procurement dashboard has five clickable KPI cards by purchase-request stage (Pending, Ongoing, Moved to Purchase, Completed, Total), a monthly expense chart, orders by New/Ongoing/Confirmed, counts of projects/vendors/products, recent requests. Vendor dashboard has monthly orders scorecard (total/ongoing/delivered) with month dropdown, daily revenue chart, products list, 5 most recent POs, and totals for amount received and remaining due.
Does well: (a) stage-card strip acts as pipeline filter; (b) dashboard is project-aware (requests are per project); (c) role-specific dashboards (procurement vs vendor).
Adopt: a request-to-PO pipeline strip of clickable stage cards (Requested, Quoted, Ordered, Part received, Closed) with counts, each opening the filtered list.

### 8. Procore, Commitments tool (purchase orders and subcontracts)
URL: https://support.procore.com/products/online/user-guide/project-level/commitments/tutorials/about-the-commitments-tool
Shows: a table of commitments (POs and subcontracts) per project with grand totals for all currency/number columns, clickable status bubble that changes status from a drop-down, search, filters, group-by on column values, pin/show/hide/resize columns, row-height setting, CSV/PDF export, expandable rows for change orders. This is a list view, not a dashboard.
Does well: (a) totals row for money columns; (b) inline status change; (c) grouping by any column.
Adopt: grand-total footer row on PO and GRN tables, and group-by-site / group-by-vendor on the PO list.

### 9. Odoo, Purchase dashboard and Purchase Analysis
URLs: https://www.odoo.com/documentation/19.0/applications/inventory_and_mrp/purchase/advanced/purchase_dashboard.html and https://www.odoo.com/documentation/17.0/applications/inventory_and_mrp/purchase/advanced/analyze.html
Shows: dashboard page only names KPIs: total purchase amount, average purchase amount, number of POs, average time to receive, % of quantity received on time (used to rank vendors); access restricted by user group. Analysis report: bar graph and pivot, measures (Qty Ordered, Qty Received, Qty to be Billed, Days to Confirm, Days to Receive, Untaxed Total), previous-period comparison, group by vendor or product.
Does well: (a) ordered / received / to-be-billed as three separate measures; (b) "days to receive" as vendor metric; (c) comparison to previous period.
Adopt: show Ordered vs Received vs Billed quantities per PO (three-part progress bar), and "avg days to deliver" on the vendor card. Note: the docs page gave no widget or layout detail.

### 10. Infor M3 Analytics, Warehouse Management dashboard
URL: https://docs.infor.com/m3analytics/12.0.0/en-us/maug_fashion/mtp1518704191111.html
Shows: four KPIs (Sold, Purchased, Manufactured, Scrapped), each switchable between value, quantity or weight, one trend chart per KPI, reports Sold vs Forecasted, Global Stock Turnover by Period, Stock Level Details; filters Facility, Warehouse, Item, Measure Type. Layout not described. Same vendor as #1 but a different product line.
Does well: (a) one measure-type switch changes all KPIs; (b) KPI paired with its own trend; (c) filter by facility/warehouse.
Adopt: a site selector (filter by site) at the top of the stock and delivery widgets, and a value/quantity toggle.

## Synthesis for this pass (ranked, with sources)

1. "Attention required" block at the top: overdue deliveries, POs awaiting approval, bills due, low stock, each a count linking to a pre-filtered list. (Sources 2, 4, 5)
2. Procurement pipeline strip of clickable stage cards: Requested, Ordered, Part received, Received, Closed, with counts and values. (7, 4)
3. Vendor performance card: on-time %, in-full %, average days to deliver, with a "Vendors not on time/in full" exception list showing ordered vs delivered quantity. Top 5 of N vendors by spend with share bars. Data: vendors, POs, GRN. (1, 6, 9, 3)
4. Deliveries/GRN: "due in next 15 days" and "overdue" tiles plus a recent-receipts feed (vendor, site, qty) linking to the GRN. (5, 4)
5. PO value tile with 6-month sparkline and previous-period delta; PO status bar by status. (1, 4, 9)
6. Site stock widget: filter by site, low-stock list, value/quantity toggle. (10, 4)
7. Cross-filtering and detail tables: clicking a vendor, site, or status filters the dashboard; each block has "View all"; tables get totals footers. (3, 8)
8. Role-aware view: owner sees spend and vendor performance, accountant sees payables aging (0-15, 16-30, 31-45, 45+) and bills vs PO, site supervisor sees pending receipts only. (2, 7)

## Appendix: failures and limits
- https://apps.odoo.com/apps/modules/18.0/openc_purchase_dashboard: fetch failed (client_error). Not used.
- https://odoo.com/app/purchase: blocked (robots.txt unreachable). Not used.
- https://www.netsuite.com/portal/resource/articles/erp/procurement-dashboard.shtml: fetched, but text describes dashboard types and KPIs only, no visible layout; excluded from the 10.
- https://learn.microsoft.com/en-us/dynamics365/supply-chain/procurement/purchase-order-mobile-workspace: fetched; describes approval navigation, not a dashboard; excluded.
- https://www.coupa.com/products/source-to-contract/supplier-risk-performance/: fetched; only a "High Risk Supplier" image label, no dashboard detail; excluded.
- https://docs.frappe.io/erpnext/erpnext-dashboards and /buying_reports: fetched but content truncated before dashboard detail; excluded.
- https://www.zoho.com/en-in/erp/help/dashboard/overview-dashboard.html: fetched, partial (first 100k chars); excluded to avoid a third Zoho entry.
- Limits: text only (no screenshots seen); all entries are enterprise docs rather than polished design galleries (no Dribbble/Behance/Mobbin pages fetched); Oracle EBS page was read only up to character 100000 of 116383; #5 and #3 are both Oracle products, and #1 and #10 are both Infor product lines, counted as distinct products; Zoho Procurement, Zoho Inventory and Zoho Creator likewise.
