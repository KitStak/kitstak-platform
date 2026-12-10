# M13 reports-analytics — shared change requests

Recorded by foundation pass 1 from `docs/progress/reports-analytics.md` ("request file write was blocked by the harness").

## REQ-1 — Export grid keys for the serial history tabs

- **File:** `src/server/exports/grid-keys.ts`, `src/server/exports/providers.ts`.
- **Change:** register `report-serial-shipments` and `report-serial-receipts` (Serial Number Report tabs).
- **Status:** DONE (pass 1): both keys registered (listPath `/api/reports/serial-numbers/shipment-history` / `receiving-history`, permission `reports.serial_number_tracking_report.view`) with providers `providers/report-serial-{shipments,receipts}.ts` re-exporting M13's `serialShipmentsExport` / `serialReceiptsExport`. Verified: `POST /api/exports { gridKey: "report-serial-shipments" }` → 202 queued.

## REQ-2 — Hide analytics nav items while their app is inactive

- **Files:** `src/config/nav-config.ts`, `src/config/nav-access.ts`, `src/app/api/me/route.ts`, shell.
- **Status:** DONE (pass 1): `NavItem.app` (labor items `labor-analytics`, operational items `operational-analytics`); `visibleMenus(menus, granted, activeApps?)` drops items of inactive apps (and the menu when empty). Active app keys come from SSR (`loadShellProps().activeApps`, new `src/server/shell/active-apps.ts`) and are refreshed from `GET /api/me` → `activeApps` (also on `MeResponse`). Direct URLs still reach the pages, which show M13's activation card. Unit tests: `tests/unit/foundation-f4c/nav-apps.test.ts`. The dev DB had an empty `apps` table (so every app looked inactive); `npm run db:fixtures` now inserts missing app catalog rows with the demo-seed activation (analytics apps active), never touching existing rows.

## REQ-3 — M14 Apps page toggles for the gate e2e

- **Status:** DONE (pass 1) for the shared part: the Apps page (M14) already activates / deactivates through `PATCH /api/apps/[key]`. For the nav to update without a reload, M14 must also invalidate `["me"]` after a toggle — requested in `docs/requests/admin-settings.md` "Round 2 requests".

## Foundation notes (pass 1) — for M13

- Still failing in M13's own test: `tests/unit/reports-analytics/reports.test.ts:42` expects `fromValue` not to be sortable on `CHANGE_LOG_DEF`, but the def now makes it sortable. Align the def or the test.
- **Foundation pass 2 (2026-11-09):** REQ-1/2 re-verified DONE. REQ-3 remains with M14 (admin-settings). Note for M13: `tests/unit/reports-analytics/reports.test.ts` ("Action column is never exported") fails: export columns include `fromValue`.
- **Foundation pass 2 (2026-11-09):** REQ-3 shared part DONE (pass 2): `["me"]` now refreshes automatically whenever an `apps` query is invalidated (see admin-settings REQ-F1). Still for M13: `tests/unit/reports-analytics/reports.test.ts:42` (`fromValue` sortable on `CHANGE_LOG_DEF`) fails; align the def or the test.

## Round 2 requests

