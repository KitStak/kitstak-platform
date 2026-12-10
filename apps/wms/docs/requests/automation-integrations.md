# M12 automation-integrations — shared-change requests

## REQ-1 — Address lines in order facts

- **File:** `src/server/domain/facts.ts` → `orderFacts()`
- **Change:** add `shipAddress: order.shipAddress, shipAddress2: order.shipAddress2` (and optionally `customerEmail`, `storeOrderNumber`) to the returned facts.
- **Reason:** the workflow condition "Address Line 1 contains PO Box" (acceptance "Block PO Box", and the seeded workflow _Block PO box addresses_) never matches because the fact is missing. M12's Test against order already adds these locally (`src/server/repositories/workflows.ts` adapter), but production `runWorkflows()` uses `orderFacts` only.
- **Status:** applied (F-patch 2026-11-06): `orderFacts()` now includes `shipAddress`, `shipAddress2` (also as `addressLine1` / `addressLine2`), `customerEmail` and `storeOrderNumber`, so production `runWorkflows` matches "Address Line 1 contains PO Box".

## REQ-2 — Export grid keys for M12 grids

- **File:** `src/server/exports/grid-keys.ts` (+ one stub per key under `src/server/exports/providers/` that re-exports `null` or the M12 provider)
- **Change:** register these grid keys (gridKey, title, listPath, permission, owner M12, prefix, fixedParams):
  - `algorithms-putaway` · Putaway Algorithms · `/api/algorithms` · `automation.algorithms.view` · `{ kind: "putaway" }`
  - `algorithms-allocation` · Allocation Algorithms · `/api/algorithms` · `automation.algorithms.view` · `{ kind: "allocation" }`
  - `workflows` · Workflows · `/api/workflows` · `automation.workflows.view`
  - `workflow-runs` · Workflow Runs — not exportable (skip)
  - `rate-shopping-presets` · Rate Shopping Presets · `/api/rate-shopping-presets` · `automation.rate_shopping.view`
  - `channel-methods` · Channel Methods · `/api/integration-logs/methods` · `integrations.integration_logs.view`
  - `integration-orders` · Orders and Shipments · `/api/integration-logs/items` · `integrations.integration_logs.view` · `{ kind: "orders" }`
  - `integration-products` · Products and Inventory · `/api/integration-logs/items` · `integrations.integration_logs.view` · `{ kind: "products" }`
  - `monitoring-health` · Channel Health Overview · `/api/monitoring/health` · `integrations.integration_monitoring.view`
  - `monitoring-recent-errors` · Recent Errors · `/api/monitoring/recent-errors` · `integrations.integration_monitoring.view`
  - `monitoring-workflow-blocked` · Workflow Blocked Shipment Orders · `/api/monitoring/workflow-blocked` · `integrations.integration_monitoring.view`
  - `monitoring-listing-exceptions` · Product Listing Exceptions · `/api/monitoring/listing-exceptions` · `integrations.integration_monitoring.view`
  - `carrier-errors-rate-call` · Carrier Errors · Rate Call · `/api/carriers/call-logs` · `integrations.carrier_monitoring.view` · `{ step: "RateCall" }`
  - `carrier-errors-void-label` · Carrier Errors · Void/Cancel Label · `/api/carriers/call-logs` · `integrations.carrier_monitoring.view` · `{ step: "VoidLabel" }`
- Also **update the three existing M12 keys' `listPath`** to the M12 endpoints:
  - `integration-logs` → `/api/integration-logs/history`
  - `integration-monitoring` → `/api/monitoring/missing-orders`
  - `carrier-errors` → `/api/carriers/call-logs` with `fixedParams { step: "LabelGeneration" }`
- **Reason:** A0 requires Export As Excel on every grid; the grids already use these keys, so exports start working as soon as the keys exist. M12 owns the APIs listed (`/api/{algorithms,workflows,rate-shopping-presets,channels,carriers,integration-logs,monitoring}/**`).
- **Status:** applied (F-patch 2026-11-06): all 13 keys registered in `grid-keys.ts` (with `fixedParams` as listed; `workflow-runs` skipped), each with a `providers/<key>.ts` stub wired in `providers.ts`; the three existing M12 keys now point at `/api/integration-logs/history`, `/api/monitoring/missing-orders` and `/api/carriers/call-logs` (`step=LabelGeneration`).

## REQ-3 — Channel connection on created orders

