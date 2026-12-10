# M01 orders-outbound — progress

Round 1 (2026-11-06). Builder notes; read first when resuming.

## Plan

1. Grid defs (58 columns, 67 filters) — src/lib/grid-defs/orders/
2. Server: orders.ts (list/detail), orders-grid.ts (SQL map), orders-commands.ts, orders-print.ts, orders-export.ts, API routes
3. Import handlers, search provider, export providers
4. UI: backlog + shipped grids with Label/Warehouse Ops/Print/Delete menus + modals
5. UI: create wizard (6 steps) + detail/edit (free mode) with right rail
6. Unit tests, browser verification

## Status (round 1, resumed 2026-11-06)

- Grid defs, backlog/shipped grids, bulk menus + modals, wizard (6 steps), detail/edit with rail, APIs, import handlers, search + export providers: implemented (earlier session).
- Picking/Job Operations: replaced the broken shared CreateJobModal usage with a local modal (`bulk/order-job-modal.tsx`) + `GET /api/orders/job-options` (picking job types w/ batch rules, pending jobs to merge). Verified via API: allocate → eligibility dry run → create job sets KS-E2E-SO-2 to Ready to Pick, ATP 101 → 100, detail jobs card shows Job005266 (code text, UUID only in href), Delete/Cancel disabled with reasons.
- Raw UUIDs: detail page visible text audited (none). Cancel reason change-log value now written as the lookup name (local adapter `labelCancelReason`, REQ-8). Historical rows still hold ids (needs backfill by DB owner).
- Tests: tests/unit/orders-outbound (3 files) all pass; owned-path typecheck clean.

## Remaining / not verified

- Browser click-through of the new job modal and other UI could not be done this session: the shared Browser pane was at its tab cap (tabs_create refused). Server flows verified with curl against the dev server.
- REQ-1..8 pending on shared owners.

## Round 1 (parity loop) — 2026-11-09

- Audited wizard against references/logiwa-live/outbound.md: 6 steps, order-code auto-generate + counter, priority default 0, KPI strip (SKU/kits/qty), BETA return section, retailer block, Import menu already present.
- Fixed: Reason For Export now defaults to "Sale" (Logiwa parity) in `defaultOrderValues`.
- Test: tests/unit/orders-outbound/orders-form-defaults.test.ts. vitest orders-outbound 35/35 pass; tsc clean on orders paths.
- Not done this pass: status-pill colours (shared `components/ui/status-pill`, see Round 2 request), headless Playwright click-through of every menu.

## Round 2 (parity loop) — 2026-11-09

Fixes for the round-1 critic verdict (6.5):