- **RA-R2-1 (for fulfillment-jobs / orders-outbound): write the job-creation change set Logiwa logs on the order.** Logiwa's order Change Log (references/logiwa-live/outbound.md #22) records, newest first, allocated quantity per line, status, **job code and job type** when a job is created. KitStaks writes `shipment_order.status` and `shipment_order.jobId` only. Please also write `change_log` rows for `jobType` (field_label "Job Type") on the order and `allocatedQuantity` (field_label "Allocated Qty", message `"<SKU> -> Allocated Qty is modified. 0 --> N"`) on each `order_line`, in the same transaction as the allocation. M13's Change Log already presents line rows as `Allocated Qty · <SKU>` and humanizes the message; no M13 change is needed.
- **RA-R2-2 (for fulfillment-jobs, owner of `/tasks/*` grids): one "All task types" Task Details list.** Labor-analytics KPIs that span every task type (Tasks completed, Average task time, Measured hours, per-associate drilldowns) can only link to `/tasks/order-operations`, which by design excludes Count and Replenishment (`TASK_TYPES_BY_KIND`). The tile total therefore can't be reproduced by one grid. Please add `/tasks/all` (or `f.kind=all` on the existing grid) listing every task type with the same `f.status`, `f.finishedAt`, `f.taskType`, `f.executedBy`, `f.warehouse` filters. M13 will then point the all-type tiles at it. Until then, per-type bars route to their own tab (`typeHref`) and all-type tiles show the per-tab split in their hint ("Order ops 1,210 · Count 15 · Replenishment 9").
- **RA-R2-3 (foundation / ledger owner): store the bucket balance on each `inventory_transactions` row.** The critic asks for Qty Before / Qty After beside Qty Change in Transaction History. The ledger stores only `uom_qty` / `pack_qty`. Please add `from_qty_before`, `from_qty_after`, `to_qty_before`, `to_qty_after` (nullable integers), written by `ledger.*` in the same statement that updates the bucket. Recomputing them with a window over moves (from+to sides, splits, LP nesting) at read time is fragile and slow. M13 will add the four columns to `TRANSACTION_HISTORY_DEF` as soon as they exist.
- **RA-R2-4 (automation / scheduler owner): nightly Inventory Snapshot job.** Snapshot rows are stamped at seed time (≈7:58 PM). Logiwa snapshots daily at ≈00:02 warehouse time. Please register a daily job that runs the snapshot writer at 00:02 in each warehouse's time zone (idempotent per warehouse and day). M13 reads `inventory_snapshots` as is.
- **RA-R2-5 (foundation, `src/server/query/filters.ts`): quick-search default comparator.** Logiwa's quick search defaults to "Equal", with an Equal / Starts With popover. KitStaks report grids default to `qm=sw`. If the shared grid toolbar exposes a default-`qm` prop, M13 will pass `eq` for code-keyed reports (Change Log, Missing Log). Otherwise please add one.
- **RA-R2-4 update (round 3):** the job already exists (`src/server/scheduler/tasks/snapshot.ts`, `inventory-snapshot`, 00:02 warehouse time), so the request is closed. A follow-up for the scheduler owner: make the snapshot time configurable per warehouse (for example `warehouses.snapshot_time`, default `00:02`) instead of the `SNAPSHOT_LOCAL_TIME` constant. Logiwa has no setting for this, so it is a "beat Logiwa" item, not a parity item. The M13 page copy now states "taken automatically each day at 00:02 warehouse time".
- **RA-R3-1 (foundation, `src/server/query/filters.ts` / grid route): grid date filters ignore the viewer's time zone.** `resolveDateRange(..., tzOffsetMinutes)` is always called with 0, so a date-only chip such as "11/09" means the UTC day on every grid. M13 analytics drilldowns now send exact ISO bounds (local midnights in the warehouse zone), so their counts already match. Date-only chips that people pick by hand on grids still use UTC days. Please pass the warehouse (or browser) offset into `applyFilters`.
- **RA-R3-2 (M02 orders-outbound): Shipment History parity re-verify.** Logiwa's Shipment History has 37 columns and 19 filters. `/shipments/history` is owned by M02 and linked from the Report Hub. The critic asks for a column and filter audit against references/logiwa-live.
- **RA-R4-1 (foundation, `src/server/query/grid-query.ts`): flip the quick-search default to Equal app-wide.** M13 now defaults its own ReportGrids to Equal inside `report-grid-page.tsx` (a toolbar wrapper; RA-R2-5 closed for M13). The grammar still treats a missing `qm` as `sw` and the serializer drops `qm=sw`, so other modules' grids still open on Starts With. Please make `eq` the parse default, serialize `qm=sw` explicitly, and keep accepting `qm=eq` URLs. M13's wrapper can then be removed.
- **RA-R4-2 (admin-settings, role seed `src/server/db/seed/access.ts`): Change Log audience.** Warehouse Clerk, Viewer and Client roles hold `reports.change_log.view`. M13 now limits roles without `settings.users.view` to their own changes, server side (list and export) with an on-page note. If the product wants the page hidden entirely for those roles, drop `reports.change_log.view` from their defaults. Excel Export History was always scoped to the viewer's own exports (`b.user_id = auth.user.id`); the page now shows an Exported By column to make that visible.
- **RA-R3-1 update (round 4):** M13 report grids now pass the warehouse zone offset into `compileFilters` (`reportListRoute` / `reportExportProvider` → `ReportQuery.tzOffsetMinutes`). Other modules' grids (`defineRoute` → `grid()`) still compile date chips in UTC, so the foundation request still stands for them.
- **RA-R2-3 update (round 4):** Transaction History now shows signed Action UOM/Pack quantities plus On Hand Before / Change / After, computed by a window (client + warehouse + product, ordered by `seq`) over warehouse-level deltas, where moves count as 0. That is exact at warehouse level. Per-location before/after would still need the stored balances this request asks for.
- **RA-C2-1 (foundation, `src/components/grid/grid-footer.tsx`): hide "Selected: N" on non-selectable grids.** Every M13 ReportGrid passes `selectable={false}`, but the footer always shows `Selected: 0`, a counter that can never change. Please pass `selectable` from `DataGrid` to `GridFooter` and render the `| Selected:` part only when it is true.
- **RA-C2-2 (foundation, `src/components/grid/export-button.tsx`): export toast wording.** `EXPORT_STARTED_MESSAGE` reads "It appears in Transactions when ready" with an "Open transactions" action. On the Transaction History report that reads as the report itself. Please change it to "Preparing the Excel file. It appears in the background tasks tray and in Excel Export History when ready.", keep the tray action (label "Open tasks tray"), and add a second action or link "Excel Export History" → `/reports/export-history`. Counts (`count-lines-page.tsx`) reuse the constant.
- **RA-C2-3 (foundation, `src/components/grid/grid-toolbar.tsx`): applied filter chips collapse at 768 px.** On `/reports/user-performance` at 768 px the default "Period: Last 7 days" chip shrinks to a 2 px bar between Filter and Save view. Chips need `shrink-0` with `max-w-[220px] truncate` on the label, and the chip row needs `flex-wrap` (or `overflow-x-auto`) so an applied chip is always readable.
- **RA-C2-4 (foundation, `src/components/ui/callout.tsx`): the "info" tone uses the brand primary (KitStak red).** `info: border-primary/25 bg-primary-soft text-primary` renders informational notes pink/red, the same tone as errors. Please switch it to the `--info` / `--info-soft` tokens (they exist in `globals.css`). M13 uses a local `InfoNote` (info tokens) until then.
- **RA-C2-5 (foundation, `src/components/grid/data-grid-header.tsx`): header labels truncate/wrap natively.** M13 now renders its own header label (2-line clamp, `title` tooltip, max width = column width − icons) so labels never run under the next column's info icon. A shared fix would help every grid: give the sort `<button>` `min-w-0` and the label `truncate` (or `line-clamp-2`), and make the inner header span `max-w-full`.
- **RA-C2-6 (orders-outbound / fulfillment-jobs): an order-lines grid.** The dashboard's "Order Lines 10 of 65 packed" has no line-level grid to open, so its links open the orders that hold the lines (the linked numbers are order counts and equal the grid totals). A `/orders/lines` grid (order code, SKU, qty, packed qty, status, expected ship date) would let the line count itself drill down.
- **RA-C2-7 (fulfillment-jobs, jobs grid `src/lib/grid-defs/jobs/jobs.ts`): a cancelled-at (or updated-at) date filter.** The dashboard Jobs card's Status tab counts jobs Cancelled today, but the jobs grid has no date field for cancellation, so the "Cancelled" drilldown opens every cancelled job. Please add `cancelledAt` (or `updatedAt`) as a date filter; M13 will add `&f.cancelledAt=date:today` to that link.

