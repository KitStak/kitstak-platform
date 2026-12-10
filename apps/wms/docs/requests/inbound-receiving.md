# Shared-change requests — M05 inbound-receiving

## REQ-1 — PO state machine: allow `Receiving → Started`

- **File:** `src/server/domain/state-machines.ts` (purchaseOrder) and/or `src/server/domain/ledger/receipts.ts` (`applyPoReceipt`).
- **Change:** either add `Started` to `Receiving`'s edges, or have `applyPoReceipt` move a Pending PO to `Started` (not `Receiving`) on its first receipt.
- **Reason:** the spec (03-inbound, BUILD_PLAN M05 §4) says a partial receive leaves the PO **Started**. The ledger currently marks it `Receiving` inside the transaction, and there is no `Receiving → Started` edge. M05's `settleStatus` (`src/server/repositories/purchase-orders-receive.ts`) validates `preStatus → Started|Completed` through the machine and persists the result; once this lands it can transition normally.
- **Status:** applied (F-patch 2026-11-06): `purchaseOrder` machine now has `Receiving -> Started` (`Receiving: ["Started", "Completed", "Cancelled"]`); `settleStatus` can transition normally.

## REQ-2 — Domain function to create license plates

- **File:** `src/server/domain/` (new `licensePlates.create(tx, ctx, { warehouseId, lpTypeId, locationId?, clientId? })`).
- **Change:** create an LP with `sequences.nextLpNumber`, status Empty, and write a change_log Create row.
- **Reason:** the Receive Items drawer lets the user "create new LP from an LP type, auto-numbered". `license_plates` belongs to M10. M05 uses a TEMP adapter (`createLicensePlate` in `purchase-orders-receive.ts`) that does exactly this until the function exists.
- **Status:** applied (F-patch 2026-11-06): `licensePlates.create(tx, ctx, { warehouseId, lpTypeId, locationId?, clientId? })` in `src/server/domain/license-plates.ts` (exported as `licensePlates` from `@/server/domain`): validates the LP type / location warehouse, numbers with `sequences.nextLpNumber`, status Empty, change_log Create ("License Plate LP… is created.").

## REQ-3 — `RecordReceiptInput.damageImageFileId`

- **File:** `src/server/domain/ledger/receipts.ts`.
- **Change:** accept `damageImageFileId?: string | null` and store it on the receipt row.
- **Reason:** Receive Items captures a damage photo per line. M05 currently patches the receipt row right after `recordReceipt` (TEMP adapter, same file as above).
- **Status:** applied (F-patch 2026-11-06): `RecordReceiptInput.damageImageFileId?: string | null`, stored on the receipt row.

## REQ-4 — Print renderers for `purchase-order-list` and `po-billing-charges`

- **File:** `src/server/print/catalog.ts`, `src/server/print/render.ts` (+ template).
- **Change:** register renderers so the shared PrintOptionsModal can preview/print the PO document and PO billing charges.
- **Reason:** both catalog entries have `renderer: null`. M05 serves them itself meanwhile: `GET /api/purchase-orders/documents?ids=` (PDF via `PdfWriter`) and `GET /api/purchase-orders/[id]/billing-charges` (xlsx). Template code to lift: `src/server/repositories/purchase-orders-print.ts`.
- **Status:** applied (F-patch 2026-11-06): record-based templates in `src/server/print/templates/purchase-order.ts` (`purchaseOrderRecordSchema` / `poBillingChargesRecordSchema`, lifted from `purchase-orders-print.ts`), registered for `purchase-order-list` and `po-billing-charges` (PDF) in `render.ts` / `catalog.ts`. M05 builds the records (header, vendor, lines / charges) and calls `POST /api/print`; the dedicated M05 endpoints can stay as they are.

## REQ-5 — `src/components/products/product-create-drawer.tsx` stub is missing

- **File:** `src/components/products/product-create-drawer.tsx` (stub-handoff table, owner M09).
- **Change:** create the stub (Product Category chooser drawer) so M01/M05 can import it.
- **Reason:** "Create New Product opens M09's drawer". M05 renders a local adapter (`src/components/receiving/product-category-drawer.tsx`) with the same three category cards linking to `/products/new?category=…` in a new tab.
- **Status:** landed. M05 now imports `ProductCreateDrawer` from `src/components/products/product-create-drawer.tsx` in step 2, and the local adapter is gone.

## REQ-6 — Change-log labels for purchase orders, PO lines and vendors

- **File:** `src/server/domain/change-log.ts`.
- **Change:** `ENTITY_LABELS`: `purchase_order_line: "Purchase Order Line"`, `vendor: "Vendor"`. `ENTITY_FIELD_LABELS.purchase_order`: `poDate: "PO Date"`, `poType: "PO Type"`, `receivedAt: "Actual Receiving Date"`, `completedAt: "Completed Date"`, `cancelledAt: "Cancelled Date"`, `plannedReceivingDate: "Planned Receiving Date"`, `plannedArrivalDate: "Planned Arrival Date"`, `actualArrivalDate: "Actual Arrival Date"`, `purchasePrice: "Purchase Price"`, `totalQuantity: "Total Quantity"`, `statusChangeReason: "Status Change Reason"`. `ENTITY_FIELD_LABELS.purchase_order_line`: `unitCost: "Price Per Item"`, `receivingLocationId: "Receiving Location"`. Also a `recordLineCreate/recordLineDelete` helper (line-level Create/Delete rows with parent ids); M05 logs line creates/removals as `Ordered Qty '' --> n` meanwhile.
- **Reason:** humanize() produces "Received at" instead of Logiwa's "Actual Receiving Date".
- **Status:** applied (F-patch 2026-11-06): labels added in `src/server/domain/change-log.ts` (`purchase_order_line`, `vendor`, the 11 PO fields, `unitCost`, `receivingLocationId`) plus `recordLineCreate` / `recordLineDelete` (line-level Create/Delete rows with parent ids). `*Id` values are also resolved to names now (see orders-outbound REQ-8).