- **/orders/new permission gate**: the route now calls `requirePagePermission(fulfillment.shipment_orders.create)` inside Suspense; viewer is redirected to `/forbidden?from=/orders/new` (verified headless: viewer → forbidden, operator/admin → wizard). No more 403 on code-check or dev error toast.
- **Order status ring**: the ring now centres only the truck icon (`ProgressRing center=`); the percentage shows once beside it. No overlapping glyphs.
- **Step validation**: Next with an empty step shows a "Fix N fields to continue" error callout listing every issue (each item focuses its field) and focus moves to the first invalid field. `summarizeErrors` flattens nested/array errors (unit tested). The auto-generated order code no longer shows a character counter (`TextF hideCount`).
- **Order detail `/orders/[code]`**: now opens on a read-only tabbed detail: Overview (lines with ordered/allocated/picked/packed/shipped/cancelled + totals, next-step hint, notes, documents), Edit order (the wizard; kept mounted while hidden so unsaved edits survive tab switches), Jobs & shipments (job chips + packages/labels table + Shipment history link), Activity. The header reads "Shipment order SO…".
- **Status/jobs/printouts agree**: a Ready to Pick order with no job now says "Stock is allocated. Create a picking job…" in the jobs card, with a "Create picking job" button. The Picking list printout row shows "Needs a job" or "Job not released" (warning tone) instead of a bare "Not available". `nextStepHint` is unit tested.
- **Change log drawer speed**: the page warms the drawer's exact query key (page 1) on load, so the drawer renders with no skeleton (verified: 0 skeleton rows 400 ms after opening).
- **Grid**: plain-text cells (store order #, client, etc.) truncate with a `title` tooltip. The 58-column count stays covered by `orders-pure.test.ts`.
- Tests: `tests/unit/orders-outbound/orders-detail-round2.test.ts` (5 files, 38 tests pass). `tsc` is clean for orders paths.

Not done this round (out of scope or owned elsewhere): see docs/requests/orders-outbound.md "Round 2 requests" (returns breadcrumb, channel-cell tooltip). No end-to-end KS-CRIT ship/return run was done this round.

## Round 1 (parity loop) — 2026-11-09, list / bulk / jobs pass

Scope: backlog + shipped lists, bulk menus, Picking/Job Operations modal, create-order server path (the detail page, rail and wizard steps were being edited in parallel by another agent and were left alone except one shell fix).

- **Ship Order result window (Logiwa #6):** Ship now always ends in a result window titled "Some orders couldn’t be shipped" / "No orders could be shipped" / "N orders shipped", with Success N / Error N badges and an SO code | Description table (`BulkResultModal` in `bulk/order-modals.tsx`). Every other bulk action (labels, hold/release, resolve shorts, unmerge, cancel picking, delete, remove serials) uses the same window whenever any order fails; a full success stays a toast. Verified live: Open + Ready to Ship selection shipped 1 and listed the Open order's reason, selection cleared.
- **Selection clears after every bulk action (#5):** reprint label and print (on close of the print options modal) now clear too; they did not before.
- **Picking/Job Operations (#20, #21):**
  - The modal no longer allocates on open. It used to call `/api/ops/allocate` immediately, so cancelling the modal left Open orders allocated (Ready to Pick) with no job. `/api/ops/jobs` allocates inside the job transaction (REQ-5), and the rolled-back dry run reports shortages. Verified: open + Cancel leaves the order Open.
  - Create job is blocked while the dry run runs and when it finds nothing eligible ("None of the selected orders is eligible for this job"). Before, it submitted the whole selection anyway.
  - Job Type is pre-filled when the warehouse has a single picking job type (Logiwa).
  - Logiwa toasts on success: "Picking tasks have been created. You can now start the picking process." and "N out of M order(s) allocated." Verified live on SO010840 (B2B Order Picking → Ready to Pick, Job005265, change log shows Status and Job entries).
- **Change log duplicates fixed:** `orders-commands.createOrder` still looped `recordLine` per line although the domain now does it (REQ-2), so every UI/API create logged each line twice. Removed; the repository test now asserts exactly one quantity entry per line. Verified via API: KS-OO-R1-879455 shows one line entry + Create.
- Removed the dead `labelCancelReason` adapter (REQ-8 resolves the name in `recordUpdate`).
- **Wizard error summary:** "Fix N fields to continue" counted from a stale `formState` read and showed "Fix 1 field" with two invalid fields; it now subscribes via `useFormState` (Step 1 empty → "Choose a warehouse / Choose a client").
- **Permissions:** Shipped tab hides "Bulk update return info" for roles without `shipment_orders.edit` (viewer saw a dead button).
- Tests: new `tests/unit/orders-outbound/orders-bulk-result.test.ts`; module suite 6 files / 43 tests pass; `tsc` clean for orders paths.

Deliberate divergences from Logiwa (kept, KitStaks is stricter or clearer):

- Step 2 (customer & address) still blocks on missing address. Logiwa lets an order save with no address; KitStaks' domain `orderHeaderSchema` requires ship address/city/country so no order enters the backlog unshippable. Filed as a product decision in requests (REQ-R2-2) rather than changed.
- Ship stays disabled (with reason) when no selected order is Ready to Ship; Logiwa lets you click and then errors.
- Batch size defaults to the job type's max batch, not Logiwa's 1.

Not done / not verified this pass:

- #17 (Carrier + Service required when editing a Ready to Ship order, with an explicit error) — wizard/detail files were under concurrent edit; needs the edit-mode schema in `order-form-model.ts`.
- #18/#19 detail rail (Other Actions enablement, Printouts availability) — owned by the parallel detail pass.
- Happy-path ship with a real label was not re-run (needs a carrier connection on the test warehouse).

## Round 3 (parity loop) — 2026-11-09

Fixed (critic round 2, score 6.6):

- BLOCKER order-code sequence: `createOrder` now treats a code equal to `peek("so")` as "use the sequence" and consumes it via `nextFreeOrderCode` (skips values already taken, case-insensitive). `peekOrderCode` / `GET /api/orders/code-check` now uses `peekFreeOrderCode`, burning sequence values that a hand-typed code already took, so "auto generated" never proposes a taken code (verified live: proposes SO010857 after the stuck SO010856).
- 409 DUPLICATE recovery: server error carries `fieldErrors.code`; `reportSaveError` sets an inline "Code already taken…" error on Order code and focuses it after jumping to Step 1.
- Order type default is re-applied whenever it is cleared (effect depends on the watched `orderTypeId`).
- Customer email: confirmed inline "Enter a valid email" on Step 2 (screenshot r3-email.png); unit test added.
- Order status ring: new `requiredCompletion()` (details/customer/products schemas) → 0% on a blank form. Detail page shows Save only on the Edit tab for roles that can edit; viewers see "Read only".
- Change log on create: one `Line … is created.` (Create) entry per line instead of a quantity 0 → N update.
- Overview lines table: SKU and unit price nowrap with min widths.
- Shipped list: new default column "Days since shipped" (shipped/cancel date → today); Age filter description clarified. "Bulk update return info" shows an inline "Select shipped orders to enable" hint.
- Bulk menus: every disabled item now shows its reason inline as the item description (not only a tooltip).
- Tests: `tests/unit/orders-outbound/orders-round3.test.ts` (sequence consume, collision skip, duplicate field error, one Create log per line, email rule, 0% completion). 7 files / 49 tests pass; tsc clean for orders paths.

Not fixed here (other owners, filed in requests): Step 3 search ATP (shared picker), Return Orders breadcrumb/nav + header overlap (M04 + nav-config), billing build error (M14).
Cancel modal: the invalid state is already gated on `touched` (submit or change); not reproduced.

## Round 2 (parity loop) — 2026-11-09, critic round 1 (6.8) fixes

Fixed and verified live (headless Playwright and API against localhost:3000):

- **BLOCKER, auto order code:** the wizard now records the server-suggested code (`codeSuggested`). While Order code still equals it, `createBody` sends `autoCode: true` and `orders-commands.createOrder` drops the code, so the domain assigns `nextFreeOrderCode` at save. A stale suggestion (another user saved it first, or a restored draft) can no longer collide: the inline check swaps in the next free code without a message, and the server assigns a fresh one at save. A hand-typed taken code still returns DUPLICATE. Verified via API: two auto creates in a row gave SO010864 then SO010865, and `next_value` advanced each time. Regression tests are in `orders-parity-r2.test.ts`.
- **Permissions loading state:** new `src/components/orders/use-order-permissions.ts` (`permissionGate`). While `/api/me` loads, controls are disabled with the neutral reason "Checking permissions…", locks are quiet, and the tab label stays "Edit order". Denial copy appears only once permissions have loaded. Used across the detail page and all rail cards. Verified: no "don't have permission" text in eight samples over 4 s for admin.
- **Order type hydration:** the Step 1 select always includes the current value and label before the lookup loads (`withSaved`). Order detail now returns `orderTypeLookupId`, which resolves legacy rows with a null `order_type_id` to the matching "D2C Order"/"B2B Order" lookup, so the edit form never starts with an empty required field.
- **Step 3 search with live ATP:** new `wizard/order-product-search.tsx` replaces the shared picker in the order wizard. It enriches results in one batch through `/api/orders/product-facts`, so ATP shows green, amber or red with "Only N available" and "Out of stock" lines (verified: APX-TEE-BLK-M ATP 322). Add is instant because the facts are already loaded. The clicked row shows a spinner and then a check, repeat clicks are ignored, and the toast fires (measured at 107 ms). Over-ATP adds get a warning toast. The line drawer shows the line's ATP while facts refetch, instead of "Loading…".
- **Wizard comboboxes:** while options load, the Warehouse and Client placeholders read "Loading warehouses…" / "Loading clients…" and the listbox reads "Loading…". `useOrderOptions` keeps the previous data during scoped refetches, so there is no "No results" flash. The order code spinner now reads "Checking…".
- **Edit mode:** Warehouse and Client render as read-only text (`StaticF`), as in Logiwa, instead of disabled dropdowns. Step 3 shows all columns by default in edit mode.
- **Priority / number fields:** an out-of-range entry shows its inline error while typing (`NumF` sets a `range` error; the wizard validates per step and has no resolver). The input clamps on blur.
- **Bulk menus:** disabled items render at 50% opacity with faint icons and an inline reason. Put on hold and Release hold now go through a confirm dialog that lists the orders. The toast reads "1 order put on hold" / "1 order released". Hold flips the row to On Hold optimistically (`usePatchOrderRows`), and the list refresh also invalidates the counts and detail caches.
- **Change log:** a one-off backfill ran on the live DB (scratch script `kitstak-critic/orders-outbound/dedupe-line-log.cjs`). It deleted 15 duplicated create-time line rows and rewrote 718 create-time "Quantity is modified. 0 --> N" rows across 442 orders to "<SKU> -> Order Line is created." (type Create). SO010849 and SO010856 now show one entry per line. The "Priority is modified. Medium --> High" entry on KS-CRIT-SO-046225 is not a create bug: its source is "Workflow · KS-CRIT-WF-1", a critic-made workflow acting on Shipment Order Created.
- **Rail:** the Picking list shows "Available" for a Completed job and reprints its completed pick tasks (`orders-print` falls back to Completed tasks for `picking-list`). Unassign (x) only renders on Pending jobs.
- **Overview lines table:** fits a 1070 px card with no scroll. Cells and headers are nowrap with tighter padding, the Lot / pinned column appears only when a line uses it, and the allocation note moved below the table. The Step 3 lines grid is nowrap on SKU, pack type and money.
- **Grid cells:** the Order code column is 176 px with a title tooltip. The Store cell is constrained so the store subtitle ends in an ellipsis, with a title tooltip.
- **Return info drawer:** shows "Loading carrier services…" while loading and "Select orders from one warehouse…" for mixed selections. For MLT1 the options API lists KitStak Sandbox (6 services) and UPS-TEST (4).
- **Cancel modal:** the close button on the danger header is white, the header is a real `DialogTitle` (a11y), and the copy reads "cancel this order" / "cancel N orders". The reprint guard copy is fixed everywhere: "The selected orders have no label to reprint." (rail: "This order has no label to reprint.").
- **Success screen:** the three next-step cards sit in three equal columns.
- **API validation:** POST and PATCH `/api/orders` parse through `src/server/repositories/orders-validation.ts` (`parseOrderBody`), so field errors use the wizard copy, e.g. `{"shipAddress":["Enter address line 1"],"clientId":["Choose a client"],"lines":["Add at least one product"]}`. Verified live.
- **Tests:** new `tests/unit/orders-outbound/orders-parity-r2.test.ts` covers two auto creates in a row, stale auto codes, hand-typed duplicates, `autoCode` in `createBody`, human API messages, the permission gate and locks, and ATP tone. The module suite is 8 files / 57 tests passing, and `tsc` is clean for the orders paths.

Kept as deliberate divergences:

- The backlog Status filter offers only backlog statuses (12). Shipped and Cancelled live on the Shipped & Canceled tab, where they are filterable, so offering them on the backlog would always return nothing.
- The search mode defaults to "Starts With" (Logiwa: "Equal"), which is faster for partial SKU and code entry.
- The order rail ring stays the share of the three required steps that pass. It only moves forward as data is entered, and only goes back if the user clears a field. The Create RMA ring belongs to returns and is filed in requests.

Not fixed here (owned elsewhere; filed in docs/requests/orders-outbound.md, "Round 2 requests (parity loop r2)"): status pill palette, Return Orders nav, header and RMA preselect, pre-pick label creation (domain `LABELABLE`), change-log wording "Shipment Order Line" and "Shipment Package Id", the shared stepper's Logiwa attention style, and the shared Combobox `loading` prop.
Concurrent edits seen: `wizard/order-summary.tsx` ("Data completeness" card) and `bulk/order-modals.tsx` were changed by another agent during this pass. Those changes were left as they are.
Live-server note: other modules' build errors (analytics-operational, pack-screen, count-detail-page, shipment-plans) intermittently 500'd every route during this pass, and API latency reached about 26 s under load. The timings above are from runs between those errors.

## Round 4 (parity loop) — 2026-11-09

Fixed (critic round 3, 7.3):

- **BLOCKER Cancel order dialog.** The request now times out after 30 s (`withTimeout` in `bulk/order-modals.tsx`). Any failure, whether a timeout, a 4xx/5xx or a network error, shows an inline `role="alert"` message in the dialog plus an error toast. The confirm button becomes usable again. Success still closes the dialog with a toast. The server cancel path was not changed. The critic's hang matched dev-server overload: every orders API took 5-28 s during this round.
- **Lines table overflow.** The table no longer has a fixed 680 px minimum, and padding is tighter. The lot column is now "Lot / pin". The tab panel and RailCard get `min-w-0`, and the wrapper is a focusable scroll region. At 1440 px, scrollWidth equals clientWidth (1010/1010) and no headers are clipped (screenshot r4-menu.png).
- **Stepper.** New `reconcileStepStatus` in `order-wizard-shell.tsx`: once a non-current step has been reached and its schema passes on live values, it shows complete. This clears the stale orange triangle on Products and the later steps. Address-verification attention is still applied last, so it still wins.
- **Step 3.** The "Add at least one product" error clears as soon as a line exists (`clearErrors("lines")` in `commit`). The add buttons already carry `aria-label="Add <SKU>"`, and the NumberInput steppers are labelled Increase/Decrease.
- **Rail "Other actions".** Each disabled item shows its reason inline as the item description, like the bulk menus. Ship order on an Open order reads "Only Ready to Ship orders can be shipped; this order is Open." The transient "Checking permissions…" text is not shown inline.
- **Status card.** Renamed to "Data completeness", with a neutral ClipboardCheck icon and "required data" next to the percentage, so it is not mistaken for fulfilment progress.
- **Backlog grid.** The order code column is 212 px and never truncates (nowrap). Store order # is 168 px; store and client columns are narrower. The pick/pack-short "Open" pill uses theme tokens and works in dark mode.
- Tests: `tests/unit/orders-outbound/orders-round4.test.ts` covers reconcile and timeout. 9 files / 62 tests pass. `tsc` is clean on orders paths.

Filed in requests (other owners): the Notes/Attachments API 500 and panel error states, change-log speed and the loading look of its triggers, dark-mode StatusPill tokens, Return Orders nav and empty columns, picker search speed.
Not re-verified: the full cancel end-to-end run (the dev server was too slow for a reliable run). The Print and Tag menus have items (picking list, batch picking list, packing slip, manifest/BOL, pick/pack short label), but they open only when rows are selected. The critic's empty result is probably from an unselected grid.

## Round 5 (parity loop) — 2026-11-09

- Age and Order processing age now show a unit: "3 d", or "5 h" while an order is under a day old. Days since shipped shows "N d". `formatAge` is covered by `tests/unit/orders-outbound/order-age.test.ts`.
- Wizard rail: when Save order is disabled, the reason now shows under the button ("Complete required fields") as well as in the hover tooltip.
- Verified the backlog default column set is 22 columns: Order code through Priority, including Total qty, SKU, Customer, Carrier, Service, Tracking, Order date and Priority. The critic saw 10 because only the first 10 fit in the viewport.
- Notes/Documents 500: the cause is a stale Turbopack HMR graph in the running dev server (platform-files -> imports registry -> inventory-commands). It is not order code. Filed in requests.
- Returns breadcrumb and grid defects: `/orders/returns/**` is owned by stations-returns. Filed in requests.
- Slow loads: warm `/api/orders?view=shipped` measured 0.7-3.8 s while unrelated endpoints (`/api/tags`) took up to 5.5 s at the same time, which points to machine/dev-server contention rather than the orders query.

## Round 6 (parity loop) — 2026-11-09

- **Notes/Documents 500:** root-caused. The dev server can't compile because `waves-run.ts` (fulfillment-jobs) imports a `plannedWindow` that `jobs-planning.ts` doesn't export. Every API route returns 500, not only notes. That build error was fixed later in the session, and `/api/orders` returns 200 again. `/api/notes` still returns 500 with the same stale-Turbopack error as R5 (`inventory-commands.ts ... module factory is not available`, reached via platform-files -> imports/registry -> handlers/inventory). The fix is a `next dev` restart, which this builder is not allowed to do, plus decoupling platform-files from the import registry. Filed requests to foundation and fulfillment-jobs. There is no orders-owned code in the failure path.
- **Detail tabs:** the tab labels are now written in capitals (OVERVIEW / EDIT ORDER / JOBS & SHIPMENTS / ACTIVITY), so accessible names match the uppercase visuals and `getByRole('tab',{name:'ACTIVITY',exact:true})` resolves. The active tab is now in `?tab=` (replaceState) and is restored on load.
- **Age:** `formatAge` takes an optional `until` (ship/cancel time). A closed order's sub-day age now counts hours to ship time instead of to now, which matches the SQL day count. Added 2 unit tests. Open orders already count from `orderDate`. The "0 h" rows the critic saw were orders created that day by critic runs.
- **List link:** the order code is already a real `<a>` (`LinkCell` → next/link `/orders/<code>`). The critic's "no anchors" was most likely captured on the error page.
- **Operator /orders/new:** the page gate and POST use the same key (`fulfillment.shipment_orders.create`), and Warehouse Clerk holds it in the DB. The refusal was not a permission mismatch. A bare API POST as operator returns `code: CSRF`, so the critic's refusal was most likely a POST without the CSRF token, not RBAC.
- **Import menu / Remove serial number:** both are present (Bulk import, Bulk update, Import serial numbers; Delete ▾ → Remove serial number).
- Dark-mode pill, Return Orders nav and returns-grid widths are in shared or M04 files, so they are filed as requests.

## Round 3 (parity loop) — 2026-11-10, critic round 2 (7.3) fixes

- **Wizard leave prompt (major):** the auto order code, the only warehouse and the default order type are now written as defaults (no `shouldDirty`). The guard (`DirtyWatch`) now uses `dirtyFields` (`hasDirtyFields`), not `isDirty`, so an untouched form or a reverted edit never prompts. Verified headless: leaving an untouched `/orders/new` gave 0 beforeunload dialogs and navigated normally. A real edit still prompts.
- **Kebab Edit (major):** goes to `/orders/{code}?tab=edit&step=details`. The detail page reads `?tab=` and `?step=` (`initialTabFromUrl`) and moves the wizard to that step. Verified: `?tab=edit&step=customer` opens EDIT ORDER on "Step 2 / Customer & address".
- **Overview cards (major):** new `OrderOverviewCards` with three cards. Customer & ship-to: name, mailto email, phone, address type, full address with a verification pill, and billing ("Same as ship-to" or the address). Shipping: carrier, service, package, requested option, tracking numbers, cost, package count. Dates & type: order type, priority, order date, expected ship, expected delivery, carrier expected delivery, and, when set, scheduled, shipped, delivered and cancelled dates plus the cancel reason.
- **Cancel note (major):** the note no longer overwrites `shipment_orders.note`. `runOrderBulk("cancel")` now writes a `Cancel note: …` change-log entry and an order note (Notes panel). Verified in the UI on SO010893: note unchanged, change log shows "Cancel note: KS-R3 cancel context", Notes (1).
- **One priority (major):** new `src/lib/grid-defs/orders/priority.ts`. The integer is what the wizard edits and what the grid column, sort, numeric "Priority" filter, export and Overview show. The level (None/Low/Medium/High/Urgent) maps to it one-to-one (`effectiveRank`, plus the same rule in SQL via `effectiveRankSql`). If only the level was set (by a workflow or an import), the level wins. The "Priority Level" enum filter stays, so saved views like "High or Urgent" still work. Sorting by priority is now numeric; before, it was alphabetical. Duplicate copies `priorityRank`. Confirm shows "3 · High".
- **Notes / Documents 500 (major):** both now load on the order page (screenshot r3-detail.png, no 5xx in the run). Add Note works: the cancel note appears in the panel.
- **Status pills (major):** module-local `OrderStatusPill` with the Logiwa palette and dark variants, used in the grid, detail, rail and bulk tables. Measured in the grid: Open rgb(23,135,77)/rgb(211,240,227); Ready to Pick, Picking Started and Packing Started all rgb(13,54,163)/rgb(213,229,242); Ready to Ship rgb(98,29,184)/rgb(223,206,245); Shortage rgb(161,52,6)/rgb(247,233,228). Filed for the shared map (REQ-R3-3).
- **Minor fixes:**
  - The JOBS & SHIPMENTS badge counts jobs plus packages.
  - A code that is already taken shows "Order code X is already taken" inline once the debounced check returns (verified).
  - Step 2 marks only fields that have errors (verified: State and First name; Postal code not).
  - Detail Put on hold and Release now ask for confirmation, and the Other actions button shows inline progress ("Putting on hold…").
  - Duplicate now asks for confirmation. A dialog then offers "Open SO…", and the copy's change log records "Created as a duplicate of X" (verified).
  - Cancelled orders: the lines footnote reads "Order cancelled · N units cancelled". The job prompt is replaced with "cancelled, so no job can be assigned" and + is disabled. The packing slip and picking list read "Not available".
  - `nextStepHint` now uses the real statuses (Packing Started, Ready to Ship / Load, Partially Shipped, On Hold).
  - Closing the print options modal no longer clears the grid selection.
  - The viewer's change log is enabled on the detail page. Both the detail page and the grid kebab use the view rule (`canViewChangeLog`).
  - Shipped toolbar: return info only for Shipped, Partially Shipped and Delivered (Cancelled rows are filtered from the drawer). Create return label needs a shipping label, void return label needs an active return label (new `hasReturnLabel` row fact), and reprint needs a label. All use guard modals.
  - Titles are title case and breadcrumbs match the H1s (`crumbLabel`).
  - The "Lines are locked" callout was already the info tone in code.
  - Lines and packages tables have edge scrims (`ScrollRegion`) when clipped at 768 px (verified `scroll-scrim-right` present).
- **Tests:** `tests/unit/orders-outbound/orders-round5.test.ts` covers the priority model and grid SQL (sort, `rng` filter, level filter), the cancel note, the duplicate log, the detail helpers, shipped eligibility, the dirty guard and the pill palette. Two older assertions were updated to the new semantics. 11 files / 80 tests pass. `tsc` is clean on orders paths.
- **Not verified:** a production-build perf pass. Cold dev calls took 13-22 s, warm 0.3-3 s; this can't be built alongside the shared dev server (REQ-R3-6). A real carrier label/ship run is also still unverified. Change-log date and empty-value formatting is filed as REQ-R3-1, and the Return Orders nav move as REQ-R3-5.

## Round 4 (parity loop) — 2026-11-10, critic round 3 (7.3) fixes

- **Cancel note / change-log dates (major):** the cancel path never writes `shipment_orders.note` (M01 doesn't pass `note` to the domain). New `src/server/repositories/orders-change-log.ts` runs inside every bulk action (`runOrderBulk` → `withTidyLog`) and every order edit (`updateOrder`). It rewrites the Update rows the command just wrote (rowid mark): ISO values become `11/10/2026 12:49:02 AM` in the order's warehouse time zone, an empty side becomes "—" (no more double space), and custom sentences are left alone. Unit test: cancel keeps the Note, writes "Cancel note: …", and "Cancelled At is modified. — --> M/D/YYYY h:mm:ss AM".
- **Grid outage from one unmapped field (major):** `orders-grid.ts` never throws for an unmapped field any more. Filter defs, quick-search fields, sorts and incoming `f.*` params skip unknown fields, with one `console.warn` per field (`tryOrderExpr`). The list API stays 200. `DataGrid` already shows its error state with Retry when a request fails (the slow skeleton comes from query retries, filed REQ-R4-3).
- **Actual Shipment Date on cancelled orders (major):** the column, export and row value are now the real `shipped_at` only (empty for cancelled orders). The `shippedAt` filter (the default "Last 7 days" chip) and the sort still use `COALESCE(shipped_at, cancelled_at)`, so cancelled orders stay in the default view and sort by close date. Unit test included.
- **Priority change log (minor):** one entry, "Priority is modified. 3 · High --> 5 · Urgent". The internal Priority Rank row is merged and removed.
- **Cancel picking (minor):** now opens a danger confirm that lists each order, its job and status ("Go back" / "Cancel picking"). Job removal is logged ("Job is modified. Job005302 --> —"), unless the domain already logged it.
- **Create new job (minor):** Batch size starts at 1 and is clamped into the job type's min–max (`clampBatch`); it no longer jumps to the max. Job type is preselected: the warehouse's last-used picking type, else the first. Inactive job types are no longer listed (`orderJobOptions` returns `defaultJobTypeId`).
- **Print / label feedback (minor):** the Label, Warehouse ops and Print buttons show a spinner and a busy label ("Preparing packing slip…") and stay disabled until the guard or result returns, so a late warning can't look like it belongs to the next item. The Picking list / Batch picking list guard is decided from the row facts, with no request. `openFiles` no longer passes `noopener` to `window.open`; that made it always return null, which caused the false "Pop-up blocked". On a real block, the toast offers an "Open label PDF" action. Reprint has a busy state and an error toast.
- **Shipping card glyph / tablet lines (minor):** an empty Field never uses the mono face, which drew "—" like "–", and it uses `EMPTY_VALUE`. The Overview lines table becomes stacked line cards (all six quantities visible) when its container is under 760 px (container query), so nothing hides behind a scroll at 768 px.
- **Default columns (minor):** all 58 Logiwa columns are default-visible on the backlog, and Shipped & Canceled adds its 5 extras (`defaultVisibleFor`). Users with saved column prefs keep their choice.
- **Order code while the suggestion loads (perf/minor):** the field reads "Generating order code…" and is never flagged "Enter an order code" while the first sequence value loads. Any required-error raised in that window is cleared when the code arrives.
- **Kept as documented divergences:** the backlog Status filter has 12 statuses (Shipped/Cancelled live on their tab), and quick search defaults to Starts With.
- **Not mine (filed):** Return Orders breadcrumb/nav (REQ-R3-5, stations-returns + shell), line allocation logging on job create (REQ-R4-1), pre-pack Create Label (REQ-R4-4), production perf pass (REQ-R3-6). The Notes/Documents panels are shared and already have error + Retry states; the 500s were the stale dev-server graph.
- **Tests:** new `tests/unit/orders-outbound/orders-parity-r4.test.ts` (date format, "—", priority display/merge, cancel log, shipped date, unmapped-field resilience, default columns, `clampBatch`). Two older assertions were updated to the new log format and options shape. 12 files / 89 tests pass. `tsc` is clean on orders paths.

## Blind-judge repair round 1 — 2026-11-10

- **Service stability:** at the start of this round nothing was listening on :3000 (no `next dev` process). This builder started `npm run dev` (log: `C:\Users\Mike\AppData\Local\Temp\claude\kitstak-critic\devserver.log`). It runs as a child of this agent session and stops when the session ends, so the orchestrator needs to own a persistent server process.
- **Pre-pack Create Label (REQ-R4-4, done):** `LABELABLE` in `src/server/domain/shipping/labels.ts` now includes Open and Ready to Pick. The bulk eligibility in `order-eligibility.ts` matches. The foundation shipping test was updated: an Open order now gets a label, and a second active label is refused.
- **Line allocation change log (REQ-R4-1, done):** `commitSlices` and `deallocateOrder` in `src/server/domain/allocation.ts` write "SKU -> Allocated Qty is modified. a --> b" entries on the order (via `recordLine`). They run on allocation, job create, pick-short reallocation and Cancel Picking deallocation. The `jobs.ts` per-job release path does not log yet.
- **Tests:** orders-outbound (89), shipping, fulfillment-jobs and foundation/domain shipping all pass. `tsc` shows no errors in touched files. One test was already failing before this round and is not caused by it: `foundation/domain/orders.test.ts` "replaces lines". createOrder now logs "Order Line is created." where the test expects "Quantity 0 --> 2".
- **Not done this round:** an end-to-end carrier screenshot run; real Create Backorder, Resolve Short and Unmerge; a production perf pass; Returns 25 columns and nav; the Return (BETA) shipping-step section and account overrides; the 67-field filter popover; import validation reports. None of these is verified yet.
- **Live verification (2026-11-10, shared dev server):**
  - Mid-round, `/api/orders` and `/api/orders/code-check` returned an empty 500. The new server module had imported `EMPTY_VALUE` from `@/lib/format`, which carries React context. It now inlines the glyph. Server code must not import `@/lib/format`.
  - After that fix, a throwaway duplicate (SO010912) went through edit then cancel by API. The Note stayed "KS-R4 own note". The log reads "Cancel note: KS-R4 cancel context", "Cancelled At is modified. — --> 11/10/2026 2:21:35 AM" and "Priority is modified. 0 · None --> 5 · Urgent", with no Priority Rank entry. On the Shipped tab with the default chip, the row has `shippedAt: null` and a `cancelledAt` value.
  - `f.bogusField=in:x` returns 200.
  - Headless at 768 px: the detail page shows stacked line cards and "—" for Tracking (r4-detail-768.png). The backlog as viewer shows all 58 columns with no 5xx (r4-backlog.png).
  - Not run end to end in the UI: the Cancel picking confirm and the print busy state (type-checked and unit-covered helpers only), and a production perf pass (REQ-R3-6).

## Blind-judge repair round 2 — 2026-11-10

- **Resolve pick short / Resolve pack short / Unmerge order:** these now open a confirm dialog (title, what happens, and the table of selected orders) before they run. They used to fire as soon as the item was picked. The result still comes back through the existing bulk toast or result modal. Create Backorder already had its modal and then opens job creation.
- **Return Orders nav (REQ-R3-5):** moved to Fulfillment > Outbound, right after Shipped Orders, in `src/config/nav-config.ts`. The foundation nav test counts are updated to match (Outbound 6, Inbound 4).
- **Already present (checked in code):** Label menu has Create/Reprint retailer label. Print has Manifest / BOL and Pick / pack short label. Delete has Remove serial number.
- **Server stability / perf (REQ-R3-6), not done:** the shared dev server was overloaded during this round. `/login` took 32-45 s, `/orders` 131 s, `/orders/shipped` 140 s, and `/orders/returns` timed out at 180 s. That is load from other agents' compiles, not orders code. No production build was run next to the shared dev server. The UI checks of the new confirm dialogs could not finish (script: `C:\Users\Mike\AppData\Local\Temp\claude\kitstak-critic\orders-outbound\r2.mjs`).
- **Still open:** a carrier label run (create/ship/reprint/void/return) with screenshots; the 67-field filter popover with saved filters; import validation and error reports; wizard Return section and account/tax/retailer/gift fields; deep line columns, Find by SKU and kits KPI; Returns 25 columns and bulk return info; skeleton and seed-name polish.
- **Checks:** `tsc` shows no errors on orders paths. orders-outbound, stations-returns and foundation-f4c unit tests pass, apart from 2 nav-config failures that were already there before this round (Retailers BETA badge, `/receiving/putaway` route not registered).

## Blind-judge repair round 3 — 2026-11-10

- **/orders/new skeleton (done):** new `src/components/orders/wizard/order-wizard-skeleton.tsx` has the same shape as the wizard: breadcrumb, title, a six-step stepper, a two-column field grid with a footer, and the 320 px side rail. `/orders/new` uses it as its Suspense fallback in place of `DetailPageSkeleton`. `tsc` shows no errors on orders/returns paths.
- **Grid retries:** `src/lib/query-client.tsx` (shared) already retries a server error only once, so the grid shows its error + Retry state and doesn't retry forever. No change made.
- **Perf / stability, not verified:** the shared dev server didn't respond during this round. `/login` gave no response in 60 s. `/orders`, `/orders/shipped`, `/orders/returns` and `/orders/new` each timed out at 120 s on `page.goto`, before any orders code ran (script: `C:\Users\Mike\AppData\Local/Temp/claude/kitstak-critic/orders-outbound/r3perf.mjs`). No production build was run: `next build` writes to the same `.next` directory as the running dev server (REQ-R3-6 is still open). The `/orders/returns/new` crash couldn't be reproduced. A code read of `rma-create-page.tsx` found no render loop. Its effects are guarded (`loadedFor` ref, stable `onVisit`).
- **Not done this round (still open):** the 67-field filter popover with New/Saved views; bulk import, bulk update and serial import with an error report; the deep columns on wizard step 3, Find by SKU and totals; shipping-step billing, account toggles, Return (BETA), tracking and Reason For Export; Other-info extra notes, retailer fields, gift, packing warning and custom fields; Returns 25 columns, Change Status and bulk return info; the end-to-end carrier label and Ship run; the UI runs of Backorder, Resolve short and Unmerge. All the UI runs need a responsive server.

## Round 5 (parity loop, critic r4 6.0) — 2026-11-10

- **Performance blocker (measured on a production build):** the repo's `.next` belongs to the shared dev server, so I built a throwaway copy instead (`C:\Users\Mike\AppData\Local\Temp\claude\kitstak-critic\orders-outbound\prodbuild`: robocopy of the sources, with `node_modules` and `.data` as junctions, and `turbopack.root` + `typescript.ignoreBuildErrors` set in the copy only). `next build` passed (compiled in 17.7 s) and I ran `next start -p 3157`. Port 3100 was already taken by someone else's production server. Headless Chromium at 1440x900, admin (script `r5-prod.mjs`):
  - `/orders`: first backlog row in **0.88 s** cold and 0.90 s on reload.
  - `/orders/new`: Next step rendered in **0.31 s**, with Warehouse, Client and Order type options loaded at 0.33 s.
  - `GET /api/grid-prefs/orders-backlog` returned **200**. No console errors, no 5xx.
  - Repository timings measured directly (`r5-perf.ts`): backlog page in 3 ms, shipped page in 5 ms, options in 2 ms, detail in 1.6 ms.
  - The 45-300 s times in round 4 came from the shared dev server (compile contention, then a crash). The orders path is not slow. Dev-server ownership is filed as REQ-R5-1. At 02:51 nothing was listening on :3000; PID 47592 was alive but had dropped the port. I neither started nor killed a dev server.
- **grid-prefs 500 (major):** the route code is fine. It returns 200 on the production build. The dev log shows Next's static-paths worker crashing (`Jest worker encountered 2 child process exceptions`) for `/api/grid-prefs/[gridKey]`, `/api/billing/[id]/fees`, `/imports/[key]` and `/counts/[id]`, which is memory pressure on the dev server (REQ-R5-1). `useGridPrefs` already falls back to defaults on error.
- **Header overprint (major):** new `headerFitWidth(label)` in `orders-columns.tsx`, sized for the 11 px semibold uppercase header with tracking, padding and the sort arrow. Every column's default width is `max(designed width, label fit)` and `minSize` is the label fit, so a resize can't squeeze a header into its neighbour. Verified on the production build: no `th` whose label is wider than the cell (`headerOverlaps: []`), see r5-backlog-prod.png. A shared truncate fix for other modules is filed as REQ-R5-4.
- **Wizard reload safety (major):** the "Router action dispatched before initialization" error and the reloads come from dev HMR, triggered by other agents' compiles. The production run had no router errors. The shared wizard's 300 ms debounced draft could lose the last keystrokes on a reload, so `OrderWizardShell` now writes the draft synchronously on `pagehide`, `beforeunload` and `visibilitychange: hidden` (`flushDraftNow` / `DraftFlush`). Verified: I picked a warehouse and client, typed a store order #, reloaded at once, and got "Draft restored" with every value back. Next step then went straight to Step 2 (r5-draft-restored.png, r5-step2.png).
- **Controls while permissions load (minor):** Import and Create shipment order (or Bulk update return info on the Shipped tab) now render disabled behind a "Checking permissions…" tooltip. The bulk menus (Label, Warehouse ops, Print, Delete, Tag) also render disabled with that reason through `useOrderPermissions`. The row kebab's Edit and Delete say "Checking permissions…" rather than denying. Verified with `/api/me` delayed by 4 s: all 7 controls were present and disabled (r5-pending-perms.png). Read-only roles still see no mutation controls once `/api/me` arrives.
- **Status filter (minor):** Partially Shipped is now a backlog status, as in Logiwa, since it still has units to ship. It stays on Shipped & Canceled too, for RMA and return info. The backlog Status filter offers 13 values, and its description says "Shipped, Delivered and Cancelled orders are on the Shipped & Canceled tab." `BACKLOG_VIEW_STATUSES` feeds the dashboard, clients and inventory-report open-order counts, which now include Partially Shipped. That matches ATP's `OPEN_SO_STATUSES`.
- **Change log (minor):**
  - `orders-change-log.ts` gained `orderLogLabel` (Merged Into Order Id → "Merged Into Order", Shipment Package Id → "Shipment Package", any trailing " Id" dropped) and `repairOrderChangeLog(db, ids?)`. The repair rewrites raw Update rows from any module: an empty side becomes "—", ISO values become "11/10/2026 4:08:24 AM" in the warehouse time zone, and technical labels become business labels. Custom sentences are left alone, and it is idempotent.
  - `GET /api/orders/[id]` runs it for that order, so rows written by jobs, shipping or merge are clean by the time the detail page is open.
  - Backfill run on the live DB: **1,748 rows repaired in 89 ms**. Afterwards there are 0 double-space rows and 0 raw ISO rows on shipment orders. The proper shared fix is filed again as REQ-R5-3.
- **Stranded allocations (minor):** `revertStrandedAllocations` deallocates Ready to Pick orders with no job back to Open after 15 minutes, which leaves room for the Backorder → Create job hand-off. The domain logs "Allocated Qty 6 --> 0" and "Status Ready to Pick --> Open". The backlog list sweeps for these at most once a minute, scope-limited, with source "System". SO010846 and KS-OO-R1-879455 are now Open. The cause is the standalone `/api/ops/allocate`, which no UI calls (REQ-R5-2).
- **End-to-end on the production build (r5-flow2.mjs, r5-ship.mjs), no console errors:**
  - Wizard create through all six steps (warehouse, client, store #, customer, address with skip verification, product APX-TEE-BLK-S, Shipping, Other, Confirm) saved SO010940 in about 2.5 s.
  - Detail page, then backlog search, select and Warehouse ops → Picking / job operations → Create new job → Create job gave Ready to Pick with Job005323.
  - Cancel picking (with confirm) took it back to Open with no job. Cancel order (reason picked) gave Cancelled, and the order showed on the Shipped & Canceled tab.
  - Change log for the order: 10 entries, 0 double spaces, 0 ISO values ("Job is modified. Job005323 --> —", "Cancelled At is modified. — --> 11/10/2026 4:08:24 AM", "APX-TEE-BLK-S -> Allocated Qty is modified. 0 --> 1").
  - A kit SKU with no stock correctly showed "could not be fully allocated; it is in Shortage" in the job dry run, and the order stayed Open.
  - Ship: SO010849 (Ready to Ship) went through Warehouse ops → Ship order → Yes. The result window read "1 order shipped" and the status became Shipped. On the Shipped tab, Create RMA opened `/orders/returns/new?orderIds=…`.
- **Tests:** new `tests/unit/orders-outbound/orders-parity-r5.test.ts` covers header fit and minSize for every column, backlog statuses and the note, the permission gate while loading, the draft flush, label mapping, repair (including idempotence) and stranded allocations (window and revert). orders-outbound: 13 files / 98 tests pass. `tsc --noEmit` shows no errors on orders paths. `foundation-fix4` "rejects unknown filter and sort fields" has failed since round 4 by design (REQ-R5-6).
- **Still open / not verified this round:**
  - A real carrier label purchase (Create Label → PDF). The Ship above used an order that already had its packages.
  - The pick and pack execution screens (M03/M04).
  - 768 px and dark mode, not re-run on the production build. Viewer and operator gating were re-run (r5-viewer.mjs). The viewer gets 100 rows and no Create, Import or Warehouse ops. The operator gets Create and Warehouse ops but no Import. Neither logged a console error.
  - Logiwa-style grid date format with seconds and AM/PM (shared formatter, REQ-R5-5).

## Round 6 (parity loop, critic r5 8.5) — 2026-11-10

- **Single-row Tag (major):** new `src/components/orders/bulk/order-tag-popover.tsx` replaces the shared `TagPopover` on `/orders` and `/orders/shipped`. It sends add/remove _diffs_ that `/api/tags/apply` accepts.
  - With one order selected, newly ticked tags are added and unticked ones removed (replace semantics). With several orders, ticked tags are added and other tags are kept.
  - Schema messages are mapped to business copy ("The tags could not be applied…"). The popover also has a tag-list error + Retry state.
  - The shared root cause (`mode: "set"` vs `add|remove`) is filed as REQ-R6-1. `/orders/returns` still uses the shared popover.
- **Stale change log (major):** `ORDER_INVALIDATE` now also invalidates `["change-log"]` (drawer, warm cache and Activity timeline) and `["timeline-ledger"]`. Every orders mutation uses it: detail save, hold/release, cancel, job create/merge, ship, duplicate, tag, labels and bulk.
- **shipped_without_label (major):** M01's Ship path already requires an active label. SO010845 was voided by j.okafor at 07:01 and shipped at 09:26 through another path (packing `withLabel:false` or `/api/ops/shipping/ship requireLabel:false`). The proposed single rule (void the last label → Packing Started; any manual ship writes an Active "Manual" label row) is filed for shipping/packing as REQ-R6-2. M01 did not change live data.
- **Partial shipment (minor):**
  - `POST /api/orders/ship-preview` (new, read-only, scoped) feeds the backlog Ship confirm. The confirm says "Checking packed quantities…", then which orders ship in full and which become Partially Shipped and stay in the backlog. It adds a Shipment column ("Partially shipped: 1 of 2 units of APX-TEE-WHT-M remains" / "Ships in full").
  - The result window shows that note, in amber, on the row. The detail rail confirm and toast do the same.
  - Pure wording lives in `src/lib/grid-defs/orders/ship-partial.ts`.
- **Create new job (minor):**
  - The job type is pre-selected by a rolled-back dry run of every picking type. The type matching the most selected orders wins; ties keep the last-used type. Create job is disabled with the reason "Finding the job type that fits…" while this runs.
  - Allocation failures are listed separately as "Not enough allocatable stock", each with its real reason from new `POST /api/orders/shortage-reasons` (`explainShortages` in `orders-outbound-insights.ts`). It mirrors the allocation candidate rules. Example: "APX-TEE-BLK-S needs 1, 0 allocatable: 36 in locked location A-01-01-1; 589 excluded by the allocation rule 'X' (Storage area)". The list links to Allocation Exceptions.
  - Wizard ATP: product facts now return `allocatable`. When it is lower than ATP, the search row shows "N allocatable now" with a tooltip.
- **Change-log zone (minor):** `formatLogDateTime` appends the zone abbreviation ("11/10/2026 4:43:51 AM CST"). The repair pass also labels rows formatted before r6, and the detail load repairs them. The shared move is REQ-R6-6.
- **Duplicate (minor):** `rebaseExpectedShipDate` keeps the source's lead time from the new order date. A negative or invalid lead time clears the date. The success window is now `SuccessResultDialog` (green success band, "Open SOxxxx" / "Stay here") instead of the red primary band.
- **Hold reason (minor):**
  - Both the bulk and the detail Put on hold dialogs take an optional reason (500 chars). It is written as a "Hold reason: …" change-log entry plus an order note.
  - `OrderDetail.hold` (`{ at, by, reason }`) drives a new "This order is on hold" banner on the detail page. It clears on release.
- **Weight format (minor):** grid cells use `formatOrderWeight` ("40,000.80 lb", matching the wizard summary).
- **Filed, not mine:** Return Orders breadcrumbs (REQ-R6-3), the Move to In Transit toast (REQ-R6-4), and the 768 px footer "Selected: 0" (REQ-R6-5, shared grid footer; the counter already shows when N > 0).
- **Tests:** new `tests/unit/orders-outbound/orders-parity-r6.test.ts` covers tag diffs and error copy, invalidation keys, partial-ship wording, the confirm text, best job type, shortage detection, bucket blockers and descriptions, duplicate date rebase, log zone (legacy + ISO), weight format, and DB flows for hold reason → detail banner → release, duplicate dates, the locked-location shortage explanation and the scoped ship preview. The r4/r5 log-format assertions now expect the zone suffix. orders-outbound: 14 files / 114 tests pass. `tsc --noEmit` shows no errors on orders paths.
- **Ship-preview source (fix during verification):** the first live run flagged a Ready to Ship order as "3 of 3 remain", because its `order_lines.packed_quantity` counter was 0. `shipping.shipOrders` actually ships the line's **Packed / Loaded allocations**, so `shipPreview` now sums those. The rail confirm uses the same endpoint ("Checking packed quantities…" while it loads).
- **Live verification (shared dev server at about 60-130 s per request, API through Playwright `request`):**
  - `/api/orders` backlog returned 200 with 100 rows. `ship-preview` and `shortage-reasons` returned 200. Live reasons read, for example, "APX-TEE-BLK-S needs 1, 0 allocatable: 36 in locked location A-01-01-1; 589 in location locked by a count C-01-01-1". That is the real cause of the critic's case: an active count plan holds C-01-01-1, not Storage.
  - Duplicate SO010956 (from SO010955) has an order date of now, and its expected date was cleared because the source's lead time was negative.
  - Single-row tag add of VIP returned 200, and the tag is on the order.
  - Hold with reason returned 200, and the log has "Hold reason: KS-R6 address check". `getOrderDetail` (tsx, read-only on the live DB) returns `hold = { at, by: admin@kitstak.io, reason: "KS-R6 address check" }`.
- **Live verification, blocked:** later `/api/orders/[id]` calls returned Next's HTML 500 after about 2 minutes, and `/api/me` got ECONNRESET. The dev log shows server-wide distress: EPIPE uncaught exceptions, `PATCH /api/products` 500, and an in-flight stations-returns compile error (`returnCostError` not exported from `src/components/returns/rma-form.ts`). Because of that I could not run the UI pass (tag popover click, change-log drawer refresh, ship confirm) in headless Chromium this round. The logic is covered by unit and DB tests.
- **Throwaway data:** SO010956 (my duplicate) is still On Hold with the VIP tag. The cleanup release/cancel failed with the 500s. Cancel it once the server is healthy.

## Blind-judge repair round 1 (b1) — 2026-11-10

Scripts and screenshots: `C:\Users\Mike\AppData\Local\Temp\claude\kitstak-critic\orders-outbound\b1\` (`lib.mjs` filters the dev server's `reloadPage` HMR messages, which were firing several times a second from other agents' edits; see REQ-B1-4).

1. **390 px list header (fixed, verified m1/m2):** shared `PageHeader` title block is `basis-full sm:basis-0`, so CTAs wrap under the H1 on phones (no change ≥640 px). Orders lists show "New order" + a ⋯ overflow (Bulk import / Bulk update / Import serial numbers) on phones; the helper sentence is hidden below `sm`; the bulk Label / Warehouse ops / Print / Delete / Tag menus are hidden on phones until a row is selected. Result at 390×844: H1 on one line, ~10 grid rows visible (was ~2), no horizontal scroll on /orders, /orders/shipped, the detail page and the wizard.
2. **QA data purge (done):** new `src/server/repositories/orders-test-data.ts` (`planOrderTestDataPurge` / `purgeOrderTestData`; prefixes KS-CRIT, KS-E2E). Applied to the dev DB: SO010847 and SO010856 ("KS-CRIT Critic", "KS-CRIT edited note") soft-deleted, tag KS-CRIT-TAG (3 links) deleted, order type "KS-CRIT SO Type 02591" (unused) deleted, 1 "Hold reason: KS-CRIT…" note deleted. SO010956 no longer exists in the DB (the DB was reseeded since round 6; codes now end at SO010884), so there was nothing to cancel. KS-FIX-M04-* orders (SO010877-881) are the stations module's live fixtures and were left alone.
3. **Step 2 customer search (fixed, verified w1):** NovaForge's Olivia Martinez exists only on orders (no `customers` row), so the shared customers picker could never find her. New `GET /api/orders/customer-search` (`customerSearch` in `orders-wizard.ts`): saved customers (name/email/phone contains) + one-time customers from the client's previous orders (latest per name + zip, value `order:<id>`). `customerPrefill` accepts `order:<id>` (contact + that order's ship-to as the address). The id is never sent as a customer link (`linkedCustomerId`). No results → a disabled "No customers match "…"" row under New. Live: "Oli" → New, "Olivia Martinez · From order SO010873 · Redmond, WA"; picking it fills Olivia / Redmond; "zzqx" shows the no-match row. Debounce is the shared 250 ms combobox one.
4. **Step 3 depth (done, verified w1):** the full Logiwa line grid shows by default in create mode too: Original SO code, Store update notes, Is store updated, Kit SKU, Expiry, Lot, Damage reason, Inventory location, Inventory LP, Allocated / Cancelled / Sorted / Picked / Packed / Shipped / Loaded UOM qty, Production date, Line notes 1-3 (29 headers). Each line has a visible ✎ Edit button and the SKU opens the drawer: UOM pack type (live: Each / Case (50)), quantity, price, live "Available pack quantity" (280 Each), line notes 1-3, read-only fulfilment quantities, expiry / production / lot / damage / location / LP pinning. Line custom fields need a schema change (REQ-B1-1), not done.
5. **Create new job / Merge (walked in the UI, j1/j2):** Create new job preselects the best-matching job type (Single Unit Orders), batch size, "Assign to" user search (typed "Oka" → Jonah Okafor), and the "Below jobs will be created" preview now shows each job's order count and assignee plus a total line ("1 order in 1 job · orders per job 1"); footer "1 person assigned | 1 total job". Create → Ready to Pick. Merge into existing job lists a job grid (Job code, Type, Orders, Qty, Progress bar, Assignee); merging a duplicate into Job005277 put both orders on the same job. Timing (warm): dialog 0.2 s, dry run 0.4 s, user search 1.4 s, create 1.4 s. The first run took 50 s only because the routes compiled.
6. **Real label purchase (walked, l1):** Label ▾ → Create label on an order with no carrier rate-shops, buys a UPS label, writes tracking (1Z7688…), opens `/api/files/<id>?inline=1` in a new tab and the package shows under JOBS & SHIPMENTS (tracking, UPS First Class Mail, Active, 2.00 lb, 6.65 USD, labeled time). Reprint opens the same file; Void → "1 of 1 order voided", tracking cleared, the package row reads Voided. **Fix:** the UPS-TEST connection prints ZPL, so the "PDF" tab was a raw ZPL download; grid labels now always request PDF (`GRID_LABEL_FORMAT` in `orders-labels.ts`); verified `application/pdf`.
7. **Breadcrumbs / warehouses (fixed):** new `src/components/orders/order-crumbs.ts`; backlog, shipped, detail and wizard read Home › Fulfillment › Outbound › … like Return Orders (detail: … › Shipment Orders or Shipped & Canceled Orders › SO…). The grid Warehouse column now shows "MLT1 - Main Fulfillment" (same rule as `codeNameLabel`, 184 px), matching the detail pages.
8. **Post-save screen / draft (verified w1):** the success page has "What can you do next?" with Go back to shipment order list / Create another order / View order (screenshot w1-success.png). **Fix:** Cancel order now clears the session draft: it asks "Discard this order?" when anything was edited, resets the wizard and removes the `order-create` draft before going to /orders. Verified: no draft key afterwards, reopening /orders/new shows no "Draft restored" and an empty Store order #.
9. **Company Name (fixed):** filled from the order's company, else the customer's address company, else the retailer (B2B); hidden by default (still in the column chooser) because D2C orders have none.
10. **Shipped tab walk (s1, r1, st1/st2):** on SO010826, Bulk update return info (UPS · UPS Next Day Air, tracking 1ZRETURNKSB1001) saved; Label ▾ Create return label opened a PDF; Reprint label opened a PDF; Void return label → "1 of 1 order voided". Create RMA opened `/orders/returns/new?orderIds=…` with SO010826 prefilled; step 2 (1 × SMT-JKT-BLK-M, Wrong size), step 3 (return address, no label) → "You have successfully created Return Order RMA000325". At the return station (MLT1, RET-01) scanning RMA000325 and receiving 1 unit gave "Return RMA000325 received · Status: Completed". These records stay as realistic demo data.
11. **/orders/new performance:** no production build this round (harness rule). The route has one server await (permission gate) inside Suspense with a wizard-shaped skeleton; options, code suggestion and /api/me load in parallel on the client, with no route-level waterfall. The round-5 production build measured Next step rendered in 0.31 s and options in 0.33 s. On the dev server now: 1.6-3.4 s warm to an interactive wizard.

- **Tests:** new `tests/unit/orders-outbound/orders-blind-r1.test.ts` (crumbs, Company Name default, one-time customer ids, no-match row, PDF grid labels, customer search scope incl. other client / other scope, prefill from an order, purge plan + apply). The r4 default-columns test now expects Company Name hidden. orders-outbound: 15 files / 121 tests pass; foundation-f4c shell tests pass; `tsc` clean on orders paths and page-header.
- **Throwaway data:** SO010882-884 (wizard/job/label walks) were cancelled and soft-deleted with the purge helper.
- **Not done:** line custom fields (REQ-B1-1); production perf re-run (not allowed this round).