### R5-1 (foundation, `src/components/grid/data-grid.tsx`): reserve a gutter for the pinned column chooser

When `hideToolbar` is set, the chooser is an `absolute right-1 top-1` overlay on the scroll container, so whichever header cell sits at the right edge of the viewport runs under it. Examples at 1440 px: Transaction History "Action UOM Quantity", User Performance "Packed Order L...". Padding the last `th` does not help, because the overlap follows horizontal scroll. Requested: render the chooser inside a sticky-right 36 px header cell (with an empty matching body cell), or add `padding-right: 40px` to the sticky `thead` row container, so no label is clipped. Owner: foundation.

### R5-2 (orchestrator): compile gate on the merged tree

In the round-4 crawl, build errors in other modules (pack-screen, count-detail, channel-connections, shipment-plans, locations-page, lp-types-page) replaced report pages with the Next overlay and made `/api/me` return 500. Requested: run `npx tsc --noEmit` and `next build` (or a compile-only check) on the merged tree before each critic crawl.

### R5-3 (shared `src/components/layout` breadcrumbs): add "Analytics" crumbs

`/analytics`, `/analytics/labor` and `/analytics/operational` now exist (M13 landing pages). The breadcrumb on analytics pages should link "Analytics" to `/analytics` and the group crumb to `/analytics/labor` or `/analytics/operational`.

