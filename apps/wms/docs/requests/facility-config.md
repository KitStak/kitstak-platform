# Requests from M10 facility-config

## REQ-1 — `fromZodError` must not put the raw field key in `error.message`

- **File:** `src/server/api/errors.ts`, `fromZodError`
- **Change:** build `message` from the first issue's message only (or "Fix the highlighted fields" when more than one field fails). Drop the `${path} — ` part. Keep `fieldErrors` as they are.
- **Reason:** drawers show `error.message` in toasts. Today `POST /api/lp-numbers` with SSCC18 and no client returns "Invalid request: clientId — Client is required for SSCC18 numbers", which shows the camelCase key to users. M10 works around it on the client with `friendlyErrorMessage` (`src/lib/grid-defs/facility/common.ts`). Every other module has the same leak.
- **Status:** applied (verified by F-patch 2026-11-06): `fromZodError` builds `message` from the first issue only (or "Fix the highlighted fields" when several fields fail); `fieldErrors` unchanged. `friendlyErrorMessage` can go.

## REQ-2 — make `locations.walking_path_priority` and `locations.column` nullable

- **File:** `src/server/db/schema/facility.ts` (`locations`), plus a migration
- **Change:** `walkingPathPriority: integer("walking_path_priority")` and `column: integer("column")`, with no `.notNull().default(0)`. `level` (text) is fine: M10 now stores `""` for blank.
- **Reason:** a blank walking path or column should be stored as null, not as a fake 0. Until this lands, M10 stores 0 and reads 0 back as "not set" (`unsetAsNull` in `src/lib/grid-defs/facility/locations.ts`). After it lands, M10 will drop the `?? 0` in `columnsFor`.
- **Status:** rejected: conflicts with the BUILD_PLAN F1 locations schema (`walkingPathPriority` and `column` are specified `.notNull().default(0)`), and "schema changes are additive". On SQLite, dropping NOT NULL means a full `locations` rebuild; the Drizzle migrator runs inside a transaction where `PRAGMA foreign_keys=OFF` does nothing, so `DROP TABLE locations` on the live DB would cascade-delete child rows (`onDelete: cascade`) or fail on the inventory FKs. It would also turn `number` into `number | null` in about 40 files across modules that are mid-flight, and change pick-path ordering (NULL sorts first). **Alternative:** keep 0 as "not set" (M10's `unsetAsNull` stays; show blank in the UI, store 0). If it still matters, it can go into the next schema baseline when a `db:reset` is allowed.
- **Foundation pass 1 (2026-11-09):** REQ-1 DONE; REQ-2 closed as rejected (BUILD_PLAN F1 schema is notNull default 0).
- **Foundation pass 2 (2026-11-09):** re-verified against the code; all REQs above DONE (pass 2), no further shared change pending.

## Round 2 requests

### REQ-R2-1 — Drawer wizard footer lets content scroll underneath it

- **File:** `src/components/ui/wizard/wizard.tsx`, `Footer` (`sticky && "sticky bottom-0 bg-surface pb-1"`).
- **Problem:** in drawer wizards (Create warehouse, Edit location) the sticky footer sits above the drawer body's bottom padding, so the next section ("Day shift", "Dimension unit") is visible _below_ the Cancel / Next bar. Screenshot: `C:\Users\Mike\AppData\Local\Temp\claude\kitstak-critic\facility-config\v2_wh_step2_try.png`.
- **Change:** let the sticky footer cover the body padding (e.g. `-mb-5 pb-5` matching the drawer body padding, or render the footer in the Drawer `footer` slot), plus a top shadow when content is scrolled under it.

### REQ-R2-2 — Playwright test runner cannot launch a browser

- **File:** `playwright.config.ts` (or the toolchain install).
- **Problem:** `@playwright/test` 1.55 looks for `ms-playwright/chromium_headless_shell-1187`, but only `chromium_headless_shell-1254` is installed, so every UI e2e spec fails at `browserType.launch`.
- **Change:** either run `npx playwright install chromium` for 1.55, or add `launchOptions.executablePath` from an env var (`PW_CHROMIUM_PATH`) in the `e2e` project.

### REQ-R2-3 (nice to have) — Wizard step heading duplicates the first section title

- **File:** `src/components/ui/wizard/wizard.tsx` (step `<h2>`).
- **Problem:** every step renders its label as an h2 and most forms open with a `FormSection` of the same name ("General" / "General"). M10 renamed its sections; other modules still show the double heading.
- **Change:** optional `hideHeading` per step, or skip the h2 when the step has no description and the pill already shows the label.

### REQ-R2-4 — Read access to facility master data for Viewer / Warehouse Clerk (Foundation, `src/server/auth/permission-catalog.ts`)

The critic and Logiwa parity both want limited roles to look up locations, LP numbers and carts. Today `DEFAULT_ROLE_PERMISSIONS` gives operator/viewer no `settings.*` keys, so every facility read API returns 403.
Request: add these view keys to both `operator` and `viewer` (view only, no create/edit/delete): `settings.locations.view`, `settings.lp_numbers.view`, `settings.lp_types.view`, `settings.mobile_carts.view`. Seeded roles need a re-seed or a migration to pick them up.
M10 is already safe either way. Pages are server-gated (`requirePagePermission`), so a role without the key lands on `/forbidden` and never sees a spinning grid. Create/Import/Generate buttons are hidden when the role lacks the matching permission.

- **Status:** DONE (foundation round 2, 2026-11-10): operator and viewer defaults include the four view keys; DB roles re-synced.

### REQ-R2-5 — Wizard drawer footer bottom padding (`src/components/ui/wizard/wizard.tsx`)

REQ-R2-1 is mitigated in M10: every wizard drawer passes `bodyClassName="pb-0"` to `<Drawer>`, so the sticky footer sits flush at the bottom and nothing paints under it. The footer itself has only `pb-1`, though.
Request: make the sticky drawer footer `pb-3` (or use `bottom-[-16px]` with a matching padding), so it gets proper breathing room without each module overriding the body padding.

### REQ-R2-6 — Grid header info icon on right-aligned columns (`src/components/grid/data-grid-header.tsx`)

On right-aligned columns, the `headerTip` InfoTip renders on the far side of the label, so it looks detached from it (mobile carts "Status" / "Tasks"). Please keep the icon directly adjacent to the label whatever the alignment.

### Round 3 additions (2026-11-09)

- **REQ-R3-1 (grid, `src/components/grid/bulk-actions.tsx`):** a disabled bulk action with `destructive: true` renders as a saturated `danger` button. When it is disabled, use the `secondary` variant (or `disabled:opacity-50 disabled:saturate-0` on `danger` in `ui/button.tsx`), so Delete/Deactivate match the other disabled actions. This affects lp-types, mobile-carts, shipment-packages and locations.
- **REQ-R3-2 (grid, `GridToolbar`):** at 768px the Views button overlaps the first bulk action ("Label"). The toolbar should wrap, or collapse bulk actions into a "More" overflow menu, below about 900px.
- **REQ-R3-3 (grid/foundation):** support a server-fetched first page (`initialData` from the RSC page) in the `useGridPage` / DataGrid hooks, so list pages show rows without waiting on client fetches. Until then, show a loading state instead of "Total: 0" while the query is pending.

### REQ-R2-7 — Seed: location structure fields contradict the code (`src/server/db/seed/facility.ts`, `facility-data.ts`)

Seeded codes follow `<Aisle>-<Rack>-<Column>-<Level>` (e.g. `A-01-02-1`), the same convention the M10 generator uses. The seed stores `aisle = "01"` (the rack segment), `rack = "<zone><aisle>"` (`"A01"`) and `column = bay`. Labels then read "Aisle 01", and pick paths built from these fields are wrong (critic R2).
Change: in `facility.ts` line ~59/61 write `aisle: l.zone`, `rack: l.aisle`, `column: Number(l.bay) || 0` and `level: l.level` for grid locations (Dock/Bulk keep their values).
M10 already corrected the live dev DB: 300 rows, matched only where `rack = substr(code,1,1) || aisle`, via the one-off script `kitstak-critic/facility-config/fix-seed-structure.cjs`. A re-seed would bring the bad values back.

### REQ-R2-8 — Index `tasks(source_location_id)` and `tasks(target_location_id)` (`src/server/db/schema`, tasks table)

The open-task count shown on the locations grid, detail page and delete guard runs a full `SCAN tasks` for every row (EXPLAIN QUERY PLAN). A 50-row page takes ~8 ms with 1.5k tasks, but the cost grows linearly with the task history.
Add both indexes, or one composite on `(status, source_location_id)` and `(status, target_location_id)`. This is additive, and M10 needs no code change.

### REQ-R2-9 — Wizard API for server errors (`src/components/ui/wizard/use-wizard.ts`)

Today M10 routes a server `fieldErrors` response back to the owning step through a module-local shim (`src/components/facility/wizard-guard.tsx`). The shim wraps each step schema so the rejected value stays invalid, then programmatically clicks Save so the wizard's own submit validation jumps to the step and marks the pill.
Request: expose `wizard.applyServerErrors(fieldErrors)` on the controller and in the step render context. It should map each path to its step, mark that step as attention, move there and focus the field. Every module's wizard has the same gap, and the shim can then be deleted.

### REQ-R2-10 — Error toasts default to 5 s (`src/components/ui/toast.tsx`)

Make `toast.error` default to about 10 s, or keep it until dismissed. M10 passes `{ duration: ERROR_TOAST_MS }` (10 s) everywhere; other modules still lose error text after 5 s.

- **Status:** DONE (foundation round 2, 2026-11-10): `TOAST_DEFAULT_DURATION` is already 5000 ms for every variant, errors included.

### REQ-R2-11 — `BulkAction.pending` and async Combobox "Loading options…" (`src/components/grid/grid-types.ts`, `src/components/ui/combobox.tsx`)

- **`BulkAction`:** add `pending?: boolean` so the toolbar button shows a spinner and disables itself. M10 swaps the label and icon instead ("Preparing labels…" with a spinning icon).
- **Async `Combobox` (`loadOptions`):** show "Loading options…" while the first page loads, instead of an empty list or "Searching…" with no spinner (critic R2: the capacity modal product picker).

## Round 2 requests (round 4 additions, 2026-11-09)

- **REQ-R4-1 (Foundation, `src/server/auth/permission-catalog.ts`)**: the viewer role should get the `settings.locations.view`, `settings.warehouses.view`, `settings.lp_types.view`, `settings.lp_numbers.view`, `settings.mobile_carts.view` and `settings.shipment_packages.view` keys. Today `VIEWER_GROUPS` leaves out the Settings groups, so a viewer gets /forbidden on facility master data. M10 pages already hide CTAs, kebab edits and bulk actions per permission (`usePagePerms`), so no M10 change is needed once the keys are granted.
- **REQ-R4-2 (Platform, `src/app/api/change-log/route.ts` and `src/server/repositories/platform-entities.ts`)**: for a deleted entity, change-log should return the stored audit rows instead of 404 "Location not found". Check permissions against the audit rows' warehouseId when the entity row is gone. The route should also always reply with the JSON error envelope (wrap it in the shared `withApi`/try-catch), never an HTML 500.
- **REQ-R4-3 (Release gate)**: add a `npm run gate` (tsc --noEmit plus a smoke fetch of each module's top routes) to run before demos. Facility pages crashed because of other modules' mid-edit files (counts timeline, shipment-plans.ts, jobs list-shell, waves-run).
- **REQ-R3-1 / R3-2 / R3-3** are still open (shared BulkAction disabled style, GridToolbar 768 overlap, SSR first grid page). M10 now sets bulk Delete as non-destructive in all five grids as a workaround.

## Round 2 requests (round 5 additions, 2026-11-10)

- **REQ-R5-1 (owner: grid foundation, `src/components/grid/data-grid-body.tsx`):** `ROW_HEIGHT.Small` is 40px, so /locations shows about 18 rows at 1440x900. The critic expects a compact density near 32px so the grid shows 25+ rows, which matches Logiwa. Ask: set `Small: 32`, or add a third `Compact` density (32px, `py-1`, 12px text) to `GRID_DENSITIES`/`grid-footer.tsx`, with an optional `defaultDensity` prop on `useGrid`. M10 can't change this without touching shared grid code.

## Round 2 requests (round 6 additions, 2026-11-10)

- **REQ-R6-1 (Shell, `src/config/nav-config.ts`)**: M10 pages now admit operator and viewer through `inventory.inventory_by_location.view`, but the nav entries for Locations, Warehouse, LP Types, LP Numbers, Mobile Carts and Shipment Packages are still gated only on `settings.*.view`, so those roles cannot reach the pages from the menu. Request: make these nav items any-of `[settings.X.view, "inventory.inventory_by_location.view"]`. REQ-R4-1 (granting real view keys) is still the cleaner long-term fix.
- **REQ-R6-2 (UI, `src/components/ui/toaster.tsx`)**: add a stable `data-toast` attribute and `role="status"` to each toast so critics and e2e tests can detect toasts. Today they look for `[data-sonner-toast]`, which this Radix toaster never renders.
- **REQ-R6-3 (Grid, `src/components/grid/data-grid-header.tsx`)**: on right-aligned headers, `headerTip` is rendered at the far left of the flex-row-reverse group, past the invisible sort affordance, so the info icon floats away from its label. M10 dropped its headerTip as a workaround. Request: render the tip next to the label and keep the sort affordance on the outside.

## Round 2 requests (round 7 additions, 2026-11-10)

- **REQ-R7-1 (UI, `src/components/ui/toaster.tsx`)**: the `info` toast variant uses `bg-primary` / `text-primary` (brand red), so neutral progress and info toasts look like errors. Use `bg-info` / `text-info`. M10 no longer uses an info toast for "Preparing labels…" (it shows a neutral inline status in the grid instead), but every other module's info toasts are still red.
- **REQ-R7-2 (UI, `src/components/ui/select.tsx`, `src/components/ui/input.tsx`)**: an open Select trigger uses `data-[state=open]:border-primary ring-primary/25`, and the native `Input`/`Select` use `focus:border-primary`. Both are brand red, the same as the error border. `control-styles.ts` already uses `border-info` for focus, so align these two to `info` and keep red only for `aria-invalid`. M10 overrides this locally in `form-controls.tsx` (`FOCUS_NEUTRAL`), but other modules' forms still show red focus.
- **REQ-R7-3 (Seed, `src/server/db/seed/facility.ts`)**: seeded license plates (PC-00009, PLT0000051, …) are inserted with 0 length, width, height and weight even when their LP type has dimensions. Copy `length/width/height` and `emptyWeight → weight` from the LP type when seeding, the same as `createLpNumbers` does. The dev DB was backfilled once (122 rows).
- **REQ-R7-4 (Dev server / release gate)**: during round 7 the shared dev server went down (ECONNREFUSED) and, after it came back, every **dynamic** API route (`/api/locations/[id]`, `/api/lp-types/[id]/change-log`, `/api/warehouses/[id]/change-log`, and others) returned HTML 500 "Jest worker encountered 2 child process exceptions, exceeding retry limit". Static routes kept working. This comes from the Next dev worker pool, not module code: the vitest route-smoke suite runs the same handlers green. The dev server needs a clean restart (`rm -rf .next/dev`), and REQ-R4-3 (a gate that runs `next build && next start` plus a smoke fetch) is still the sign-off requirement the critic asked for. M10 did not restart the shared server, per the run rules.
- **REQ-R7-5 (Shell, `src/components/layout/page-header.tsx`)**: Logiwa's page helper text includes contextual doc links ("Create a Warehouse", "Learn more about LP types"). `PageHeader.helper` only accepts a string and the app has no help center. Request: an optional `helperLink?: { href: string; label: string }` (or `helper: ReactNode`), plus a docs/help route to link to. M10 will add the links once there is somewhere to send them, and avoids dead links until then.
- **REQ-R7-6 (Grid, `src/components/grid/data-grid-body.tsx`)**: add `data-row-id={row.id}` to `<tr>` (and `data-index` on the non-virtual path), plus an optional `onRowHover` prop. M10 prefetches detail routes on row hover by delegating on `tr[data-index]`, which only exists on the virtualised path.

### REQ-J1-1 (judge round 1) — Location zone ↔ product group match (owner: admin-settings / data-setup)

`src/components/admin/data-setup/lookup-type-fields.tsx` `location_zone` case has priority + max-locations-per-SKU only. Please add a multi-select "Matched product groups" (lookup `product_group`, stored in the zone's lookup meta as `productGroupIds: string[]`) and persist it via `lookups.ts` toMeta/fromMeta. The putaway action `checkProductGroupLocationZoneMatch` (src/server/domain/putaway-actions.ts) can then read it. M10 links to the zone master from Locations → Setup.

### REQ-J1-2 (judge round 1) — Release gate (settles REQ-R4-3)

M10 added `tests/e2e/facility-config/smoke.spec.ts` (6 facility pages + location detail: API 200, page 200, H1, no page errors). Request Foundation to run it in CI against `next build && next start` (E2E_BASE_URL) before any release. On the shared dev server, routes time out under concurrent compiles from other agents (seen 2026-11-10: 60 s goto timeouts on /settings/* while /locations passed in 13 s); that is a dev-server load issue, not a route defect.

## Round 2 requests

- **REQ-J2-1 (Grid, `src/components/grid/*` use-grid-data):** add an optional `initialData` (first page rows plus total) so that server components can stream the first grid page. M10 pages would then never sit on a skeleton while the client fetch runs. M10 will pass it from the `/locations` and `/settings/*` server pages once the prop exists.
- **REQ-J2-2 (Release gate):** still pending (see REQ-J1-2). The shared dev server hung again on 2026-11-10: `/login` did not answer within 120 s. A clean `next build && next start` plus `tests/e2e/facility-config/smoke.spec.ts` is the sign-off.

## Round 2 requests (parity round 4 additions, 2026-11-10)

- **REQ-R8-1 (Grid, `src/components/grid/data-grid-header.tsx`): header baseline on right-aligned columns.** The outer header `<span>` and the sort `<button>` both use `flex-row-reverse` when `meta.align === "right"`. A flex container takes its baseline from its first item in _flex order_. Reversed, that first item is the icon-only element: the invisible `ArrowUpDown` (`h-3`) inside the button, or the `InfoTip` button when there is a tip. Neither has a text baseline, so the label of every right-aligned sortable column sits 1-2 px above the left-aligned headers. The critic saw this on /settings/warehouses LOCATIONS and /locations WALKING PATH. Fix: for right alignment, keep DOM order and use `justify-end` (e.g. `flex w-full justify-end`), and keep the sort arrow outside the label/tip pair. Alternatively, add `items-baseline` to both flex rows so the text label sets the baseline. This also settles REQ-R6-3 (tip far from the label). M10 workaround: the Walking path tip is now a native `title` on the header label, so there is no InfoTip in that header. LOCATIONS still shows the 1 px offset until this lands.
- **REQ-R8-2 (Grid, `src/components/grid/grid-footer.tsx`): Rows per page select is empty before hydration.** In the server HTML, and whenever the client hasn't hydrated, the page-size select shows an empty box. Render the selected label on the server (e.g. `<SelectValue>{`Show ${pageSize} items`}</SelectValue>`, or a static fallback text inside the trigger) so the control never looks broken.
- **REQ-R8-3 (Grid, `src/components/grid/data-grid-body.tsx` `SlowLoadNotice`): no feedback without hydration.** `SlowLoadNotice` is driven by a client timer, so if hydration fails (the critic saw "Router action dispatched before initialization" on a saturated server) the user gets endless skeleton rows. M10 now adds its own server-rendered, CSS-timed `HydrationStallNotice` (`facility-shared.tsx`: fades in after 10 s, plain-link Reload, removed on hydration) to every M10 page and Suspense fallback. Consider moving this into `PageSkeleton` / the app shell so every module gets it.
- **REQ-R8-4 (Foundation, `src/app/api/me/route.ts`): `contextOptions.warehouses` should leave out inactive warehouses** (or return `isActive`). Today a deactivated warehouse still shows in the header context picker and in every other module's warehouse picker. M10 pickers now filter inactive warehouses using `/api/warehouses` flags (`useWarehouseOptions().selectable`), and keep a record's own inactive warehouse on edit.
- **REQ-R8-5 (Release gate / infra): the production servers on :3100/:3111/:3112 serve stale HTML.** Their pages reference `/_next/static/chunks/*.css|js` that now return 404 (text/plain), because `.next` was rebuilt under the running processes. APIs still work: the M10 dynamic-route matrix ran there with zero 500s, in 3-9 ms per call. UI checks against them fail, though: pages are unstyled, never hydrate, and show the error boundary. Each gate run needs its own `distDir` or a restart after every build. The shared dev server on :3000 did not answer `/api/health` within 60-90 s for this entire round.

## Round 2 requests (parity round 5 additions, 2026-11-10)

- **REQ-R9-1 (Foundation, `src/server/domain/change-log.ts`): entity names and field labels for M10 entities.** `ENTITY_LABELS` has no `lp_type`, `warehouse`, `mobile_cart` or `shipment_package`, so the Foundation writers produce "Lp type X is created.". Generic labels read "Is Locked" / "Max Sku Qty", and `recordUpdate` stores "Walking Path Priority is modified. --> 77" (double space) when the old value is empty. M10 now writes its own rows through `logCreate` / `logUpdate` / `logDelete` in `locations-shared.ts`, which use `src/lib/grid-defs/facility/change-log-copy.ts`: "LP Type X is created.", "Locked", "Max SKU qty", and "(blank) --> 77". Please (a) add `lp_type: "LP Type"`, `warehouse: "Warehouse"`, `mobile_cart: "Mobile Cart"`, `shipment_package: "Shipment Package"` to `ENTITY_LABELS`, (b) render empty sides as "(blank)" in `recordUpdate` / `recordLine` messages, and (c) strip a leading "Is " and upper-case SKU / LP in `humanize`, so rows other modules write about these entities (for example `license-plates.ts` `create`) read the same way.
- **REQ-R9-2 (Foundation, `src/server/domain/license-plates.ts` `create`, and `src/server/repositories/purchase-orders-receive.ts`): new LPs should copy their LP type's dimensions.** LPs created from packing or receiving are inserted with length, width, height and weight set to 0. Copy `length`, `width`, `height` from the LP type and set `weight` to the type's `emptyWeight`. The M10 grid and detail now show the type's dimensions as a fallback (effective SQL in `lp-numbers.ts`) and compute Actual volume as L × W × H, so KSC-00007 reads 24 × 16 × 12 / 4,608. Other consumers of `license_plates` still read the stored zeros.
- **REQ-R9-3 (Shell, toaster and feedback tab): toasts and the "Feedback & Updates" tab cover grid controls.** The bottom-right toast sits over the grid footer's "Export As Excel" button, and the fixed side tab overlaps the row-kebab column at 1440×900 on every grid. Offset the toaster above the sticky grid footer (for example `bottom: calc(var(--grid-footer-h, 56px) + 16px)`), and make the feedback tab collapsible, or move it outside the content column.
- **REQ-R9-4 (Wizard, `src/components/ui/wizard/use-wizard.ts`): step errors can be wiped by blur re-validation (probable cause, not proven).** The wizard form uses `mode: "onTouched"` with no resolver. On blur or change of a touched field, RHF re-validates that field against its (empty) built-in rules and removes any error set through `setError`, including the step-schema errors the wizard sets on Next. M10 re-asserts its cross-field errors (`useCrossFieldError` watches the field's error state), but other wizards can still lose a refine message silently. Consider re-running `check()` for the current step on field blur once the step is flagged, or using a resolver for the active step.

## Round 2 requests (parity round 6 additions, 2026-11-10)

- **REQ-R10-1 (Foundation, `src/server/auth/permission-catalog-data.ts`): add a Delete action for LP Numbers.** `page("lp_numbers", "LP Numbers", [...])` has no Delete, so the new LP delete/void (`POST /api/lp-numbers/bulk-delete`) is gated by `settings.lp_numbers.edit`. Please add "Delete" (`settings.lp_numbers.delete`), granted to admin and manager. M10 will then switch the route and the kebab/bulk gate to it (one-line changes in `bulk-delete/route.ts` and `lp-numbers-page.tsx`).
- **REQ-R10-2 (Platform, `src/app/api/change-log/route.ts`): deleted-entity audit (still REQ-R4-2).** M10 Delete rows now store the record's warehouse as `parent_entity_type = 'warehouse'`, `parent_entity_id = <warehouseId>`. Every M10 `/api/<entity>/[id]/change-log` route returns the stored rows of a deleted record, authorized against that warehouse (`changeLogResultOrDeleted` in `locations-shared.ts`). The platform `GET /api/change-log?entityType=location&entityId=<deleted>` still returns 404 "Location not found". Please use the same fallback: when the entity row is gone, find its Delete row and authorize against `parent_entity_id` when the parent type is warehouse. Note that the platform change log of a warehouse (which includes parent-linked rows) now also lists "Location X is deleted." rows. That is intended.
- **REQ-R10-3 (Imports, `src/server/imports/pipeline.ts`): record the channel in `actor.source`.** The pipeline passes `source: <user email>`, so import changes cannot be told apart from UI edits (Logiwa's change log has a SOURCE column: UI, import, integration). M10's handlers now prefix `Import · ` themselves (`locations-import.ts`, `lp-numbers-import.ts`), and the M10 drawer derives the channel (`changeChannel`). Setting `source: \`Import · ${email}\`` in the pipeline would give every module's import rows the channel.
- **REQ-R10-4 (Nav, `src/config/nav-config.ts`): still REQ-R6-1.** Viewer and operator hold `settings.locations.view` / `settings.lp_numbers.view` / … (FLOOR_LOOKUP_PERMISSIONS) and every M10 page renders read-only for them, but the main nav still shows no Locations / Warehouse / LP Types / LP Numbers / Mobile Carts / Shipment Packages links. Each M10 item should be visible to any role holding its view key (or `inventory.inventory_by_location.view` for Locations), even when the parent Settings group is otherwise hidden.
- **REQ-R10-5 (Shell): the "Feedback & Updates" side tab still covers the row-kebab column (REQ-R9-3).** M10 grids keep the kebab column at the right edge, as Logiwa does. Please collapse the tab to an icon, or move it outside `main`.
- **REQ-R10-6 (Fulfillment, put-to-cart): write the cell assignment.** `mobile_cart_cells.order_id` and `job_orders.tote_or_cell` stay null for every cart job in the dev DB (for example KS-CRIT-MC5 / Job005315). The M10 cart drawer now lists the job's orders with picked / planned units and maps a cell when either column is set, but it can only report "Not assigned yet" until the put-to-cart / cart-pick flow records which cell holds which order.
- **REQ-R10-7 (Shared, `src/components/shared/print-options-modal.tsx`): optional record summary slot.** The LP bulk Print now opens this modal directly (one modal, as for locations and carts), with the LPs summarized in the title ("Print LP labels · KR5C-0001, KR5C-0002 +1 more"). A `summary?: ReactNode` prop rendered above the template grid would let every module list the records it is printing.
- **REQ-R10-8 (Shipping): `npm run db:verify` fails with `shipped_without_label=1` (order ccc881a5-9933-476c-9cc3-3170abb8baa1).** This is outside M10, but it blocks a clean ledger sign-off.

## Foundation round 2 pass (2026-11-10, shared-code owner)

- **DONE:** REQ-R2-1 / R2-5 (sticky drawer wizard footer: solid bar with top shadow and `pb-3`; Drawer drops its bottom padding under it), REQ-R2-2 (`PW_CHROMIUM_PATH` override already in `playwright.config.ts`), REQ-R2-3 (`WizardStep.hideHeading`), REQ-R2-6 / R6-3 / R8-1 (header tip next to the label, DOM-order `justify-end`, block-level flex so the label sets the baseline), REQ-R2-8 (indexes `tasks(source_location_id,status)`, `tasks(target_location_id,status)`, migration 0003), REQ-R2-9 (`wizard.applyServerErrors(fieldErrors)` on the controller and the step context; also applied automatically when `onComplete` throws an ApiError with `fieldErrors`), REQ-R2-11 (`BulkAction.pending` spinner; async Combobox shows "Loading options…" with a spinner; static `loading` prop), REQ-R3-1 (neutral disabled destructive bulk action), REQ-R3-2 (toolbar filter group wraps; bulk row wraps), REQ-R4-1 (viewer gets warehouse / lp types / lp numbers / mobile carts / shipment packages / locations view; roles re-synced), REQ-R4-2 / R10-2 (`/api/change-log` reads a deleted record's history, authorised by its Delete row's warehouse parent), REQ-R6-1 / R10-4 (resolved by the granted view keys: the nav items show for those roles), REQ-R6-2 (`data-toast` + `role="status"` on each toast), REQ-R7-1 (info toast uses the info tokens), REQ-R7-2 (Select/Input/toolbar focus use `info`; red only for invalid), REQ-R7-3 / R9-2 (`license-plates.create` copies L/W/H, empty weight and volume from the LP type), REQ-R7-5 (`PageHeader helperLink` / ReactNode helper), REQ-R7-6 (`data-row-id` + `data-index` on every row, virtual or not), REQ-R8-2 (Select label in the server HTML), REQ-R8-3 (JS-free CSS-timed slow notice in `PageSkeleton` / `DetailPageSkeleton`, shared `components/layout/static-slow-notice.tsx`), REQ-R8-4 (`/api/me` context warehouses exclude inactive ones), REQ-R9-1 (ENTITY_LABELS for lp_type, warehouse, mobile_cart, shipment_package…; "—" for an empty side; `humanize` drops a leading "Is" / trailing "Id" and upper-cases SKU/LP/UOM…), REQ-R9-3 / R10-5 (toasts moved top centre; the Feedback tab already has its own gutter), REQ-R10-1 (`settings.lp_numbers.delete`, granted to admin/manager; bulk-delete route and page gate switched), REQ-R10-3 (import pipeline writes `source: "Import · <email>"`; M10 prefixes made idempotent), REQ-R10-7 (`PrintOptionsModal summary`).
- **Not done:** REQ-R3-3 / J2-1 (server-fetched `initialData` first page), REQ-R5-1 (compact 32 px density), REQ-R9-4 (blur re-validation of flagged steps), REQ-R4-3 / J1-2 / J2-2 / R7-4 / R8-5 (release gate / prod build infra), REQ-R10-6 (put-to-cart cell assignment, M03), REQ-R10-8 (data decision on SO010845; ship now refuses orders whose only labels were voided), J1-1 (M14).

## Round 2 requests (blind-judge repair round 1, 2026-11-10)

- **REQ-J1R-1 (Fulfillment / scanner, M03):** call `assignJobToCart(tx, ctx, { cartId, jobId })` (`src/server/domain/mobile-cart-cells.ts`) when a picker starts a job on a scanned cart. Call `reclaimCartCells` / `releaseCart` when the cart is packed out. Until then, the link is written from the cart drawer (Put on cart), `POST /api/mobile-carts/[id]/job`, and the seed. Packing's cart scan already reads `mobile_cart_cells.order_id`.
- **REQ-J1R-2 (Grid, `src/components/grid/use-grid.ts`):** REQ-J2-1 `initialData` is still the remaining lever for first-paint time. With 5,143 locations the list SQL takes milliseconds, but the first data row lands 1.1–2.0 s after navigation, waiting on hydration plus the client fetch.
- **Note (admin-settings):** M10 flipped `ZONE_PUTAWAY_SETTINGS_ENFORCED` to true in `src/lib/grid-defs/admin/lookups.ts` because put-away now reads all three zone settings. It also reworded the zone priority info text in `lookup-type-fields.tsx`. The 2 failing `round4-parity` tests (SO-type flags, Order tag merge) are unrelated in-flight changes.