- **File:** `src/server/domain/orders/schemas.ts` (`orderHeaderSchema` / `createOrderSchema`)
- **Change:** accept optional `channelConnectionId: z.string().nullish()` and `channelPaymentStatus: z.string().max(50).nullish()` so `createOrder` stores them.
- **Reason:** Download Orders creates orders through `orders.createOrder`; the backlog channel logo/store and Channel Monitoring counts join on `shipment_orders.channel_connection_id`. Until this lands M12 sets the two columns right after `createOrder` inside the same transaction (`src/server/integrations/runtime/download-orders.ts`, documented adapter).
- **Status:** applied (F-patch 2026-11-06): `orderHeaderSchema` accepts `channelConnectionId` and `channelPaymentStatus` (max 50); `createOrder` stores them. The post-create adapter in `download-orders.ts` can go.

## REQ-4 — ORDER_CHANNELS values for non-Shopify stores

- **File:** `src/lib/enums.ts` → `ORDER_CHANNELS`
- **Change:** add `"ShipStation"`, `"eBay"`, `"Etsy"`, `"WooCommerce"`, `"BigCommerce"` (keep existing values).
- **Reason:** channel downloads from those stores currently map to `"Wholesale"` because the enum has no matching value, so the backlog shows the wrong channel badge.
- **Status:** applied (F-patch 2026-11-06): `ORDER_CHANNELS` now also has "ShipStation", "eBay", "Etsy", "WooCommerce", "BigCommerce" (existing values kept). This also fixed the 5 type errors in `channels.ts`.

## REQ-5 — Register the M12 carrier adapters with the foundation registry

- **File:** `src/server/domain/carriers/index.ts`
- **Change:** add `import "@/server/integrations/carriers";` (side-effect import; it calls `registerCarrierAdapter` for ups, fedex, easypost, shippo).
- **Reason:** label/rate/void calls resolve adapters through `getCarrierAdapter(provider)`; M12's adapters only register when their module is imported. Today only the scheduler task imports it, which may be a different bundle from the shipping routes, so UPS/FedEx setups can report "integration is not configured yet" at label time.
- **Status:** applied (verified 2026-11-06: `domain/carriers/index.ts` imports `@/server/integrations/carriers`).

## REQ-6 — `match` prefixes on config page tabs

- **File:** `src/config/page-tabs.ts` (`PageTab` + groups) and `src/components/layout/page-header.tsx` (`GroupTabs` map)
- **Change:** add optional `readonly match?: readonly string[]` to `PageTab`; pass `match: t.match` through in `GroupTabs`. Set:
  - `integrations` → Plugin Integrations `match: ["/integrations/carriers"]`; Channel Logs `match: ["/integrations/logs"]`
  - `monitoring` → Items For Review `match: ["/integrations/monitoring/recent-errors", "/integrations/monitoring/workflow-blocked", "/integrations/monitoring/listing-exceptions"]`