### R6-1 (foundation `src/config/nav-config.ts`): menu entries for the new analysis reports

Add these under Reports › Inventory (owner M13):

- `item({ label: "Inventory Aging Report", href: "/reports/inventory-aging", permission: "inventory.total_inventory.view", owner: "M13", aliases: ["aging", "slow movers"] })`
- `item({ label: "Location Utilization Report", href: "/reports/location-utilization", permission: "settings.locations.view", owner: "M13", aliases: ["capacity", "utilization"] })`

Until then, the Report Hub lists them under an "Inventory Analysis" group (`catalog.ts` `analysisGroup`). That group drops itself once the menu carries the hrefs. The breadcrumb currently falls back to "Report Hub".

### R6-2 (foundation `src/server/exports/grid-keys.ts` + `providers.ts`): register the export keys

Add these grid keys:

- `["report-inventory-aging", "Inventory Aging Report", "/api/reports/inventory-aging", "inventory.total_inventory.view", "M13", "reports"]`
- `["report-location-utilization", "Location Utilization Report", "/api/reports/location-utilization", "settings.locations.view", "M13", "reports"]`

Providers: `reportExportProvider(AGING_DEF, listAging)` and `reportExportProvider(UTILIZATION_DEF, listUtilization)`, from `@/server/repositories/reports-analysis` and `@/lib/grid-defs/reports/analysis`. Wire them through `providers/report-inventory-aging.ts` and `providers/report-location-utilization.ts`. Also add both to `EXPORT_SOURCE_PAGES`; M13 can do that part once the keys exist. Until then, Export As Excel on these two grids has no registered provider.

### R6-3 (foundation schema + scheduler + mailer): scheduled / emailed report subscriptions and shared saved report definitions

Logiwa parity gap. This needs:

- A `report_subscriptions` table: id, user_id, grid_key, query string, cadence (daily/weekly/monthly) plus time and zone, recipients, format, last_run_at, next_run_at, active.
- A scheduler job that runs the existing export provider for the grid with the subscriber's auth scope and emails or stores the file.
- Grid saved views that can be marked "shared with role/everyone".

When these exist, M13 will build the "Schedule" button on ReportGridPage and a Subscriptions tab in the Report Hub.

### R6-4 (scheduler owner): configurable inventory snapshot time

Make the 00:02 snapshot time a warehouse setting (for example `warehouses.snapshot_time`) read by the snapshot job. Once it exists, M13 will show the configured time in the Snapshot helper text.

### R6-5 (foundation DataGrid), repeat of the R5 request: column chooser gutter

The column-settings icon is still an absolute overlay that covers the last visible header (seen on Replenishment and on the new Location Utilization grid). Give it a fixed, non-scrolling gutter column.

### R6-6 (M03 jobs, `src/components/jobs/list-shell.tsx:65`): legacy octal escape

The critic saw a compile error ("Legacy octal escape is not permitted in strict mode") break `/analytics/labor/associate` on first load. M13 now shows a "taking longer than usual · Retry" notice after 12 s instead of an endless skeleton. The root cause still needs fixing in list-shell.

### Round 3 (parity loop, 2026-11-10) requests, under "Round 2 requests"

