# Fix proof, Dec 9 2026

Screenshots from local dev (CRM 3100, WMS 3000, Projects 3400, Pulse 3500), signed in as Maya Chen in Northwind Robotics.

| Item | What the screenshot shows | Files |
|---|---|---|
| KS-17 | Bulk Delete asks "Delete 1 contact?" first; Cancel keeps every row (57 before, 57 after). | ks17-bulk-delete-asks-first.png, ks17-cancel-keeps-rows.png |
| F-08 | Gripwell won deal: chip reads "1 program · 0 kits this month"; Programs tab shows built and today, no program revenue. | f08-deal-chip-kits-not-dollars.png, f08-programs-tab-no-revenue.png |
| F-10 | Pulse Home says 2 programs are losing money or at risk; Programs "Need a look" is 2 (GLOVE, MAHCO). Same rule on both. | f10-1-pulse-home-program-count.png, f10-2-pulse-programs-same-count.png |
| F-27 | Log work: J-1041 (units fed from Projects builds) has no Scrap, Rework or Overtime cells; J-1022 next to it still has them. | f27-fed-job-hides-scrap-rework-overtime.png |
| F-42 | Location detail shows "Aisle / rack" only; Mezzanine, ABC code and Print & apply sit under a closed "More attributes (3)", and a location with none set shows no section. | f42-pack-more-attributes-open.png, f42-recv-closed.png |
| F-44 | Deal won recipe on; deal moved to Won with no Projects page open; project BFDA started 7.1 s later (first compile), BFDA2 3.3 s later (warm). Projects log shows the CRM wake: POST /api/v1/integrations/events 200. | f44-1-deal-won-recipe-on.png, f44-2-deal-before-won.png, f44-3-deal-won-project-started.png, f44-4-project-in-projects.png |
| F-29 | Won deal with no WMS client shows "Won, no WMS client yet · Add client"; the link opens WMS New client started from CRM account Bluestone Foods; after Create client the deal shows "WMS client BLUEST". | f29-1-won-deal-offers-wms-client.png, f29-2-wms-new-client-prefilled.png, f29-3-deal-shows-linked-wms-client.png |
| Order import Ship To | Template Notes now say which Ship To columns an order's first row needs; a TO2014-style upload with Ship To Company and no Ship To Name imports 2 of 2 (name falls back to the company). | order-import-1-template-notes.png, order-import-2-b2b-row-without-name-succeeds.png |
| Edit order dates | Order stored as bare dates 2026-12-08 / 2026-12-11 (like TO2014), browser in Central time: overview 12/8 and 12/11, Edit order now 2026/12/08 00:00 and 2026/12/11 00:00 instead of 12/07 18:00 and 12/10 18:00. | order-dates-1-overview.png, order-dates-2-edit-same-day.png |
| #15 Build kits target | Typing "FG" in the target location picker lists the 2-letter FG location first (exact match ranks above codes that only contain FG); the build goes into FG. | 15-1-build-kits-target-finds-FG.png, 15-2-summary-target-FG.png, 15-3-built-into-FG.png |
| #16 Order type import | Template has an Order Type column (Notes: B2B, D2C or an order type name; blank = D2C). Rows with "B2B" and "B2B Order" import as B2B Order; a blank row stays D2C. | 16-1-imported-order-is-B2B.png |
| #12 Print kit label | WO000096 (2 kits into FG, lot L1209FG): Receipts tab has a Kit label button per receipt and More has Print kit label. The printed label reads HRB-KIT-GIFT, Lot L1209FG, WO WO000096, Qty 2. | 12-1-receipts-tab-kit-label.png, 12-2-kit-label-from-receipt.png, 12-3-more-menu-print-kit-label.png, 12-4-kit-label-WO000096.pdf |
| #13 Source column | Job type "Work Order Picking" set to the "DUDE fewest lots" algorithm: after Picking/job operations the Source column reads "Allocated DUDE fewest lots" (was always "Allocated FEFO"). | 13-0-WO000095-open-before.png, 13-1-components-allocated-by-job-type-algorithm.png |
| #13 Actual start | Same WO with Actual start 12/09 03:51 PM: Cancel picking returns it to Open with no job and Actual start None. | 13-1-components-allocated-by-job-type-algorithm.png, 13-2-cancel-picking-clears-actual-start.png |
| #2 Quick-add WO | Local program TEES: "build 12 L +TEES WO1462 tomorrow" shows a WO1462 chip, and the saved build TEES-102 is titled "Tee bundle L · WO1462 · Dec 10". Fixed in #108; no code change here, local data only. | 2-1-quick-add-build-with-WO1462.png, 2-2-build-title-keeps-WO1462.png |