- **Reason:** on `/integrations/logs/history`, `/integrations/carriers` and the other Items For Review pages no tab is highlighted (Channel Logs's href is `/logs/methods`, which is not a prefix of its siblings). `PageTabItem.match` already exists in `ui/tabs.tsx`; only the config/GroupTabs plumbing is missing.
- **Interim:** M12 passes explicit tabs via `src/components/integrations/shared/route-tabs.tsx` (`useSectionTabs`), which can switch back to `tabs="<group>"` once this lands.
- **Status:** applied (F-patch 2026-11-06): `PageTab.match?: readonly string[]`; `GroupTabs` passes `match` through. Plugin Integrations matches `/integrations/carriers`, Channel Logs matches `/integrations/logs`, and Items For Review matches the recent-errors, workflow-blocked and listing-exceptions routes. `useSectionTabs` can switch back to `tabs="<group>"`.

## REQ-7 — Rebrand the two "LogiwaIO" error-catalog codes

- **File:** `src/lib/integration-errors.ts`
- **Change:** rename codes `"One or more SKUs could not be created in LogiwaIO"` → `"One or more SKUs could not be created in KitStaks"` and `"One or more SKUs in the order were not found in LogiwaIO"` → `"One or more SKUs in the order were not found in KitStaks"`. In `integrationError(code)` also accept the old spelling (`code.replace("LogiwaIO", "KitStaks")`) so rows stored before the rename still resolve. Optional one-off data fix: `UPDATE channel_missing_orders SET last_error_code = replace(last_error_code, 'LogiwaIO', 'KitStaks')` (same for `channel_run_items.error_code` if present).
- **Reason:** competitor brand name shows in Missing Orders / Recent Errors / Setup Details. M12 masks it in the UI with `errorCodeLabel()` (`src/components/integrations/shared/logos.tsx`); once this lands M12 switches `channel-runtime.ts` to the new codes.
- **Status:** applied (F-patch 2026-11-06): both catalog codes now read "…in KitStaks"; `integrationError()` maps the old "LogiwaIO" spelling, so old rows still resolve. Live data fixed: 3 `channel_missing_orders.last_error_code` rows and 1 `channel_run_items.error_message` row (`channel_run_items` has no `error_code` column). **M12:** `channel-runtime.ts` still throws the old codes, so switch it to the new ones and update `tests/unit/automation-integrations/repositories.test.ts:115`. Drop `errorCodeLabel()` once nothing writes the old spelling.
- **Foundation pass 1 (2026-11-09):** verified all REQs above are DONE (pass 1); no further shared change pending.
- **Foundation pass 2 (2026-11-09):** re-verified against the code; all REQs above DONE (pass 2), no further shared change pending.

## Round 2 requests

- **REQ-AI-R2-1 (layout/page-header.tsx, foundation):** add an opt-in `helperAlign?: "center" | "start"` prop to `PageHeader`. With `"start"` the helper renders left-aligned directly under the H1 instead of centred in the band. The round 1 critic flagged the centred helper on the workflow builder and Channel Monitoring as "floating". Workaround in M12 for now: the workflow builder renders its own left-aligned subtitle under the header, and the Channel Monitoring helper was shortened to one line. Once the prop lands, both will switch to `helperAlign="start"`.
- **REQ-AI-R2-2 (catalog, products/listings-page.tsx):** the round 1 critic saw a compile error at `listings-page.tsx:287` ("Unexpected token"). The dev overlay surfaced it on `/integrations/monitoring/listing-exceptions` and `/missing-orders`, even though M12 does not import that file: Turbopack shows any module's compile error globally. Catalog: please keep that file compiling. M12 has no import coupling to remove (verified with `grep -rn listings-page src`; the only importer is `/products/listings`).
- **REQ-AI-R2-3 (seed, low priority):** seed one or two `channel_runs` with `Download Orders` items in the last 24 hours, plus at least one carrier-error row. The health overview and the carrier-error drawer (payload + Retry) can then be demonstrated with data rather than only through the "No data" state.
- **REQ-AI-R2-4 (`src/lib/status-colors.ts`, foundation):** in the `INTEGRATION` map, change `"no data"` from red to `"grey"`. A run that found nothing to download is not a failure, and Channel History currently shows every idle Send Shipment Info run as a red pill next to the real Failed runs. Also add `unauthorized: "red"` and `"already processing": "blue"`. Both are `CHANNEL_RUN_STATUSES` values that currently fall back to the generic map.
- **REQ-AI-R2-5 (`src/server/domain/change-log.ts`, foundation, minor):** `logUpdate` writes an empty side as nothing. Clearing Transit Time reads "Transit Time is modified. 3 --> ", ending in a dangling arrow. Render empty/null as "—" in the message, for example "3 --> —". `fromValue` / `toValue` can stay empty strings.
- **REQ-AI-R2-3 addendum (seed):** `seedChannelHistory()` (`seed/history.ts`) exists and `tests/unit/foundation-f2/seed.test.ts` expects more than 300 `channel_runs`. The live `.data/kitstak.db` reseeded on 2026-11-09 nevertheless has 0 `channel_runs` and 0 `channel_missing_orders`. Please check that the reseed path that was used actually runs `finish()` → `seedChannelHistory`. Workaround: M12 connected "KS-TEST Sandbox" and ran its methods, so Logs and Monitoring now hold real rows.
- **REQ-AI-R3-1 (`src/components/grid/grid-footer.tsx` + `data-grid.tsx`, foundation):** while the first page of a grid is loading, the footer reads "Total: 0" next to the skeleton. The round 2 critic saw this on `/integrations/monitoring`, `/integrations/carrier-errors/*` and `/automation/workflows` under dev load. Please pass `loading` (`gridProps.isLoading && !data`) to `GridFooter` and render `Total: —` (or a 40px skeleton) instead of `0` until the first response arrives. Every grid gets this; M12 can't fix it locally because the footer lives inside `DataGrid`.
- **REQ-AI-R3-2 (`src/app/(app)/imports/**`, foundation per BUILD_PLAN F4 owned files):** `/imports` returns 404. Logiwa has per-entity Excel import pages, each with an import history grid (`/wms/import/*`). `src/app/(app)/imports/[key]/page.tsx` is foundation-owned, and the `/api/imports/[key]` and `/api/imports/batches` routes already exist. Please add an `/imports` hub page listing every registered import key (from `src/server/imports/handlers/*`) with its last batch status, plus a history grid of `import_batches` (key, file, rows ok/failed, user, date, link to the batch). M12 does not own any import handler. If foundation wants M12 to build the hub, reassign `src/app/(app)/imports/page.tsx` to M12 in BUILD_PLAN 0.6 and we will take it.
- **REQ-AI-R3-3 (counts, `count-detail-page.tsx`):** the round 2 critic saw "'plural' defined multiple times". The resulting Turbopack compile error made `/api/me`, `/api/notifications` and `/api/background-tasks` return 500 while M12 pages were open. Counts: please keep that file compiling. M12 has no import of it.
- **REQ-AI-R4-1 (platform change log, foundation, major per the round 3 critic):** `GET /api/change-log?entityType=rate_shopping_preset` (and `workflow`) returns 400 VALIDATION, because these types are missing from the `entityType` enum in `changeLogQuerySchema`. M12 already writes its change-log rows through `server/domain/change-log.ts` (`logCreate` / `logUpdate` / `logDelete`) with these entity types: `rate_shopping_preset`, `workflow`, `algorithm`, `channel_connection`, `carrier_setup` (and `carrier_connection` where carriers log). Please add all of them to the enum, plus their scope rule (warehouse and client columns live on `rate_shopping_presets`, `workflows`, `algorithms`, `channel_connections.client_id`, `carrier_connections.warehouse_id`), so the platform audit view and reports cover automation changes in a single trail. The per-entity `/api/<entity>/[id]/change-log` endpoints can stay as thin wrappers.
- **REQ-AI-R4-2 (shipping, `src/server/domain/shipping/common.ts`, low priority):** sandbox carrier calls record `responseMs` as the real local elapsed time (0–2 ms). On Carrier Errors this reads "1 ms" on every row and looks fake to a buyer. M12 now shows "Sandbox" (with a tooltip) for sandbox rows under 5 ms. If shipping prefers realistic numbers, the sandbox adapter could record a simulated round-trip (for example a deterministic 180–900 ms derived from the request id). Without that, no change is needed.
- **REQ-AI-R3-1 still open (grid footer "Total: 0" while loading):** the round 3 critic saw it again. M12 fixed the false zero in its own header card (Channel connection list), but grid footers live in `DataGrid`.
- **REQ-AI-R5-1 (foundation, `src/lib/enums.ts` + `src/server/domain/conditions.ts`, major per the critic's 7.1 verdict): relative date comparators in rule conditions.** Logiwa offers 17 date comparators (Today, Last 3/7/30/90 Days, Last 12 Months, X Days Ahead/Before and More, Within Next/Past X Days, Monday–Sunday). Today every rule date is absolute and goes stale (SLA, expiry, FEFO rules).
  - `enums.ts`: append `"dateIs"` to `RULE_COMPARATORS`.
  - `conditions.ts` → `compareScalar`, add:
    ```ts
    case "dateIs": {
      const spec = parseDateSpec(String(Array.isArray(value) ? value[0] : value ?? ""));
      const t = Date.parse(String(fact ?? ""));
      if (!spec || Number.isNaN(t)) return false;
      const range = resolveDateRange(spec, new Date());
      return (!range.from || t >= Date.parse(range.from)) && (!range.to || t <= Date.parse(range.to));
    }
    ```
    (`parseDateSpec` / `resolveDateRange` are already imported there.) The value is the date-spec grammar of `server/query/date-presets.ts` ("today", "last7d", "ahead3d", "withinNext5d", "mon", …).
  - M12 is ready: `rule-fields.ts` defines `DATE_PRESETS`, `datePresetValue()`, `describeDatePreset()`, and `comparatorsFor("date")` adds `dateIs` automatically once `RULE_COMPARATORS` contains it (`RELATIVE_DATES_SUPPORTED`). The condition modal already renders the preset picker + "X days" input, and `describeCondition` prints "Expiry Date is Within Next 30 Days". Unit tests: `tests/unit/automation-integrations/parity-r2.test.ts`.
- **REQ-AI-R5-2 (foundation, `src/lib/integration-errors.ts`): catalog entry for the order-code collision.** Add `entry("Shipment order code already in use", "order-code-conflict", "KitStak could not assign a shipment order code", "The next number in the shipment order sequence was already used by another order, so the order was not created.", "Retry the download. If it keeps failing, check the shipment order number sequence in Settings → Data Setup, or contact support.")`. M12's runtime now writes this code (instead of "Unexpected Error" + raw SQL) and retries the import up to 3 times, and alerts admins (`integration.repeated_failure`) when 3+ orders fail with the same code in one run. The 11 historical rows were rewritten and retried successfully (SBX-31…SBX-54).
- **REQ-AI-R5-3 (foundation, `src/server/domain/putaway.ts` → `ruleFacts`): facts for the new putaway condition fields.** M12 now lists the full Logiwa "If" list (33 base + 30 custom-field slots). Please add to `ruleFacts()`: `allocatedTransferQuantity` (allocated qty being moved, `input.allocatedQty ?? 0`), `isPreventAllocation: source?.preventAllocation ?? null`, `lpCarrier` (carrier of the LP's order/shipment if any, else null), `isParentLpTransfer: Boolean(lp?.parentLpId)` (or the LP being a parent), and the custom fields: `...prefixed("locationCustomField", source?.customFields)`, `...prefixed("lpTypeCustomField", lpTypeRow?.customFields)`, `...prefixed("productCustomField", product.customFields)` where `prefixed(p, cf) = Object.fromEntries(Object.entries(cf ?? {}).map(([k, v]) => [`${p}.${k}`, v ?? null]))`. Until then those fields evaluate as empty (so "is empty" matches, everything else does not).
- **REQ-AI-R5-4 (foundation, nav config): Wave Rules under the Automation menu.** Logiwa lists Wave Rules in the Automation menu cluster next to Workflows / Algorithms / Rate Shopping. The page belongs to fulfillment-jobs; please add a nav entry (label "Wave Rules", href to the fulfillment-jobs wave rules route) to the Automation group in the top-nav config.
- **REQ-AI-R5-5 (foundation, `src/components/ui/yes-no-toggle.tsx`, minor):** add a `tone?: "danger" | "neutral"` prop for the selected "No" (default stays red for Logiwa-style destructive toggles). Settings toggles should render "No" neutral. M12 wraps it locally (`SettingYesNo` in `components/integrations/shared/form-controls.tsx`, arbitrary-variant override) until the prop exists. Same for toasts: the bottom-right toast stack covers sticky page footers (putaway editor Cancel/Test/Save Rule); M12 moved its "Finish the open rule" warning inline, but an offset for pages with a sticky footer would help everywhere.

### Round 5 (parity loop) additions — 2026-11-09

- **REQ-AI-R6-1 (foundation, `src/app/(app)/imports/page.tsx` + `/api/imports/[key]`):** REQ-AI-R3-2 is still open: `/imports` has no hub page. Also, `GET /api/imports/products` (and `/api/imports/locations`) returns 500 with an empty body on 2026-11-09. The dev log shows the cause: `Module src/server/repositories/inventory-commands.ts ... was instantiated because it was required from module src/server/imports/handlers/inventory.ts, but the module factory is not available`. The import registry pulls every handler into the route bundle, so one module's stale or broken handler takes down history for all import keys. Please (a) lazy-load handlers per key (`await import()` in the registry) so a broken handler only breaks its own key, and (b) catch errors per handler when building the hub list. M12 owns no import handler.
- **REQ-AI-R6-2 (M03 jobs owner, `src/components/jobs/list-shell.tsx`):** the critic saw "Legacy octal escape is not permitted in strict mode" from this file, which blanked an M12 workflow detail load and made `/api/background-tasks` return 500. The current file line 61 has `.basis-\[28rem\]` inside a template/CSS string. Please check that no `\0`–`\7` escape sequence remains in that string (use `String.raw` or a CSS module).
- **REQ-AI-R6-3 (foundation, `src/components/grid/**`):** grid header cells don't truncate. Long uppercase headers next to a right-aligned header render with no gap ("CALCULATION METHODTRANSI…" at 768px). Please add `min-w-0 truncate` plus a `title` to the header label and a minimum gap of about 8px. M12 shortened its own headers ("Method", "Transit") for now.
- **REQ-AI-R6-4 (tooling):** `node_modules/@playwright/test` expects chromium-1187, but only chromium-1254 is installed under `%LOCALAPPDATA%\ms-playwright`. Headless checks can't launch until someone runs `npx playwright install chromium` (or the package-lock change is reverted).

### Round 6 (parity loop) additions — 2026-11-09

- **REQ-AI-R7-1 (orchestrator/foundation, blocker):** `GET /api/imports/<any key>` still returns 500 with an empty body. The cause is a stale Turbopack app-route graph: "Module src/server/repositories/inventory-commands.ts ... required from src/server/imports/handlers/inventory.ts, but the module factory is not available", logged 192 times since 02:55. `touch` doesn't recover it. Please restart `next dev` once, and implement REQ-AI-R6-1 (lazy per-key handler import) so one module's handler can't take down every import key. The `/imports` hub page now exists (M12, `src/app/(app)/imports/page.tsx`); please confirm or transfer its ownership in BUILD_PLAN 0.1.
- **REQ-AI-R7-2 (foundation, `src/components/grid/bulk-actions.tsx`, minor):** a disabled bulk action with `destructive: true` still renders `variant="danger"`, which looks light red. Please use `variant="secondary"` whenever `reason` is set. M12 passes `destructive: perms.delete` for now, but the bulk bar is still red while nothing is selected.
- **REQ-AI-R5-1 / R5-3 remain open** (`dateIs` comparator, putaway location and custom-field facts). The critic counts them as missing vs Logiwa.

### Round 3 (parity loop, 2026-11-10): shared files M12 changed (please review) and open requests

The critic has flagged REQ-AI-R5-1, R5-3 and R4-1 as **major** for three rounds running. M12 has now applied them, keeping each change small and additive. Foundation, please review:

- `src/lib/enums.ts`: `RULE_COMPARATORS` gains `"dateIs"`. `src/server/domain/conditions.ts` adds `case "dateIs"` and an exported `matchesDateSpec()`. `src/lib/grid-defs/organization/billing.ts` (M11) has one extra key, `dateIs: "Is"`, in `COMPARATOR_LABELS`, so the `Record<RuleComparator>` still type-checks.
- `src/server/domain/putaway.ts`: `ruleFacts()` adds the REQ-AI-R5-3 facts (custom-field slots, `isPreventAllocation`, `lpCarrier`, `isParentLpTransfer`, `allocatedTransferQuantity`). `SuggestInput.allocatedQty?` is a new optional field.
- `src/server/repositories/platform-entities.ts`: five M12 entity defs (`algorithm`, `workflow`, `rate_shopping_preset`, `channel_connection`, `carrier_connection`).
- `src/server/imports/pipeline.ts`: `previewImport(upload, db?)` now runs a rolled-back apply of the valid rows when given `db` (the dry-run parity fix). `mergeApplyFailures()` is new. `src/app/api/imports/[key]/route.ts` passes `db`. Existing callers without `db` behave as before.
- `src/components/grid/data-grid-header.tsx`: the drag grip is now absolute, so it no longer adds ~12px before every header label. Right-aligned headers put the sort icon before the label.
- **REQ-AI-R8-1 (foundation, `src/components/shared/import-page.tsx` + `platform-imports.ts`):** add a **File name** column to the per-key import history grid. Join `files.name` on `import_batches.file_id`, as the `/imports` hub now does. Also show the Download original and Download errors actions as visible icon buttons, not only in the kebab. The critic's Logiwa comparison expects the file to be visible in history.
- **REQ-AI-R8-2 (foundation, `src/server/imports/registry.ts`):** fix the title casing at the source: "Bulk Import Vas Operations" should read "Bulk Import VAS Operations". The M12 hub masks it with `importTitle()`, but the `/imports/[key]` page header still shows the registry title.
- **REQ-AI-R8-3 (foundation, `src/lib/integration-errors.ts`):** pick one brand. The catalog says "KitStaks" and the product says "KitStak". M12 displays everything through `brandText()`. Renaming the catalog codes to "…in KitStak" (with `integrationError()` also accepting "KitStaks" and "LogiwaIO") would let M12 drop the mask. Stored rows could then be migrated with `replace(last_error_code, 'KitStaks', 'KitStak')`.
- **REQ-AI-R8-4 (shared, `src/components/layout/page-header.tsx`):** `GroupTabs` returns null when fewer than 2 tabs are allowed, so the page shell shifts by role. M12 works around this with `useStableGroupTabs()`. Consider rendering a single tab too, or adding an `alwaysShow` prop.

### Round 4 (parity loop, 2026-11-10): shared files M12 changed (please review) and open requests

The critic flagged "3 of 5 workflow triggers never fire" as **major**. The dispatch lives outside M12, so M12 made one-line, additive calls. Owners, please review and keep them:

- `src/server/domain/shipping/ship.ts` (foundation): `shipOne` ends with `runWorkflows(tx, ctx, "Order Shipped", { type: "shipment_order", id })`, for Shipped and Partially Shipped.
- `src/server/repositories/purchase-orders-commands.ts` (M05): `createPurchaseOrder` calls `runWorkflows(tx, ctx, "Purchase Order Created", { type: "purchase_order", id })` after totals. The PO import handler goes through the same function.
- `src/server/repositories/orders-commands.ts` (M01): `createOrder(tx, ctx, body, opts = {})` now passes `opts` (`CreateOrderOptions`) through to the domain.
- `src/server/repositories/orders-import.ts` (M01): a new-order import row passes `{ trigger: "Shipment Order Imported" }`.
- `src/server/domain/orders/create-update.ts` (foundation): imported orders run the "Shipment Order Imported" workflows first, then "Shipment Order Created" ones, which fire for every new order. Seeded Created workflows therefore still apply to channel orders.
- `src/server/domain/workflows.ts` (foundation): `entityScope` is exported as `workflowEntityScope`, and PO facts gain code, reference, dates, SKU list, line count and purchase price (catalog `purchaseOrder` in rule-fields).
- `src/server/domain/facts.ts` (foundation): `orderFacts` adds `isPartial`, `precartonizationType` and `numberOfBoxes` through `cartonFacts()`. That costs two small queries per call.
- `src/server/domain/allocation.ts` (foundation): `planLine` splits the preference conditions (`prioritizeSamePackType`, `prioritizeHigherPackType`, `onlyAllocateFullLps`) from the bucket filters through the new `src/server/domain/allocation-preferences.ts`, re-ranks by pack type, and allocates whole LPs only when asked.
- **REQ-AI-R9-1 (ops/orchestrator, blocker for visual checks):** the dev server on :3000 answers `/api/health` in 30–90 s, or times out. That blocked most of this round's Playwright walks. Please restart `next dev` once the parallel builders are idle.
- **REQ-AI-R9-2 (tooling):** REQ-AI-R6-4 is still open. `@playwright/test` wants chromium-1187, but only 1254 is installed. M12 scripts pass `executablePath` to the 1254 headless shell.
- **REQ-AI-R9-3 (env, optional):** set `SHOPIFY_CLIENT_ID` and `SHOPIFY_CLIENT_SECRET` (Partner Dashboard app), with `APP_URL` as the public origin, to enable the Shopify Public App install. The redirect URL to allow-list is `${APP_URL}/api/channels/shopify/callback`.

### Round 5 (parity loop, 2026-11-10, critic 6.8): open requests

- **REQ-AI-R10-1 (orchestrator/ops, blocker): dev server cannot spawn its static-paths worker.** Every _dynamic_ app route returns HTTP 500 after 110–150 s with `Jest worker encountered 2 child process exceptions, exceeding retry limit`. On `/api/workflows/[id]` the stack is `next/dist/compiled/jest-worker … ChildProcessWorker._onExit`. In dev, Next forks `next/dist/server/dev/static-paths-worker.js` once for each dynamic pathname (`next-dev-server.js` `getStaticPathsWorker`). A failure is not cached, so every request forks again. The fork itself is what fails: the node process is near 6 GB, and the sandbox has blocked child spawns before (`spawn UNKNOWN`). This is not M12 code. The same handler logic passes against a copy of the live DB: `updateWorkflow` v2→v3 in 7 ms, writing the change-log row "Description is modified. --> (edit check)". Static routes (`/api/workflows`, `/api/monitoring/missing-orders`, `/api/monitoring/missing-orders/retry`) answer 200. Please restart `next dev` once the parallel builders are idle, or run the critic against `next build && next start`, which has no static-paths worker. The facility lp-numbers compile error the critic saw is already fixed: `tsc --noEmit` is clean apart from `scripts/catalog-test-data.ts`.
- **REQ-AI-R10-2 (foundation, `src/components/ui/select.tsx`, minor): SSR the selected label.** Radix `<SelectPrimitive.Value>` gets its text from the portal-mounted item, so a required Select looks empty until hydration. The critic saw this on the workflow Trigger select. Fix: pass the label as children, `<SelectPrimitive.Value placeholder={placeholder}>{options.find((o) => o.value === value)?.label ?? null}</SelectPrimitive.Value>`, with a `null` fallback so the placeholder still renders. Radix renders children verbatim when given, and the fix is safe for every Select in the app.
- **REQ-AI-R10-3 (foundation, `src/components/grid/data-grid*.tsx`, minor; REQ-AI-R3-1 still open):** while data loads, the footer page-size select is blank and the total reads "Total: —". Please always render the selected page size (for example 100) and show a skeleton for the total until the count arrives.
- **REQ-AI-R10-4 (foundation, app shell, minor): the "Feedback & Updates" vertical tab.** The fixed right-edge tab covers the grid's right edge and column-chooser gear on `/automation/workflows`, and the Test-against-order panel on `/automation/workflows/new`, at 1440. Please put it in the page gutter, or collapse it to a small icon on dense grid and builder pages, so it never overlaps content.
- **REQ-AI-R10-5 (foundation, `src/lib/integration-errors.ts` + `src/server/db/seed/history.ts`; REQ-AI-R8-3 follow-up):** M12 now stores, filters, serves and exports codes with the "KitStak" spelling. `channel-runtime` writes them through `brandText()`, and the stored rows were migrated (10 missing orders, 10 run items). `catalogError()` maps back only for the catalog lookup. Please rename the catalog codes and texts to "…in KitStak" and have `integrationError()` accept both spellings. Also seed `seedMissingOrders` with `brandText(code)`, so a fresh seed has no "KitStaks" rows. M12 then drops its mapping.
- **REQ-AI-R10-6 (shipping, db:verify `shipped_without_label=1`):** order SO010845 (`ccc881a5-…`) is Shipped on carrier service 757b9e7e (UPS 2nd Day Air, KitStak Sandbox carrier) but has no active label. M12 manages the carrier service, not ship confirm. Please void the order or backfill its label, and make sure ship confirm can't mark an order Shipped without one.

### Round 6 (parity loop, 2026-11-10, critic 7.4): open requests

- **REQ-AI-R11-1 (orchestrator/ops, blocker; supersedes REQ-AI-R10-1): restart `next dev` once the builders are idle.** On top of the R10-1 slowness (`GET /api/integration-logs/methods` took 62 s this round), the in-process scheduler is started once from `instrumentation-node.ts` and never hot-reloads. It still runs the pre-R6 `channel-runtime`, which pauses the credential-less seeded stores. `scheduler_task_runs.channel-methods` reads "0 method run(s), 11 paused". Route handlers already run the new code: `GET /api/integration-logs/methods` returns `pauseReason: null, demoFeed: true, canSimulateError: true`, and manual Run works. Until the restart, a scheduled tick can re-pause a demo method after its next run time. After the restart, the Next run countdown and Job status stay live without manual runs. Please also retire the stale `:3201` prod server that serves broken chunks. Until then, a clean production build of the R6 source runs on `:3206`, built from `kitstak-critic/automation-integrations/pb6` against the shared DB. Use it for the M12 evaluation.
- **REQ-AI-R11-2 (foundation seed, `src/server/db/seed/config.ts` `seedAlgorithms`, minor): seed Logiwa's two-rule replenishment chain.** Replace the single `rule(replen, 1, "Replenish assigned pick faces", …)` with:
  ```ts
  rule(replen, 1, 'Suggest Same SKU', {
    actions: [
      { action: 'checkSameClient' },
      { action: 'checkAssignedSkus' },
      { action: 'checkLocationCapacity' },
      { action: 'suggestSameSku' },
    ],
  });
  rule(replen, 2, 'Suggest Empty Location', {
    conditions: [],
    actions: [
      { action: 'checkSameClient' },
      { action: 'checkDamagedLocations' },
      { action: 'suggestAreaType', value: 'Picking' },
      { action: 'suggestEmptyLocation' },
    ],
  });
  ```
  Rule 2 only runs when rule 1 suggests nothing, which is the If / If-else chain Logiwa shows. M12 added rule 2 to the live DB through `PATCH /api/algorithms/[id]` (both warehouses, v1→v2), but a reseed drops it.
- **REQ-AI-R11-3 (foundation, `src/components/grid` footer, minor): stack the footer below about 900px.** At 768 the pager's « overlaps the "Show 100 items" select. Wrap the footer (`flex-wrap gap-2`) and put the pager on its own row under the page-size control below `md`. `GridToolbar` should also wrap (`flex-wrap`) so the Views button never clips. M12's left sub-navs now collapse into a pill row below 1024px (`SubNavLayout`), so the grid gets the full width.
- **REQ-AI-R10-4 (Feedback & Updates tab) is still open.** At 1440 it covers the row kebabs of rows 3–6 on Missing Shipment Orders, Label Generation and Rate Shopping, and it covers the putaway canvas.

## Foundation round 2 pass (2026-11-10, shared-code owner)

- **DONE:** REQ-AI-R2-1 (helper is already left-aligned under the H1), REQ-AI-R2-4 (`no data` grey, `unauthorized` red, `already processing` blue), REQ-AI-R2-5 ("—" for an empty side), REQ-AI-R3-1 / R10-3 (footer + page-size SSR label), REQ-AI-R5-2 (catalog entry "Shipment order code already in use"), REQ-AI-R5-5 (`YesNoToggle tone`; toasts top centre), REQ-AI-R6-1 (b) / R7-1 partial (notes/attachments no longer import the registry), REQ-AI-R6-3 (header label truncate + `title`), REQ-AI-R7-2 (neutral disabled destructive), REQ-AI-R8-2 ("Bulk Import VAS Operations"), REQ-AI-R8-3 / R10-5 (catalog codes read "…in KitStak"; `integrationError()` accepts LogiwaIO / KitStaks / KitStak), REQ-AI-R8-4 (`GroupTabs alwaysShow` / `PageHeader alwaysShowTabs`), REQ-AI-R10-2 (Select label SSR), REQ-AI-R10-4 (Feedback tab already in its own gutter), REQ-AI-R11-3 (footer and toolbar wrap). Reviewed and kept M12's shared edits (rounds 3-4).
- **Not done:** REQ-AI-R2-3 seed channel runs, REQ-AI-R3-2 (hub exists, M12), REQ-AI-R4-1 (entity types already registered by M12), REQ-AI-R5-4 (Wave Rules already in Automation), REQ-AI-R6-1 (a) lazy per-key handler loading, REQ-AI-R8-1 file name column, REQ-AI-R11-2 replenishment seed chain, R10-6 data fix, dev-server items.