- **RA-R3-3 (foundation, `src/components/grid/use-grid.ts` + `grid-footer.tsx` + `data-grid.tsx`): a busy state for every grid refetch.** The list query keeps the previous page as placeholder data, and `gridProps.loading` is `list.isPending` only, so after a search, filter, view or page change the old rows and the old "Total: N" stay on screen with no mask. M13's `ReportGridPage` now masks its own grids (dimmed body, 2 px progress bar, `aria-busy`, `data-refreshing`), but every other module's grid still shows stale data. Please (1) pass `refreshing` (already in `gridProps`) into the DataGrid body as a dim + progress bar, and (2) render the footer total as `Total: —` while `isPending` (today it prints `Total: 0` under the skeleton). M13 can drop its local mask once that exists.
- **RA-R3-4 (foundation, repeat of RA-C2-1 / R5-1 / R6-5): `Selected: 0` on non-selectable grids, and the column chooser gutter.** M13 now appends a sticky-right 40 px gutter column (`chooserGutterColumn()` in `report-cells.tsx`) to grids without a row menu, so the floating chooser no longer covers the last visible header or intercepts its sort button. The column shows in the chooser list as a fixed "Column options (fixed)" row. A shared fix (reserve the gutter inside `DataGrid` when `hideToolbar` is set) would remove that row and fix every module's grid. The footer still shows `Selected: 0` when `selectable={false}`.
- **RA-R3-5 (inbound-receiving, `src/lib/grid-defs/receiving/receiving-history.ts`): a "Received by" filter on Receiving History.** `receivedBy` is a sortable column (`USER_NAME(received_by)`) but not in `RECEIPT_GRID_FIELDS`, so a `f.receivedBy=eq:<name>` URL is rejected as an unknown field. Please add `{ field: "receivedBy", label: "Received by", type: "text" }` (the expression already exists in `receipts.ts` EXPRS). Receiving Performance analytics detects the field at build time (`RECEIVING_HAS_USER_FILTER`) and switches its per-associate drilldowns from the User Performance Report to `/receiving/history?…&f.receivedBy=eq:<name>` with no further M13 change.
- **RA-C2-7 still open (fulfillment-jobs):** cancelled jobs carry no `completed_at`, and the jobs grid has no cancelled-at / updated-at filter. The dashboard Jobs "Status" tab therefore now counts open jobs plus jobs completed today only (labelled on the card), so every row opens exactly what it counts. Add `cancelledAt` and M13 will add a "Cancelled today" row with `&f.cancelledAt=date:today`.
- **RA-R3-6 (inbound-receiving, data note):** `purchase_order_lines.uom_quantity` holds the per-pack ratio (Case = 24, Each = 1), not the line's UOM total. M13's PO Receiving now computes PO UOM = ordered × the ratio from `product_pack_types` (stored ratio only as a fallback), so no backfill is needed. If the column is meant to be the ratio, consider renaming it (`units_per_pack`) or documenting it on the schema, because the name reads as a total.

### Round 4 (parity loop, 2026-11-10) requests, under "Round 2 requests"

- **RA-R4-1 (foundation, `src/server/exports/grid-keys.ts` + `src/server/exports/providers.ts`): register the two analysis exports. This is R6-2; M13's side is now done.** The provider files exist and are M13-owned: `src/server/exports/providers/report-inventory-aging.ts` and `report-location-utilization.ts`, both exporting `exportProvider` from `reports-export.ts`. `EXPORT_SOURCE_PAGES` already maps both keys. Only these lines are missing:
  - In `grid-keys.ts`, in the `// M13 — reports` block:
    `["report-inventory-aging", "Inventory Aging Report", "/api/reports/inventory-aging", "inventory.total_inventory.view", "M13", "reports"],`
    `["report-location-utilization", "Location Utilization Report", "/api/reports/location-utilization", "settings.locations.view", "M13", "reports"],`
  - In `providers.ts`:
    `import { exportProvider as reportInventoryAging } from "./providers/report-inventory-aging";`
    `import { exportProvider as reportLocationUtilization } from "./providers/report-location-utilization";`
    plus `["report-inventory-aging", reportInventoryAging], ["report-location-utilization", reportLocationUtilization],` in `PROVIDERS`.
  - Until these land, `ReportGridPage` checks `isGridKey(def.gridKey)`. For an unregistered key the footer shows Export CSV (the current page, client-side) instead of an Export As Excel that returns 400. Once the keys are registered, async Export As Excel and Export History rows appear automatically.