## REQ-7 — PO serial pre-advice table (Import Serial Numbers / Remove Serial Number)

- **File:** `src/server/db/schema/inbound.ts` + migration.
- **Change:** `purchase_order_serials (id, purchase_order_line_id → purchase_order_lines, serial text, created_at, created_by, unique(line, serial))`.
- **Reason:** Logiwa's "Import Serial Numbers" pre-advises serials per PO line and "Delete ▾ Remove Serial Number" clears them. There is no table to store pre-advised serials. Until it lands the `po-serials` handler stays a stub and the bulk item is disabled with a reason tooltip.
- **Status:** applied (F-patch 2026-11-06): `purchase_order_serials (id, purchase_order_line_id -> purchase_order_lines, serial, created_at, created_by, unique(line, serial))` in `src/server/db/schema/inbound.ts`, migration `drizzle/0001_tan_ultimatum.sql`, applied to the live DB. Export `purchaseOrderSerials`.

## REQ-8 — `scripts/verify-data.ts` uses removed legacy exports

- **File:** `scripts/verify-data.ts` (pre-foundation script).
- **Change:** delete it, or switch to `listPurchaseOrders(db, auth, query)` / `getPurchaseOrder(db, scope, id)`.
- **Reason:** M05 replaced the legacy `getPurchaseOrderDetail()` / one-argument `listPurchaseOrders()`; tsc reports the script.
- **Status:** applied (F-patch 2026-11-06): `scripts/verify-data.ts` deleted (unreferenced; `npm run db:verify` uses `scripts/verify-ledger.ts`). Full `tsc --noEmit` is clean.

## REQ-9 — GridToolbar: let the filter group wrap instead of sliding under `trailing`

- **File:** `src/components/grid/grid-toolbar.tsx` (line ~106).
- **Change:** the left group is `flex min-w-0 flex-1 flex-nowrap`. Below about 1100px, Filter and Views slide underneath the trailing bulk buttons (seen on `/receiving` at 800px: Tag sits over Filter, Label over Views). Give the left group `flex-wrap` (or a `basis-[28rem]` so the outer `flex-wrap` moves `trailing` to its own row).
- **Reason:** every grid with a `trailing` slot overlaps at tablet widths. M05 shows bulk buttons icon-only below `xl` meanwhile.
- **Status:** applied (F-patch 2026-11-06): left group of `GridToolbar` gets `basis-[28rem]`, so the outer `flex-wrap` moves `trailing` to its own row instead of overlapping Filter / Views.

## REQ-10 — `ProductSearchAdd` drops every result from `/api/pickers/products`

- **File:** `src/components/shared/contracts.ts` (`productPickSchema`), or `src/server/repositories/platform-pickers.ts` (`products` picker).
- **Change:** the route returns picker options `{ id, label: sku, sublabel: name, meta: { clientId, name, uom, imageUrl, isKit } }`. `productPickSchema` expects `{ id, sku, name, imageUrl, atp, uom, clientId }`, so `parseList` fails on the whole array and the UI says "No products match" even for an exact SKU. Two ways to fix it:
  - Add a `z.preprocess` in `productPickSchema` that maps `label → sku`, `meta.name ?? sublabel → name` and lifts `meta.*`.
  - Or add a `shape=pick` mode to the products picker that returns the `{ sku, name, atp, … }` shape, with ATP when `warehouseId` is given.