- **RA-R4-2 (foundation, `src/config/nav-config.ts`): an "Inventory Analysis" column in the Reports menu. This is R6-1.** Add this after the Inventory column:
  `{ heading: "Inventory Analysis", icon: "monitoring", items: [item({ label: "Inventory Aging Report", href: "/reports/inventory-aging", permission: "inventory.total_inventory.view", owner: "M13", aliases: ["aging", "slow movers", "stock age"] }), item({ label: "Location Utilization Report", href: "/reports/location-utilization", permission: "settings.locations.view", owner: "M13", aliases: ["capacity", "utilization", "space"] })] }`
  The Report Hub then picks the entries up from the menu (`analysisGroup` skips hrefs the menu already lists). Until then, both pages pass `crumbLabel` so the breadcrumb reads "Home › Reports › Inventory Aging Report" or "… › Location Utilization Report" rather than "Report Hub".
  - Verified: the Reports menu config already has Shipment History, ATP and Receiving History (21 links). A unit test now guards this, and every seeded role that can see Reports holds those three permissions. The critic's "18 links" count came from a hung dev server.
- **RA-R4-3 (scheduler owner, `src/server/scheduler/tasks/snapshot.ts`): stamp catch-up snapshots with their business date and record the gaps.**
  - Problem 1: when the server is down at 00:02, the next tick takes the snapshot at the late run time. For example, 11/09's snapshot was taken at 2026-11-10T01:58Z, which is 20:58 local. Nights the server missed entirely (11/06–11/08 here) are never recorded.
  - M13 now classifies runs by warehouse-local business day, so reports never double count. One canonical run is kept per warehouse and day (the latest), and the report opens on "Latest Snapshot? = Yes". The page also lists missing nights per warehouse (`/api/reports/inventory-snapshot/runs`).
  - Request (a): on a catch-up run, also write a `scheduler_runs` / `background_tasks` note "snapshot for <date> taken late at <time>".
  - Request (b): optionally add `inventory_snapshots.business_date` (TEXT, YYYY-MM-DD in the warehouse zone), written by `snapshotWarehouse`. M13 would then filter on that column directly instead of deriving the day in JS.
  - A missed night cannot be backfilled honestly, because the buckets have changed since. Please do not synthesize those days.
- **RA-R4-4 (foundation, `src/components/layout/app-shell.tsx` / `FormatProvider`): first paint uses the default 12 h format.** `PreferencesBoundary` renders `FormatProvider` with `undefined` preferences until `/api/me` loads, so SSR and the first client paint show "1:06 AM" and then switch to the user's "01:06" (24 h). M13's `ReportGridPage` now rebuilds its columns when the formatter changes, so every cell repaints once `me` arrives and stays stable across refetches. A shared fix would serve the viewer's preferences in the SSR payload (or hold date cells until `me` has loaded) and remove the single flip on every grid in the app.
- **RA-R4-5 (foundation `grid-footer.tsx`): hide `Selected: N` when `selectable={false}`.** This is a repeat of RA-R3-4. Pass `selectable` to `GridFooter` and skip the "| Selected" span when it is false. Separately, density is a saved per-user, per-grid preference: the admin's Change Log density "Large" is a stored `user_grid_prefs` row from an earlier critic session, not a different default.

### Round 5 (parity loop, 2026-11-10) requests, under "Round 2 requests"

- **RA-R5-1 (foundation, repeat of RA-R4-1): register `report-order-lines` too.**
  - M13 now exports unregistered report keys through its own `POST /api/reports/exports`, so users are no longer blocked. Registering the keys moves the button back to the footer.
  - Add to `grid-keys.ts`, together with the two RA-R4-1 rows: `["report-order-lines", "Order Line Progress", "/api/reports/order-lines", "fulfillment.shipment_orders.view", "M13", "reports"]`
  - Provider: `reportExportProvider(ORDER_LINES_DEF, listOrderLines)`, from `@/lib/grid-defs/reports/order-lines` and `@/server/repositories/reports-order-lines`.
- **RA-R5-2 (scheduler owner, extends RA-R4-3 / R6-4): a guaranteed nightly snapshot and a notice for missed nights.**
  - (a) On boot and on every tick, take the snapshot for today's business date if it is missing. This already self-heals for today.
  - (b) When a business day was missed entirely, write a `notifications` row to users holding `reports.inventory_snapshot_report.view` (for example "MLT1: no inventory snapshot for Nov 6"). Write it once per warehouse and day.
  - (c) Make the snapshot time a warehouse setting: `warehouses.snapshot_time`, default 00:02.
  - M13 already shows a dashboard alert for the last 7 nights (`snapshotGaps`) and a coverage note on the report.
- **RA-R5-3 (foundation `grid-footer.tsx`): the page-size Select is blank while loading.** On first paint, "Show 100 items" is empty until the Select hydrates. Render the selected label on the server, or show it as plain text until mount.
- **RA-R5-4 (foundation `data-grid.tsx`, repeat of RA-R3-4 / RA-R4-5): two grid fixes.**
  - Hide `Selected:` when `selectable={false}`. For now M13 hides it on report grids with a scoped CSS rule.
  - Reserve the chooser gutter inside `DataGrid` when `hideToolbar` is set. For now M13 appends its own 48 px gutter to every report grid, with or without a row menu.
- **RA-R5-5 (foundation `data-grid-header.tsx`): the info icon on wrapped header labels.**
  - Right-aligned columns use `flex-row-reverse`, so the icon sits at the left edge of the label box. A wrapped label's box is as wide as its max width, so the icon ends up away from the text.
  - M13 shrink-wraps its own labels (`widestLineWidth` in `report-cells.tsx`).
  - Shared fix: render the InfoTip inline after the label text, or shrink-wrap the label in the header for every module.
- **RA-R5-6 (environment / all modules): dev-server load.**
  - The critic's blocker was the shared dev server: 6–7 GB RSS, minutes per page, and "Jest worker encountered 2 child process exceptions" on compile. In that state the pages cannot be checked by hand.
  - Recommendation: for critic runs, use a quiet `next build && next start` on a separate port with a separate `distDir`. Checks then no longer depend on hot reload while 14 modules are being edited at once.

### Round 6 (parity loop, 2026-11-10) requests, under "Round 2 requests"

- **RA-R6-1 (scheduler owner, `src/server/scheduler/tasks/snapshot.ts`): call the M13 ledger catch-up on every tick. This replaces RA-R5-2 (a).**
  - M13 now has `backfillMissingSnapshots(db, { now })` in `src/server/repositories/reports-snapshot-backfill.ts`. It rebuilds every missing business day of the last 31 from the inventory ledger: interior gaps, plus trailing days up to today once 00:02 has passed.
  - Each rebuilt run is stamped at 00:02 local time of its night. It never touches a day that already has a run and is idempotent.
  - Checked against the live DB copy: the rebuild of 2026-11-05 00:02 matches the stored snapshot bucket for bucket (MLT1 202 rows / 41,776 units, KS2 60 / 6,128).
  - Request: in `runSnapshots`, before the per-warehouse loop, call `backfillMissingSnapshots(ctx.db, { now: ctx.now })` and log the nights it rebuilt. A night missed while the server was down is then healed on the first tick after boot, with no click.
  - Until this lands, admins use "Rebuild N missed nights" on the report, which calls `POST /api/reports/inventory-snapshot/backfill`. It needs `settings.warehouse.edit` plus the report permission, and every run is written to the audit log.
  - (b) and (c) of RA-R5-2 still stand: a missed-night notification, and a `warehouses.snapshot_time` setting. The rebuild reads its stamp time from `SNAPSHOT_STAMP`; switch that to the warehouse setting when it exists.
- **RA-R6-2 (foundation `src/server/query/filters.ts` `dateBound`): date-only columns get an extra day for zones west of UTC.**
  - `dateBound` slices the UTC instant of a local-day bound. With tzOffsetMinutes = -300, an inclusive end `..2026-11-10` resolves to `2026-11-11T04:59:59.999Z`, which slices to `2026-11-11`. The filter then includes the next day.
  - M13 works around this for its own grids (`localizeDateOnlyFilters` in `reports-grid.ts`). Fix it in the shared compiler: for `dateOnly` defs, convert each bound with `new Date(Date.parse(iso) + tzOffsetMinutes * 60_000).toISOString().slice(0, 10)`.