- **Reason:** found in the browser walk. Searching `CPL-BAG-MED-12` in `/receiving/new` step 2 shows no results even though the API returns the product. The same component is used by `src/components/orders/wizard/step-products.tsx` (M01), so the shipment order wizard is affected too.
- **Adapter:** M05 uses `src/components/receiving/wizard/po-product-search.tsx`, which maps the picker shape and has no ATP column (POs don't check ATP). Swap back to `ProductSearchAdd` once this lands.
- **Status:** applied (F-patch 2026-11-06): `productPickSchema` (`src/components/shared/contracts.ts`) now preprocesses the picker option shape (`label -> sku`, `meta.name ?? sublabel -> name`, `meta.*` lifted), so `ProductSearchAdd` lists `/api/pickers/products` results. ATP stays empty unless the picker sends `meta.atp`.

## REQ-11 — Wizard: let a step disable Next

- **File:** `src/components/ui/wizard/wizard-types.ts` and the Wizard footer.
- **Change:** add an optional `canProceed?: (values: T) => boolean | string` to `WizardStep`. When it returns false or a reason string, Next is disabled and shows a DisabledReason tooltip.
- **Reason:** the M05 spec says "Next stays disabled while there are no lines." Today Next is clickable, and the step schema then blocks it with the inline error "Add at least one product". That is functionally correct but doesn't match the spec. M05 will pass `canProceed: (v) => v.lines.length > 0 || "Add at least one product"` once it lands.
- **Status:** applied (F-patch 2026-11-06): `WizardStep.canProceed?: (values) => boolean | string`; Next is disabled with a DisabledReason tooltip (string, or "Complete this step to continue" for `false`), and Enter does not advance. Helper `proceedReason(step, values)` exported from `wizard-types.ts`.
- **Foundation pass 1 (2026-11-09):** verified all REQs above are DONE (pass 1); no further shared change pending.

## Round 2 requests

- **REQ-R2-1 (shared `src/components/shared/print-options-modal.tsx`, F4.4):** add the Logiwa "Use as Line Quantity" toggle (default off). Pass it to the caller via an `onOptions`/`lineQuantity` flag. When it is off, print Print Quantity labels per line; when it is on, print one label per unit of the line. M05 will then add `?perUnit=1` to `/api/purchase-orders/labels`.
- **REQ-R2-2 (shared `src/components/ui/wizard.tsx`):** add an opt-in `nextDisabledUntilValid` step flag. It disables Next Step until the step schema passes, with errors shown on blur. Logiwa PO Step 1 works this way: "Order code is required."

## Foundation notes (pass 2) — for M05

- All REQs above DONE (pass 2, re-verified). `tests/unit/inbound-receiving/po-lifecycle.test.ts` is flaky: `getPurchaseOrder` sorts lines by `createdAt, sku`. Both lines are usually inserted in the same millisecond, so `MLT-GADGET-02` (4 ordered) sorts before `MLT-WIDGET-01` (10 ordered). Then `po.lines[0]` / `po.lines[1]` swap, and "cancel receipt reverses inventory" and "requires an explicit confirm to over-receive" fail ("Only 4 remaining on this line…"). Fix in M05: keep entry order (e.g. `orderBy(asc(line.createdAt), asc(line.rowid))` or a line number), or have the tests pick lines by `productId`.

## Round 2 requests (parity loop, 2026-11-09, pass 2)

- **REQ-R2-3 (shared `src/server/domain/state-machines.ts`, `purchaseOrder`):** add the re-open edge `Completed: ["Started"]`. Logiwa's "Change Purchase Order Status" modal can move a Completed PO back to Started. This re-opens the order: Completed and Actual Receiving are cleared, the change log records it, and receipts can be cancelled again. The `Completed` guard message would then apply only to edits and to the other targets.
  - M05 is ready for this. `statusChangeStamps()` in `purchase-orders-commands.ts` already clears `completedAt` and `receivedAt` on Completed → Started, and the status modal enables the Started pill as soon as `allowedStatuses` includes it. Both are unit tested.
  - Until the edge lands, the pencil on a Completed PO is disabled with "A completed purchase order can't change status."
- **REQ-R2-1 and REQ-R2-2 above are still open.** REQ-R2-2 is no longer needed for M05: the PO wizard now uses `canProceed` with the step schema. Next stays disabled until the step is valid, the first issue is shown as the tooltip, and errors appear on blur.

## Round 2 requests (critic round 1 fixes, 2026-11-09, pass 3)

- **REQ-R2-4 (shared `src/server/domain/change-log.ts`, `formatValue` / `recordUpdate`):** date and datetime fields are logged as raw ISO strings. For example, a purchase_order entry reads "Actual Receiving Date is modified. --> 2026-11-10T02:51:07.845Z", with a double space and an empty from-value.
  - Format values whose field is a known date/datetime column (`poDate`, `receivedAt`, `plannedReceivingDate`, `plannedArrivalDate`, `actualArrivalDate`, `expiryDate`, `productionDate`, …) as `YYYY/MM/DD h:mm AM`, in the warehouse timezone when one is known and in UTC otherwise.
  - Write an empty value as `—` in the message, so it reads "Actual Receiving Date is modified. — --> 2026/11/09 9:51 PM".
  - M05 passes raw row snapshots and does not pre-format them, so stored `fromValue` and `toValue` stay machine-readable.
- **REQ-R2-5 (shared `src/components/ui/wizard/wizard.tsx`):** add an optional `readOnly` prop. It would hide the rail Save and footer Save, disable step clicks, and show 100% as "View only".
  - M05 currently works around this. Roles without `inventory.purchase_orders.edit` get a separate read-only review (`ReadOnlyPo` in `po-wizard.tsx`) instead of the wizard.
- **REQ-R2-6 (shared pickers, `LocationPicker` / Combobox popover):** when the location popover is open, the first click on a drawer footer button only closes the popover, and the button needs a second click.
  - This is probably the "Receive never posted" report. The critic clicked Receive once while the picker was open.
  - Requested fix: let the outside pointer-down pass through (`modal={false}`, or no `onPointerDownOutside` preventDefault).

## Round 2 requests (critic round 1 score 6.8, pass 4 — 2026-11-09)

- **REQ-R2-7 (BLOCKER, M13 `src/server/repositories/reports-receiving.ts`, `poReceivingSql`). PO Receiving Report UOM quantities are wrong.**
  - **Agreed meaning:** `purchase_order_lines.uom_quantity` is the **pack ratio** (UOM units per one ordered pack), not ordered × ratio. M05 writes it that way (`packRatioOf`), as do the PO import, the seed (`caseQty`), `domain/atp.ts` (`(ordered - received) * l.uom_quantity`) and `products-detail.ts` (`ordered_quantity * uom_quantity`). M05 will keep this meaning. `receipts.uom_quantity` is already the total units of the receipt.
  - **Change:** replace `COALESCE(NULLIF(l.uom_quantity, 0), l.ordered_quantity) AS po_uom` with `l.ordered_quantity * COALESCE(NULLIF(l.uom_quantity, 0), 1) AS po_uom`. `rcv_uom`, `difference` and `hasDifference` then follow.
  - **Check:** KS-CRIT-PO-13012 ESP (10 ordered, 6 received) gives PO UOM 10, received 6 and difference -4, shown as a red pill. MED (20 ordered, 0 received) gives -20. A Case(12) line of 2 gives PO UOM 24.
- **REQ-R2-8 (M13 `reports-receiving.ts` plus the `PO_RECEIVING_DEF` status filter options).** The report leaks the raw status: it shows `po.status AS "poStatus"`, which is "Receiving". Map it to the display status the same way M05 does: `CASE WHEN po.status = 'Receiving' THEN 'Started' ELSE po.status END`, or `displayPoStatus()` from `@/lib/grid-defs/receiving/purchase-orders`. Apply the same mapping to the filter value set, which should be Pending / Started / Completed / Cancelled. Note that M05 has repaired the 5 seeded POs that were stuck in "Receiving" (see REQ-R2-9), so live data no longer contains it. The mapping is still needed for safety.
- **REQ-R2-9 (foundation `src/server/db/seed/inbound.ts` and `src/server/db/seed/verify.ts`).** Seeded POs with plan status "Receiving" keep the ledger's transient `Receiving` status even when every line is fully received. Examples are PO002231/2232/2223/2230, which were 100% received but not Completed.
  - **Seed:** after `scheduleLineReceipts`, settle the PO the way receiving does. Call `settleStatus(tx, ctx, poId, po.status, lastReceiptAt)` from `@/server/repositories/purchase-orders-receive`, or simply `repairPoStatusDrift(tx, ctx)` from `@/server/repositories/purchase-orders-integrity` once at the end of the inbound schedule.
  - **db:verify:** add the invariant "no PO is fully received but not Completed, and none persists as `Receiving`". `poStatusDrift(db)` in `purchase-orders-integrity.ts` returns exactly those rows: `{ id, code, status, expected, ordered, received }`. Map each one to an issue `po-status-drift`.
  - The live dev DB was repaired once with `repairPoStatusDrift`: 4 POs became Completed and PO002227 became Started, each with change-log rows. The source is "Data repair (M05)".
- **REQ-R2-10 (shared `src/components/ui/wizard/wizard.tsx` + `wizard-rail.tsx`).** Add `railStatus?: (values, { percent }) => { label?: ReactNode; percent?: number }` so a page can show the real lifecycle in the ring on edit, e.g. "Started · 6 of 30 received", instead of "Ready to save" at 100%.
  - `WizardRail` already accepts `statusLabel`; `Wizard` just doesn't pass it through.
  - M05 meanwhile shows the lifecycle in the Summary card, which has a status pill, received/open and actual receiving date.
- **REQ-R2-11 (shared `src/components/ui/wizard/use-wizard.ts`).** Optional resolver mode: `useForm({ mode: "onTouched" })` has no resolver, so no field shows a blur error until Next.
  - M05 works around this with `useBlurValidation(form, detailsStepSchema, fields)` (`src/components/receiving/wizard/use-blur-validation.ts`), which validates touched fields against the step schema.
  - Other wizards (M01 orders, M03 jobs…) would get Logiwa's "X is required." on blur for free if the wizard did this centrally, e.g. with a `blurValidate: true` step flag that runs the step schema for touched fields.
- **REQ-R2-12 (M10/foundation `src/server/domain/putaway.ts` performance).** `/api/purchase-orders/[id]/suggest` took about 14 s under dev-server load. `suggestLocations` builds `locationStats` for every location in the warehouse, then runs `assertLocationAccepts` per candidate.
  - Suggestions: precompute stats once per request with indexed queries; stop after `limit` accepted candidates instead of filtering the whole set; cache `loadRules` per warehouse.
  - M05 now prefills the default receiving location at once and shows "Checking putaway rules…" progress, so the drawer is usable while this runs.
- **REQ-R2-1 (Print Options "Use as Line Quantity") is still open.**

## Round 2 requests (round 3 additions, 2026-11-09)

- **components/ui/info-tip.tsx (shared):** the tooltip must open only on hover or focus of the (i) icon itself, and close on blur or pointer-leave. Today it stays open after tabbing past the field (critic: PO type tip covered the Client field).
- **components/ui/wizard/wizard.tsx (shared):** add an optional `nextPending?: (values) => boolean` (or a `pending` prop per step) so the Next button can show an inline spinner while a step's data loads (PO wizard Step 3 vendor grid).
- **components/ui/wizard/wizard-state.ts `validityPercent` (shared):** count a required step only when it is valid _and_ the user has visited it (or passed it), so the ring is deterministic (0% on an untouched Step 1, whatever the defaults are).

### Round 4 additions (2026-11-09)

- **REQ-R2-14 (ledger, foundation `src/server/domain/ledger/receipts.ts` `applyPoReceipt`):** stop writing `purchaseOrders.receivedAt = po.receivedAt ?? nowIso()` on every PO receipt. Actual Receiving Date is a completion stamp. M05's `settleStatus` owns it, and it now logs the pre-receipt value as empty to hide the transient stamp. Removing the write makes the stamp and its audit trail consistent at the source.
- **REQ-R2-15 (shared grid footer, `src/components/grid/grid-footer.tsx`):** at 768 px, "Export As Excel" wraps onto its own row below the pager. Lay the footer out as one compact row: icon-only export with a tooltip below `lg`.
- **REQ-R2-16 (shared `useLocalGrid` / `useApiQuery`):** expose a `prefetchGrid(qc, gridKey, path, query)` helper. M05 Step 1 can then warm the exact Step 3 vendor-grid cache entry, which today only warms the route and DB.
- **REQ-R2-17 (perf, shared):** in dev, `/api/purchase-orders?pageSize=100` takes 20 s cold and 4.3 s warm, and `/api/receipts` takes 6 s cold and 2.5 s warm, while the server is busy with other modules' compiles. Please add an index on `receipts(purchase_order_id, cancelled_at)` (foundation schema `inbound.ts`). It serves the list's correlated active-receipt count.

## Round 2 requests (round 5 additions, 2026-11-09)

- **foundation/nav**: add an "Inbound" top-level menu (or group heading) containing Purchase Orders `/receiving`, Receiving History `/receiving/history`, Vendors `/receiving/vendors`, Return Station and Return Orders; breadcrumbs for `/receiving/**` should read `Inbound › …` instead of `Inventory › Purchase Orders`.
- **foundation/ui wizard** (`src/components/ui/wizard`): render the `canProceed` string reason as visible inline text next to the disabled Next button (today it is only a tooltip).
- **foundation/auth catalog**: add a `Delete` action to the Vendors page permission (`settings.vendors.delete`); bulk vendor delete currently gates on `settings.vendors.edit`.
- **reports-analytics**: expose a PO Receiving Report (partial receipts) and a Labor Analytics receiving-performance drilldown route so M05 can link them from the PO list/History header.
- **perf (REQ-R2-17 follow-up)**: dev server latency is global — `/api/me` takes 3–5 s under concurrent agent compiles; please measure on `next build && next start` before attributing to module queries.

## Round 2 requests (round 3 parity loop: critic round 2 fixes, 2026-11-09)

- **REQ-R2-18 (shared wizard, `src/components/ui/wizard/wizard.tsx`):** the body/rail grid has no explicit column below `lg` (`grid … lg:grid-cols-[minmax(0,1fr)_300px]`). Its implicit `auto` track grows to the widest table's min-content, so any wide step table scrolls the whole page at 768 px. Use `grid-cols-[minmax(0,1fr)]` as the base and add `min-w-0` on the body card. M05 works around it with `WIZARD_GRID_FIT` in `po-wizard.tsx`.
- **REQ-R2-19 (ledger, `RecordReceiptInput`):** add `algorithmName` and `algorithmRuleName` and pass them to `add(... refs)`, so receipts stamp the putaway algorithm and rule on the Receiving transaction (Logiwa Transaction History: Algorithm Name, Algorithm Rule Name). M05 re-runs `putaway.suggestLocations` before posting. When the posted location is a suggestion, it updates the transaction row afterwards (a TEMP adapter in `purchase-orders-receive.ts`).
- **REQ-R2-20 (shared toaster, `src/components/ui/toaster.tsx`):** move the viewport to the top centre (`fixed top-4 left-1/2 -translate-x-1/2`), as Logiwa's solid banners do. Bottom-right toasts cover the primary wizard and drawer actions (Next, Receive, Save). M05 has shortened its line-added toast and dismisses it when Step 2 is left.
- **REQ-R2-21 (shared `src/lib/format.ts` `toDate`, plus inventory owner):** a bare `YYYY-MM-DD` string is parsed as UTC midnight, so every `DateCell dateOnly` and `fmt.date(day)` west of UTC shows the day before. Parse `/^\d{4}-\d{2}-\d{2}$/` as `new Date(y, m-1, d)`. This affects inventory, reports, orders and logs, which all show expiry dates. M05 passes `calendarDay()` (po-schemas) everywhere it renders a date-only value. Legacy instant expiry values in `inventory`, `inventory_transactions.from_expiry` and `to_expiry` need the same normalisation (M05 repaired `receipts` and `purchase_order_lines` with `repairCalendarDates`).
- **REQ-R2-22 (shared DataGrid):** add a right-edge scroll shadow or fade while columns overflow to the right (critic: at 1440 the PO list's last column is cut off with no cue that more columns follow).
- **REQ-R2-23 (shared `PrintOptionsModal`):** add the Logiwa "Use as Line Quantity" toggle and template cards (Default / Product Label). The description should count labels, not "records selected". M05 now offers "Product label" (line quantity) and "Product label · one per line" (`/api/purchase-orders/labels?perLine=1`), and its title names the PO and label counts.
- **REQ-R2-24 (imports page owner, `/imports/purchase-orders`):** the history grid header stops about 65 px short of the card edge. Also add an "Import Purchase Order Manual" or field-guide link next to the template download (Logiwa parity).
- **REQ-R2-25 (shared grid page-size control):** expose the 100/300/500/700/1000 options as a listbox with an accessible name (the critic could not open them headless).

## Round 2 requests (round 6 parity loop, 2026-11-10)

- **REQ-R2-26 (shared `src/components/ui/callout.tsx`):** the `info` variant uses `border-primary/25 bg-primary-soft text-primary`. Since the KitStak rebrand made primary red, every informational callout (the shared Wizard's "Draft restored" banner, among others) reads as an error. Map `info` to the info tokens (`bg-info-soft`, `text-info`, `border-info/25`), as `Badge tone="info"` already does. M05 can't fix this locally because the banner lives in `src/components/ui/wizard/wizard.tsx`.
- **REQ-R2-27 (shared `src/components/ui/wizard/use-wizard.ts`):** a draft restores transient form flags verbatim. M05's `codeChecking` (PO-number check in flight) came back `true` after a mid-check reload and blocked Next and Confirm. M05 now clears or re-runs the check itself (`StaleCodeCheckReset`, `useCodeCheck` mount effect). A generic `transientFields` option on `useWizard` (omitted from `writeDraft`) would stop other wizards hitting the same bug.
- **REQ-R2-28 (dev environment / foundation):** the dev server kept an old in-memory copy of `purchase-orders-receive.ts` for about 20 minutes after the file changed, even though the on-disk chunk was current. That stale copy wrote the round-5 "Actual Receiving Date date --> (empty)" entries. A recompile (touch plus edit) fixed it, and the real route now logs correctly (`tests/e2e/inbound-receiving/po-receive-audit.spec.ts`). Critics should re-verify server behaviour after a fresh compile or a production build.
- **REQ-R2-29 (shell nav owner):** add an Inbound top-nav group (Purchase Orders, Receiving History, Return Station, Return Orders, Work Orders) to match Logiwa. Purchase orders currently sit under Inventory.
- **REQ-R2-30 (reports owner):** add a PO Receiving Report (`/report/partial-receipt` equivalent) and Labor Receiving Performance drilldowns. M05 will link to them from the PO detail rail and from Receiving History once the routes exist. _(Round 7: `/reports/po-receiving` now exists and the PO Receipts panel links to it filtered by PO code; Labor Receiving Performance is still open.)_

## Round 2 requests (round 7 parity loop: critic round 3 fixes, 2026-11-10)

- **REQ-R2-31 (shared `src/components/ui/wizard/wizard.tsx` + `wizard-rail.tsx`):** let pages pass `statusLabel` and a `saveDisabledReason` override through `Wizard` to `WizardRail`. On edit, the rail should read the PO lifecycle ("Completed · 15/15 received") instead of "Ready to save". Save should be disabled with the reason "No changes to save" while the form is pristine. M05 now shows the lifecycle in `railTitle`, and Save on an unchanged form is a no-op with an info toast (no PATCH, no version bump). The "Ready to save" line and the live button are shared.
- **REQ-R2-32 (shared `src/components/grid/grid-footer.tsx` / `data-grid.tsx`):** hide the "Selected: N" counter when the grid has no selection column (`selectable={false}`), for example Receiving History.
- **REQ-R2-33 (shared `src/components/ui/dropdown-menu.tsx`):** grey a disabled item's icon too (`destructive` items keep `text-danger` on the icon today). When no `description` is given, show `disabledReason` as the sub-line. M05's own menus now drop `destructive` and put the reason in `description` while an item is disabled.
- **REQ-R2-20 (re-raised, shared toaster):** toasts are still bottom-right cards. Logiwa's latest UI uses solid top-centre banners (green, red or blue) with a bold title. Side by side, this is the most visible difference left on every M05 flow.
- **REQ-R2-34 (dev environment / imports route):** from about 06:40 to 06:52 UTC, every `/api/imports/*` call returned an empty 500.
  - The dev log says the `inventory-commands.ts` module factory "is not available" when `src/server/imports/handlers/inventory.ts` requires it. That is a stale HMR module in the shared route graph, the same kind of problem as REQ-R2-28. The registry loads cleanly under vitest.
  - Because of this, I could not exercise the live Import PO Serial Numbers upload.
  - Unit tests in `po-parity-r7.test.ts` cover the handler. The serial test in `tests/e2e/inbound-receiving/po-round7.spec.ts` should pass once the dev server restarts or the inventory module recompiles.
- **Grid density (note, no change needed):** every M05 grid defaults to the same `DEFAULT_DENSITY`. The PO list showed "Large" because the admin account saved that preference (`user_grid_prefs`: `purchase-orders` → Large, `po-wizard-vendors` → Large). History and vendors have no saved preference.

## Round 2 requests (round 8 parity loop: critic round 4 fixes, 2026-11-10)

- **REQ-R2-3 (status update):** M05 no longer waits on this request. `src/server/repositories/po-status-rules.ts` wraps `stateMachines.purchaseOrder` and adds `Completed → Started` for manual status changes, and the detail page's allowed statuses, the status modal and `applyStatus` all use it. The shared edge is still the clean home: once `Completed: ["Started"]` lands in `state-machines.ts`, the wrapper is a no-op union, and `PO_REOPEN_EDGES` can be deleted.
- **REQ-R2-26 (resolved):** `callout.tsx` `info` now uses the info tokens, so the wizard's "Draft restored" banner is blue. Thank you.
- **REQ-R2-31 (re-raised, shared `wizard.tsx` / `wizard-rail.tsx`):** this is still the only way to make the edit rail's Save button truly disabled while the form is unchanged. Proposed change: add the optional `Wizard` props `railStatusLabel?: ReactNode` and `saveDisabledReason?: string | null`, and pass them to `WizardRail` as `statusLabel` and `saveDisabledReason ?? wizard.saveDisabledReason`. In the meantime, M05 shows its own "All changes saved" / "Unsaved changes" status line in the rail summary through `onDirtyChange`, and Save on an unchanged form stays a no-op with an info toast.
- **REQ-R2-35 (shared `src/server/imports/registry.ts`):** the registry imports every module's handler eagerly. One broken or stale handler module (for example `handlers/inventory.ts` → `inventory-commands.ts`, see REQ-R2-34) turns every `/api/imports/*` call, including M05's `purchase-orders` and `po-serials`, into an empty 500. The import pages are reached from the PO list's Import ▾ menu. Please resolve handlers lazily per key, for example a `Record<key, () => import(...)>` or a try/catch per handler that marks only that definition unavailable, so one module can't take the others down. `po-parity-r8.test.ts` shows that both M05 definitions register and list an empty history.
- **REQ-R2-36 (dev environment):** in round 4 the critic saw `GET /api/grid-prefs/po-wizard-vendors` return 500, and `/receiving/[id]` fail with "Jest worker encountered 2 child process exceptions" before the whole :3000 server stopped answering. At 03:00 local time on 2026-11-10, the :3000 process (pid 47592, about 5.8 GB working set) still accepts connections but answers nothing. The grid-prefs route is a trivial select, so both failures come from the overloaded dev server, not from M05 code. M05 has reduced the detail route's client graph: `po-detail-page.tsx` no longer imports `po-list-page` or `receiving-history-page`, which pulled the whole DataGrid into the chunk. The action gates moved to `po-action-rules.ts`, and receipt cancel moved to `receipt-cancel.tsx`.

## Round 2 requests (round 6 parity loop: critic round 5 fixes, 2026-11-10)

- **REQ-R2-40 (foundation, `src/server/exports/grid-keys.ts` + `src/server/exports/providers.ts`): register the Putaway worklist export.** The putaway worklist (`/receiving/putaway`) is now on the shared DataGrid with grid key `putaway-worklist`, and the M05 provider file exists at `src/server/exports/providers/putaway-worklist.ts`. Please add:
  - in `grid-keys.ts`, under `// M05 — inbound`: `["putaway-worklist", "Putaway Worklist", "/api/putaway", "inventory.purchase_orders.view", "M05", "putaway"],`
  - in `providers.ts`: `import { exportProvider as putawayWorklist } from "./providers/putaway-worklist";` and the map row `["putaway-worklist", putawayWorklist],`.
    The page checks `GRID_KEYS.includes("putaway-worklist")`. Until both rows land, the grid footer shows the client-side "Export CSV" of the visible page instead of a dead Export As Excel. Once they land, it switches to Export As Excel automatically, with no M05 change.
- **REQ-R2-41 (shared, `src/server/repositories/platform-change-log.ts` line ~31): stable change-log order.** `listChangeLog` orders by `desc(changeLog.at), desc(changeLog.id)`. `id` is a random UUID, so a PO and its lines created in the same millisecond come back in random order. The critic saw "CPL-MUG-12OZ → Purchase Order Line is created." above "Purchase Order … is created.". Please break ties by insertion order, ascending: `.orderBy(desc(changeLog.at), sql\`${changeLog}.rowid ASC\`)`(SQLite rowid follows insert order). Events from one write (same`at`) then read in the order they happened: "Purchase Order … is created." first, then each line, the same as Logiwa. Distinct timestamps stay newest first.
- **REQ-R2-42 (shared, `src/components/layout/help-content.ts`, article `receive-po`): use the real PO statuses.** KitStaks has no "Open" or "Closed" PO status. Please replace `steps` with:
  1. "Open Purchase Orders and choose Create Purchase Order, or import POs from Excel (Import ▾)."
  2. "Add a line per SKU with the expected quantity. The new PO is Pending."
  3. "Receive on the PO detail page (Receive items, or Receive PO for a full receipt) or on a mobile device: scan the LP, then each SKU with its quantity, lot and expiry. The first receipt moves the PO to Started."
  4. "Put the received stock away from Receiving › Putaway. The putaway algorithm suggests the location; scan it to confirm."
  5. "The PO becomes Completed when every line is received. Cancel order short-closes a Started PO (the open balance is cancelled, received stock is kept). Short and over receipts show on the PO receiving report."
     Please also add `{ label: "Putaway", href: "/receiving/putaway" }` to its `links`.
- **REQ-R2-43 (shared, `src/components/ui/date-picker.tsx` `DateField`): expose the typed draft.** `DateField` keeps unparseable typed text visible and flagged `aria-invalid`, but it never tells the form. The form still holds the last committed date, so a submit can post a date different from the one on screen ("2027/06/304" shown, 2027-06-30 posted). M05 works around this locally: `DateF liveValidate` (in `src/components/receiving/fields.tsx`) mirrors the typed text into the form value, and the drawer schema rejects it. The proper fix belongs in `DateField`: an `onDraftChange?: (text: string, parsed: Date | null) => void` prop, or calling `onChange` with an invalid marker, so every form in the app gets it.
- **REQ-R2-36 (dev environment, still open):** this round, `/api/auth/csrf` on :3000 timed out after 60 s again (pid 47592, about 6.1 GB working set). The round's live checks therefore ran against an M05 production snapshot built from the current tree, under `%TEMP%\claude\kitstak-critic\inbound-receiving\prodbuild` (the same DB through a junction).

## Foundation round 2 pass (2026-11-10, shared-code owner)

- **DONE:** REQ-R2-1 / R2-23 (PrintOptionsModal `lineQuantityOption` "Use as Line Quantity" toggle, sent as `options.useLineQuantity`), REQ-R2-3 (state machine `Completed: ["Started"]`), REQ-R2-4 (change-log messages: "—" for an empty side, ISO date-times as "M/D/YYYY h:mm:ss AM TZ" in the record's warehouse zone; from/to stay machine-readable), REQ-R2-9 (seed settles fully received POs; `db:verify` reports `po-status-drift`; dev DB repaired: PO002223/2227/2230/2231/2232), REQ-R2-10 / R2-31 (`Wizard railStatusLabel` + `saveDisabledReason`), REQ-R2-15 (footer one row; Export icon-only below lg), REQ-R2-17 (`receipts_po_active_idx`), REQ-R2-18 (wizard grid base track `minmax(0,1fr)`), REQ-R2-19 (`RecordReceiptInput.algorithmName` / `algorithmRuleName`), REQ-R2-20 (toasts top centre), REQ-R2-21 (already done), REQ-R2-22 (right-edge fade via the sticky gutter / kebab scrim), REQ-R2-25 (page-size Select has an accessible name and SSR label), REQ-R2-27 (`useWizard transientFields` / `Wizard transientFields`), REQ-R2-32 (`showSelected` follows `selectable`), REQ-R2-33 (disabled menu items), REQ-R2-40 (`putaway-worklist` export key + provider), REQ-R2-41 (change-log ties read in insert order; a Delete still leads), round 3 info-tip (already opens only on hover/focus), round 3 `nextPending` → `WizardStep.busy`, round 3 validityPercent (ring counts visited steps only), round 5 visible Next reason (shown inline next to the disabled Next), round 5 vendors Delete action.
- **Not done:** REQ-R2-2 (superseded), REQ-R2-5 wizard `readOnly`, REQ-R2-6 picker outside-click, REQ-R2-11 blur resolver mode, REQ-R2-12 putaway perf, REQ-R2-14 (left as is: removing the receipt-time stamp would leave seeded POs without Actual Receiving), REQ-R2-16 `prefetchGrid`, REQ-R2-35 lazy import registry (the notes/attachments routes no longer import it: `imports/permissions.ts` leaf map), REQ-R2-42 help copy, REQ-R2-43 DateField draft, round 5 Inbound top-level menu (nav decision), dev-server items.

## Round 2 requests (blind-judge repair round 1, 2026-11-10)

- **REQ-R2-44 (M13, `src/components/reports/report-grid-page.tsx` line ~84): duplicated "Column options" column on every report grid.** The blind judge saw two "COLUMN OPTIONS" headers on `/reports/po-receiving`. `ReportGridPage` appends `chooserGutterColumn()` (`report-cells.tsx`), and the shared `DataGrid` now adds its own sticky-right `gutterColumn()` (`src/components/grid/data-grid-columns.tsx`, id `_gutter`, same sr-only "Column options" header) for grids without a row menu. Please drop the M13 one:
  - `const columns = React.useMemo(() => { void fmt; return buildReportColumns(def.columns, cellOverrides); }, [def.columns, cellOverrides, fmt]);`
  - then delete `chooserGutterColumn` / `CHOOSER_GUTTER_*` from `report-cells.tsx` if nothing else uses them.
    The same duplicate shows on M05's `/receiving/transactions` (it renders `ReportGridPage`), so the fix there lands with no M05 change. Check: the accessibility tree of `/reports/po-receiving` should have one `columnheader "Column options"`.
- **Note for the dev environment (not a defect):** while other modules edit files, the shared dev server pushes Fast Refresh rebuilds and "HMR hash mismatch" `reloadPage` messages to every open page, so a page under test can reload every 1–2 s. M05 specs use `quietHmr()` from `tests/e2e/inbound-receiving/helpers.ts` (a `routeWebSocket` proxy that drops rebuild / reload messages; the app is untouched). Other modules' browser specs may want the same.