- **RA-R6-3 (foundation `data-grid.tsx` / `grid-footer.tsx`, repeat of RA-R4-5 / RA-R5-4): real props, so M13 can delete its positional CSS.**
  - `GridFooter`: add `showSelected?: boolean`. `DataGrid` should pass `selectable` through, so `selectable={false}` hides `Selected:`.
  - `DataGrid`: add `exportMode?: "async" | "csv" | "none"`. `"none"` renders no trailing export button, because the page provides its own.
  - M13 then removes `[&_[aria-live=polite]>span:nth-of-type(2)]:!hidden` and `[&_nav[aria-label=Pagination]+div>button]:!hidden` from `report-grid-page.tsx`.
- **RA-R6-4 (orders module, `compileOrderGrid`): resolve date presets in the warehouse zone.**
  - The orders grids compile `date:today` and similar presets in UTC (no `tzOffsetMinutes`). The dashboard's drilldowns now carry exact ISO bounds, so they are unaffected.
  - A user who picks "Today" on `/orders/shipped` after 7 PM Eastern still gets tomorrow's UTC day. Pass `reportZoneOffset(db, auth.viewScope.warehouseIds)` like the M13 report routes do.

## Foundation round 2 pass (2026-11-10, shared-code owner)

- **DONE:** RA-R2-5 / RA-R4-1 partial (serialized `qm` kept; default flip to Equal not done), RA-R3-1 (viewer offset through the request scope for every `compileFilters` call without an explicit offset), RA-C2-1 / RA-R3-4 / R4-5 / R5-4 / R6-3 (`GridFooter showSelected`; DataGrid passes `selectable`; `exportMode: "async" | "csv" | "none"` as `"auto" | "csv" | "none"`), RA-C2-2 (export toast wording + "Open tasks tray"; `EXPORT_HISTORY_HREF`), RA-C2-3 (chips), RA-C2-4 (callout already done), RA-C2-5 (header label truncate), R5-1 / R6-5 / RA-R3-4 (chooser gutter column inside DataGrid; M13's own gutter column can go), R6-1 / RA-R4-2 (Reports › "Inventory Analysis" column; Order Line Progress in Reports › Orders), R6-2 / RA-R4-1 / RA-R5-1 (`report-inventory-aging`, `report-location-utilization`, `report-order-lines` export keys and providers), RA-R3-3 (busy state for refetches), RA-R5-3 (page-size label), RA-R5-5 (tip inline after the label), RA-R6-1 (scheduler calls `backfillMissingSnapshots` before each snapshot run), RA-R6-2 (`dateBound` converts date-only bounds with the offset), R5-3 (/analytics routes highlight Analytics).
- **Not done:** RA-R2-1 / RA-R2-2 / RA-R3-2 / RA-C2-6 / RA-C2-7 / RA-R3-5 (module owners), RA-R2-3 stored balances, RA-R4-3 / RA-R5-2 (b)(c) / R6-4 snapshot settings, R6-3 subscriptions, RA-R4-4 SSR preferences, R6-6 (resolved earlier), dev-server items.

### Blind-judge repair round 1 (2026-11-10): shared edits made, FYI for foundation (under "Round 2 requests")

- **RA-BJ1-1 (foundation, done by M13, additive):**
  - `src/server/files/files.ts`: the `export` purpose now also allows CSV, for scheduled report deliveries.
  - `src/server/scheduler/registry.ts`: registers `reportSchedulesTask` (`src/server/scheduler/tasks/report-schedules.ts`, every 5 min).
  - `src/components/grid/filter-builder/filter-popover.tsx`: each field row now has `aria-label`, `data-filter-field` and `data-filter-pick`, and the pick button is labelled exactly by the field label, so automated and assistive-tech targeting is stable.
  - Please keep these when you next touch those files.
- **RA-BJ1-2 (foundation, optional):** a real `report_schedules` table. M13 stores schedules in `user_grid_prefs` under the key `report-schedules`, holding `schedules[]` in the prefs JSON. The generic `PUT /api/grid-prefs/report-schedules` would strip `schedules`, but only M13 writes that key. A table would allow an admin-wide list and per-schedule audit.
- **RA-BJ1-3 (admin-settings, FYI):** `scripts/seed-labor-history.ts` added 6 Warehouse Clerk users (`p.patel`, `m.rossi`, `a.bello`, `s.whitaker`, `l.kowalski`, `t.herrera` @kitstak.io) with random unusable passwords. Add them to `USER_SPECS` if they should exist after a full `db:reset`, or chain the script after `db:seed`.
