# KitStak Master Fix List

**Statuses updated through Dec 8, 2026 (P0 and P1 pass, and F-32 closed)**, America/Chicago. The list was built on Dec 1, 2026, and F-71 to F-75 were added Dec 7, 2026. Fixes are listed by day in [Fixed Dec 8, 2026: P0 and P1 pass](#fixed-dec-8-2026-p0-and-p1-pass), [Fixed Dec 8, 2026: P2 pass](#fixed-dec-8-2026-p2-pass) and [Fixed Dec 7, 2026](#fixed-dec-7-2026).

Every still-open item across CRM, WMS, Projects, and Pulse, deduplicated from the Glow Co. trial, the Nov 28 E2E, the noise audit, the PR #87 review plus live check, the live Shopify order-inflow test, and the Dec 1 cross-app check after linking. Verified fixes are marked closed. Status is a snapshot as of Dec 8, 2026, America/Chicago.

Use the checkboxes (`- [ ]`) to track items in GitHub. Recorded status on this list is not a live checklist; update an item when it is fixed.

## What's still open

**6 items are still open (1 open, 5 partly fixed), and 66 are fixed but need a retest. No P0 is open:** 11 P0 fixes need a live retest, and F-09 is closed.

The Dec 7 fixes, the P2 pass and the P0 and P1 pass all merged by Dec 8, 2026. Nothing is closed until it is checked live, and many fixes need a production step first (see each Fixed section). Still open: F-33 (needs a live repro). F-32 (CI) is closed: [#180](https://github.com/KitStak/kitstak-platform/pull/180) merged with every check green. Partly fixed: F-24, F-25, F-27, F-28 and F-29. Login drops on Dec 1 were from a deploy in progress, not a product bug, and are left off this list.

### Totals

| | Count |
| --- | ---: |
| Items on the list | 75 |
| P0 | 12 |
| P1 | 37 |
| P2 | 26 |

| App | Count |
| --- | ---: |
| WMS | 49 |
| Pulse | 5 |
| CRM | 4 |
| Projects | 5 |
| Suite | 12 |

| Type | Count |
| --- | ---: |
| Bug | 34 |
| Missing | 14 |
| Noise | 9 |
| Money | 8 |
| Misleading | 7 |
| Infra | 3 |

| Status | Count |
| --- | ---: |
| open | 1 |
| partly fixed | 5 |
| needs retest | 66 |
| closed | 3 |

Eighteen items (F-47 to F-64) come from the live Shopify test, and six (F-65 to F-70) from the cross-app check after linking, both on Dec 1, 2026. Test data changed during the link-up: project BTGC is now linked to the WMS client, and Pulse job J-1004 was created from the CRM deal. Two items were regressions from PR #87 (F-10, F-30); both are fixed in the P0 and P1 pass and need a retest. Five are partly fixed (F-24, F-25, F-27, F-28, F-29). Several E2E items are marked not re-verified since Nov 28, 2026. Five items (F-71 to F-75) come from the bug list check on Dec 7, 2026.

Where money should live, from the trial: WMS owns the contract, the rate card, and the bill. Pulse owns internal labor and margin, with revenue fed from the WMS bill. Projects owns onboarding tasks, not revenue. CRM owns the relationship and a deal value labelled monthly or projected.

## Fixed Dec 8, 2026: P0 and P1 pass

Merged to main on Dec 8, 2026: the P0 fixes in [#176](https://github.com/KitStak/kitstak-platform/pull/176) and the P1 fixes in [#178](https://github.com/KitStak/kitstak-platform/pull/178). Every item needs a retest live before it is marked closed, and partly fixed items say what is still to do. These migrations run on deploy: WMS tenant 0004, 0008, 0009, 0010, 0011, 0013, 0014, 0018, 0020 and 0021, and Pulse 0021. F-32 moved to its own PR and is now closed: [#180](https://github.com/KitStak/kitstak-platform/pull/180) merged on Dec 8, 2026 (see F-32 in the full list). It adds Ledger migration 0017 and Projects migration 0010, which run on deploy.

| ID | Pri | App | Screen | PR | Still to do in production |
| --- | --- | --- | --- | --- | --- |
| F-01 | P0 | WMS | Shipment order > Create new job | [#176](https://github.com/KitStak/kitstak-platform/pull/176) | Re-run allocation on the 65 Glow Co. kit orders. Fix: Kit to Order kits allocate, pick and pack from their components (tenant migration 0004). |
| F-03 | P0 | WMS | Return station | [#176](https://github.com/KitStak/kitstak-platform/pull/176) | Turn Pack type match back on in the sandbox. Fix: returns accept eaches of a case-shipped order, counted in units. "Receive anyway" with a reason covers a real pack type mismatch (new permission canOverridePackType). |
| F-06 | P0 | WMS | Order types / Ship / VAS fees | [#176](https://github.com/KitStak/kitstak-platform/pull/176) | Add a Customer Pickup VAS fee for Glow Co. (for example $1.75 per order), or a Shipment fee with the pickup Charge If. Return Additional Item fees already on rate cards start billing restocked extra units from the next calculation. Fix: a Customer pickup (will call) ship method needs no label to ship and is never on End of Day. Charge If "SO - Is Customer Pickup" is added. Customer Pickup and Return Additional Item VAS fees bill automatically. |
| F-07 | P0 | WMS | 3PL Billing fees / header | [#176](https://github.com/KitStak/kitstak-platform/pull/176) | Set the Glow Co. contract bill day to the 1st (cancel existing bills or duplicate the contract first). Add $500 setup and $700 programming as one-time fees. Run `deploy/data-fixes/2026-12-08-glow-storage-on-bill-day.sql` after the deploy. Fix: rate card rules for additional piece, one-time fees with a due day, contract bill day, "On Bill Day" storage, kitting and label cost markup (tenant migrations 0008 to 0010). |
| F-10 | P1 | Pulse | Pulse Home | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: Pulse Home counts losing and at-risk programs, with a Programs risk link. |
| F-11 | P1 | CRM | Deal chips / Profit tab | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: a won deal can link to an existing open Pulse job for its client ("Link J-x"). |
| F-12 | P1 | CRM | Deals board / deal panel / account | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Existing CRM boards keep the old title and settings; rename the field or set open deals only by hand if wanted. Fix: won or lost deals get probability 100 or 0 and move to Closed won or Closed lost. Pipeline counts open deals only. The template field is renamed "Deal value, monthly". |
| F-13 | P1 | WMS | Lists with "Select all N matching" | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: Select all N matching acts on every matching row, up to 1,000 per bulk action (200 for Shipments and End of Day). |
| F-14 | P1 | WMS | 3PL Billing > Calculate dialog | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: recalculating an overlapping draft bill keeps its bill number. Already cancelled drafts stay for the audit trail. |
| F-15 | P1 | WMS | Putaway tab | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: putaway confirms keep the row current; a real conflict reloads the list with a clear message. |
| F-16 | P1 | WMS | Work order > Auto-assign sources | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: work order auto-assign takes storage first, then free pick faces, then pick faces holding stock for open orders; never allocated units. |
| F-17 | P1 | WMS | PO import / Edit order / Billing form dates | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Live check: type dates in Edit order and the billing contract. Fix: typed dates save without leaving the field and accept month-first dates. PO import has a PO Date column and reads dates in the warehouse time zone. |
| F-18 | P1 | Pulse | Programs > Track in Pulse / Jobs | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: the Pulse Jobs note names each tracked program and links its job. |
| F-19 | P1 | WMS | Receive / Putaway / Transfer / Locations | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: quantities show their pack type (cases vs eaches) on Receive, Putaway, Transfer and Locations. Location capacity has a unit. Area type mapping is shown in import results. Putaway now moves whole packs (it used to treat units as cases). |
| F-20 | P1 | WMS | Kit detail / Kit Inventory / Create job | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: Kit capacity uses free stock without double counting. Failed kit orders become Shortage with the reason on the order. |
| F-21 | P1 | WMS | Report Hub / Schedules; Pulse Reports > Scheduled | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Pulse needs RESEND_API_KEY and EMAIL_FROM. Live check: Build now on a Pulse schedule. Fix: WMS schedules take a client filter, there is a new Billing lines report, and no email is prefilled. Pulse schedules now email the CSV. |
| F-22 | P1 | WMS | Shipments / customer email | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Set EMAIL_CUSTOMER_SENDS to on or an allowlist. Delivery mail is not sent (nothing marks a shipment delivered). Fix: shipping an order emails the customer. The Shipments grid shows Yes, Held or No with why (tenant migration 0013). |
| F-23 | P1 | WMS | Allocation / Job Type | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: standalone Allocate on the orders list. Every warehouse gets a default ECOM-PICK picking job type (tenant migration 0018). |
| F-24 | P1 | WMS | Products / Locations import, Replenishment, Transfer | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Partly fixed. Still to do: a manual replenishment trigger and a per-row transfer destination. Fixed so far: product import takes Kit Type and Kit Components. Location import maps Pallet to Racks and Staging to Floor, and has Replenishment Type. |
| F-25 | P1 | WMS | Receiving | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Partly fixed. Still to do: billing still uses product weight; a "Case weight" fee condition is needed. Fixed so far: receive items has a Case weight (lb) field and shows the receiving fee weight band (tenant migration 0014). |
| F-26 | P1 | WMS | Create RMA | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: custom RMA code (unique per client), 8 more return reasons, a restock switch at Create RMA, and restock into the pick face pack type (tenant migrations 0020, 0021). |
| F-27 | P1 | Pulse | Log work | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Partly fixed. Still to do: hide Overtime, Scrap and Rework. Fixed so far: warehouse units sync onto fed jobs, and the log says where units come from. |
| F-28 | P1 | CRM | Account card / Connected records | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Partly fixed. Still to do: fix the Industry address data by hand (source not found in code). Fixed so far: connected records show once. |
| F-29 | P1 | Suite | CRM Won → WMS / Projects / Pulse | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Partly fixed. Still to do: prompts after a Shopify connection or a Won deal, a Pulse client without a job, and a client code suggestion. Fixed so far: pick a CRM account when creating a WMS client. Pick a deal or account to prefill a new project. |
| F-30 | P1 | WMS | Locations | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: the New location button stays visible on Locations. |
| F-31 | P1 | Pulse | Alerts | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: margin alerts use the job's own target and refresh on load (Pulse migration 0021). |
| F-49 | P1 | WMS | Shopify channel / Returns | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: a Shopify refund on a shipped order creates an expected return. |
| F-50 | P1 | WMS | Shipment order totals (Shopify import) | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: Shopify shipping, discount and tax are in the order total (tenant migration 0011). |
| F-51 | P1 | WMS | Shipment order carrier / service (Shopify import) | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Map methods on the new tab. Fix: Shopify shipping methods map to a carrier service. |
| F-52 | P1 | WMS | Shipment order lines (Shopify kit import) | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: Kit lines weigh what their components weigh when the kit has no weight. |
| F-53 | P1 | WMS | Shipment order package weight | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: package weight shows in the unit it was saved in. |
| F-54 | P1 | WMS | Shipment order > Download billing charges | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: Download billing charges always gives a file or a message. |
| F-55 | P1 | WMS | Connect Shopify store dialog | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: a plain message when Shopify refuses the app credentials. |
| F-66 | P1 | Projects | Project Client 360 | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: Projects can link an existing Pulse job (the picker route was never served). |
| F-68 | P1 | Suite | WMS client / app links | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Live check: the CRM queries were not run against a real CRM database. Fix: the WMS client page shows connected apps with Link to CRM, Start a project and Link to Pulse. |
| F-69 | P1 | Suite | CRM Home / Projects Home | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | None. Fix: CRM and Projects home show the date in the person's own time zone. |
| F-70 | P1 | Suite | WMS app switcher | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Check that URL_CRM and URL_WMS in deploy/secrets.env are the kitstak.app domains, run `node deploy/push-env.mjs`, then redeploy WMS. Fix: app switchers use the real kitstak.app domains in production. |
| F-74 | P1 | WMS | Work orders > component picking | [#178](https://github.com/KitStak/kitstak-platform/pull/178) | Live check: confirm the DUDE fewest lots order. Fix: work order sourcing also uses the job type's allocation algorithm within each location group (first fixed in #137 on Dec 7). |

## Fixed Dec 8, 2026: P2 pass

The P2 pass, merged to main on Dec 8, 2026. Each item is marked needs retest until it is checked live. None of these PRs adds a migration. F-45 is closed with no change needed. F-33 stays open: it could not be reproduced from the code and needs a live repro.

Customer email is held ([#174](https://github.com/KitStak/kitstak-platform/pull/174)). Ledger invoices, estimates, statements and reminders, WMS reports to anyone who is not warehouse staff, and trial, plan and payment mail do not send until `EMAIL_CUSTOMER_SENDS=on` is set in deploy/secrets.env and `deploy/push-env.mjs` is run. Sign-in codes, resets, invites, welcome and teammate mail still go. `EMAIL_CUSTOMER_ALLOWLIST` lets test addresses through. Resend showed no customer email sent as of Dec 8, 2026.

| ID | Pri | App | Screen | PR | Still to do in production |
| --- | --- | --- | --- | --- | --- |
| F-34 | P2 | WMS | Shipment orders / completed job | [#162](https://github.com/KitStak/kitstak-platform/pull/162) | None. Create label is also on the order page's Other actions menu. |
| F-35 | P2 | WMS | Return orders / Work orders lists | [#143](https://github.com/KitStak/kitstak-platform/pull/143) | None. |
| F-36 | P2 | WMS | Work orders search | [#145](https://github.com/KitStak/kitstak-platform/pull/145) | None. |
| F-37 | P2 | WMS | Dashboard | [#147](https://github.com/KitStak/kitstak-platform/pull/147), [#170](https://github.com/KitStak/kitstak-platform/pull/170) | None. Help > Setup guide reopens the finished checklist. |
| F-38 | P2 | WMS | Products / Work orders / Return orders columns; kit wizard | [#160](https://github.com/KitStak/kitstak-platform/pull/160) | Anyone who saved column choices keeps them; reset the grid layout to see the new defaults. |
| F-39 | P2 | CRM | CRM Home | [#146](https://github.com/KitStak/kitstak-platform/pull/146) | None. |
| F-40 | P2 | WMS | Users | [#150](https://github.com/KitStak/kitstak-platform/pull/150) | None. |
| F-41 | P2 | Pulse | Job detail / Profit tabs; Projects view tabs | [#144](https://github.com/KitStak/kitstak-platform/pull/144), [#153](https://github.com/KitStak/kitstak-platform/pull/153) | None. |
| F-42 | P2 | WMS | Location edit, kit detail, Receive, bill detail, Order Operations, EOD, nav | [#167](https://github.com/KitStak/kitstak-platform/pull/167), [#168](https://github.com/KitStak/kitstak-platform/pull/168) | None. Putaway Best skips staging locations, and bulk labels open as one file. |
| F-43 | P2 | Suite | CRM boards and dashboards; Projects detail; remaining WMS lists | [#149](https://github.com/KitStak/kitstak-platform/pull/149), [#155](https://github.com/KitStak/kitstak-platform/pull/155) | None. New Deals boards only; existing boards keep their columns. |
| F-44 | P2 | Projects | Automations / Forms / notification email | [#159](https://github.com/KitStak/kitstak-platform/pull/159), [#165](https://github.com/KitStak/kitstak-platform/pull/165) | Check that Projects task saves feel instant; slow saves log as `[projects] slow action` in Vercel. A separate notification email (KS-31) was left out by decision. |
| F-46 | P2 | Suite | E2E leftovers from Nov 28 | [#152](https://github.com/KitStak/kitstak-platform/pull/152), [#157](https://github.com/KitStak/kitstak-platform/pull/157), [#169](https://github.com/KitStak/kitstak-platform/pull/169), [#175](https://github.com/KitStak/kitstak-platform/pull/175), [#173](https://github.com/KitStak/kitstak-platform/pull/173) | KS-10, KS-15, KS-19 and KS-21 could not be reproduced from code; recheck them live. Portal now has Resend on pending invites and the billing team list (#175). #173 limits WMS resend of a billing-only invite to owners, names the person who resent it, and counts it toward the daily invite cap. |
| F-56 | P2 | WMS | Integrations > Shopify channel row | [#151](https://github.com/KitStak/kitstak-platform/pull/151) | None. |
| F-57 | P2 | WMS | Shopify channel history | [#166](https://github.com/KitStak/kitstak-platform/pull/166) | None. |
| F-58 | P2 | WMS | Integrations > Shopify channel list | [#166](https://github.com/KitStak/kitstak-platform/pull/166) | None. |
| F-59 | P2 | WMS | Fulfillment nav / /fulfillment/orders | [#164](https://github.com/KitStak/kitstak-platform/pull/164) | None. |
| F-60 | P2 | WMS | Shipped orders list | [#161](https://github.com/KitStak/kitstak-platform/pull/161) | Reset the grid layout if the tracking column was resized before. |
| F-61 | P2 | WMS | Shipment / label panels | [#163](https://github.com/KitStak/kitstak-platform/pull/163), [#172](https://github.com/KitStak/kitstak-platform/pull/172) | None. Real carrier quotes now also show the account name. The Test label tag also shows on End of Day rows and in the return label carrier picker. |
| F-62 | P2 | WMS | Connect Shopify store / connection settings | [#158](https://github.com/KitStak/kitstak-platform/pull/158) | None. |
| F-63 | P2 | WMS | Shopify connection > download interval | [#154](https://github.com/KitStak/kitstak-platform/pull/154) | None. |
| F-64 | P2 | WMS | Shopify connection settings | [#156](https://github.com/KitStak/kitstak-platform/pull/156) | Map store SKUs on the store's SKU mapping tab after Download Products. |
| F-67 | P2 | Projects | Project Client 360 > Warehouse | [#148](https://github.com/KitStak/kitstak-platform/pull/148) | None. |

## Fixed Dec 7, 2026

Merged to main on Dec 7, 2026. Each item is marked needs retest until it is checked live. F-09 is closed as by design. F-72 and F-75 merged earlier, on Dec 3, 2026, and are listed here so every fix has an entry.

| ID | Pri | App | Screen | PR | Still to do in production |
| --- | --- | --- | --- | --- | --- |
| F-02 | P0 | WMS | 3PL Billing > Calculate | [#138](https://github.com/KitStak/kitstak-platform/pull/138) | Run the rate card audit, then recalculate the November draft bills before approving them. |
| F-04 | P0 | WMS | Return station > Quarantine | [#136](https://github.com/KitStak/kitstak-platform/pull/136) | Run the quarantine backfill: dry run first, then `--apply`. |
| F-05 | P0 | WMS | 3PL Billing > fee conditions | [#138](https://github.com/KitStak/kitstak-platform/pull/138) | Run the rate card audit (`billing:rate-card-audit`) and fix any fee it lists. |
| F-08 | P0 | Suite | WMS bill, Projects BTGC2, Pulse J-1003, CRM deal | [#140](https://github.com/KitStak/kitstak-platform/pull/140) | None. Pulse migration 0020 was applied Dec 7. Set each job's revenue source on the job. |
| F-47 | P0 | WMS | Shopify channel > order download | [#133](https://github.com/KitStak/kitstak-platform/pull/133) | None. |
| F-48 | P0 | WMS | Shopify channel > order download | [#133](https://github.com/KitStak/kitstak-platform/pull/133) | None. |
| F-65 | P0 | Suite | WMS to Pulse / CRM after linking | [#140](https://github.com/KitStak/kitstak-platform/pull/140), [#134](https://github.com/KitStak/kitstak-platform/pull/134) | None. Pulse migration 0020 was applied Dec 7. The app links prompt is still F-68. |
| F-71 | P1 | Projects | Programs > DUDE task order | [#135](https://github.com/KitStak/kitstak-platform/pull/135) | Projects migration 0009 was applied Dec 7 and rewrote 0 keys. Check that DUDE-22 and DUDE-23 now sort and save. |
| F-72 | P2 | Projects | Programs > Quick add build | [#108](https://github.com/KitStak/kitstak-platform/pull/108) | None. Merged Dec 3, 2026. Retest on a test program, not DUDE, since a retest creates a real build. |
| F-73 | P1 | Suite | Programs > Pulse job J-26137 | [#135](https://github.com/KitStak/kitstak-platform/pull/135) | Run the cancelled builds script: dry run, then `--apply --credit-closed`. Closed months stay as they are; a matching credit posts in the current month. |
| F-74 | P1 | WMS | Work orders > component picking | [#137](https://github.com/KitStak/kitstak-platform/pull/137) | Confirm what the DUDE fewest lots rule orders by (the rule now drives work order picking). |
| F-75 | P2 | WMS | Work orders > Print kit barcode | [#112](https://github.com/KitStak/kitstak-platform/pull/112), [#116](https://github.com/KitStak/kitstak-platform/pull/116) | None. Merged Dec 3, 2026. Print from the Kit summary after Build kits and check that LOT, WO and QTY fill in. |

Production commands (from the repo root with deploy/secrets.env):

```bash
node deploy/with-prod-db.mjs pnpm --filter kitstak-wms exec tsx scripts/quarantine-backfill.ts
node deploy/with-prod-db.mjs pnpm --filter kitstak-wms run billing:rate-card-audit
node deploy/with-prod-db.mjs pnpm -F kitstak-pulse programs:cancelled-builds <org-slug>
```

Add `--apply` to the backfill, and `--apply --credit-closed` to the cancelled builds script, after reviewing the dry run.

## P0

Recorded status, not a live checklist. This page is updated when an item is fixed.

- [ ] **F-01** · P0 · WMS · Bug · needs retest · Shipment order > Create new job: Kit to Order never allocates.
- [ ] **F-02** · P0 · WMS · Money · needs retest · 3PL Billing > Calculate: Activity done after about 6 PM Chicago is dated the next day.
- [ ] **F-03** · P0 · WMS · Bug · needs retest · Return station: Receiving a return failed: "Pack type Each was not shipped on the order (Return Process: Pack type match)" because orders shipped as Case.
- [ ] **F-04** · P0 · WMS · Bug · needs retest · Return station > Quarantine: Quarantined kit K204 lands at BGT-RET-01 with status "Stock" and free qty 1, so it can be allocated.
- [ ] **F-05** · P0 · WMS · Money · needs retest · 3PL Billing > fee conditions: Receiving fees are "weight < 40" and "weight > 40"; a case of exactly 40 lb matches neither.
- [ ] **F-06** · P0 · WMS · Money · needs retest · Order types / Ship / VAS fees: No customer pickup (will-call) order type or ship method; Ship requires an active label.
- [ ] **F-07** · P0 · WMS · Money · needs retest · 3PL Billing fees / header: No "first piece included, $X each additional" rule (workaround: $2.50 per order + $0.50 every piece, because the $0.35 label is already in the $3.00 order fee).
- [ ] **F-08** · P0 · Suite · Money · needs retest · WMS bill, Projects BTGC2, Pulse J-1003, CRM deal: Four apps show four revenues for the same day: WMS draft bill $3,023 (expected $3,017); Projects BTGC2 $1,154 (218 × $3.00 + $500 setup, no receiving, returns or pickups); Pulse J-1003 $500 (setup fee only) against $1,306.80 labor, −161% margin; CRM deal $22,018 (projected monthly) with chip "1 program · $1,154 this month".
- [x] **F-09** · P0 · Suite · Infra · closed · Plan / checkout (Stripe): On Nov 28, bundling CRM + WMS and continuing to checkout on this trial account opened live Stripe (session ID starts with cs_live_), not test mode.
- [ ] **F-47** · P0 · WMS · Bug · needs retest · Shopify channel > order download: Shopify cancellations are not synced.
- [ ] **F-48** · P0 · WMS · Bug · needs retest · Shopify channel > order download: Shopify order edits are not synced.
- [ ] **F-65** · P0 · Suite · Money · needs retest · WMS to Pulse / CRM after linking: WMS activity still never reaches Pulse or CRM after the Projects-to-WMS client link and a new Pulse job J-1004 created from the CRM deal.

Full detail for each P0 item is in [Full list](#full-list).

## From live Shopify test (Dec 1, 2026)

Recorded status from the storefront-to-WMS run on Dec 1, 2026, America/Chicago. Not a live checklist.

| ID | Pri | Type | Status | Screen | What's wrong |
| --- | --- | --- | --- | --- | --- |
| F-47 | P0 | Bug | needs retest | Shopify channel > order download | Shopify cancellations are not synced. #1011 was cancelled and fully refunded at 6:34 PM Chicago; SO000007 stayed Open and allocatable after two scheduled downloads (6:37 and 6:43). |
| F-48 | P0 | Bug | needs retest | Shopify channel > order download | Shopify order edits are not synced. #1009 was edited from qty 3 to 2 ($144 to $96) at 6:35 PM Chicago; SO000009 still showed qty 3 and $144 after the same download runs. |
| F-49 | P1 | Missing | needs retest | Shopify channel / Returns | A post-ship refund in Shopify creates no RMA, return, or alert in WMS. #1003 (SO000006), already shipped, had its $24 item refunded with restock on in Shopify. |
| F-50 | P1 | Money | needs retest | Shipment order totals (Shopify import) | Imported order totals only add line prices, so shipping, discounts, and tax are dropped. Shipping and tax are stored as $0. #1003 shows $24 in WMS against Shopify's $32; #1005 shows $98 against $103.20 (Express, with BGTEST10 taking 10% off). |
| F-51 | P1 | Missing | needs retest | Shipment order carrier / service (Shopify import) | Shopify shipping methods (Standard, Express) are not mapped. Carrier, service, and requested option were None on every imported order. |
| F-52 | P1 | Bug | needs retest | Shipment order lines (Shopify kit import) | Kit SKUs (GLW-K201 through GLW-K205) import as a single line and are not exploded into components. Kit weight shows 0.00 oz. #1004 came in as GLW-K201. |
| F-53 | P1 | Bug | needs retest | Shipment order package weight | Weight units flip between the item and the package. On SO000006 (#1003), GLW-1001 imported at 9.92 oz, but the package weight showed 9.92 lb. |
| F-54 | P1 | Bug | needs retest | Shipment order > Download billing charges | The "Download billing charges" button on the order does nothing: no file, no toast, no message. Billing capture for shipped SO000006 (#1003) could not be verified. |
| F-55 | P1 | Bug | needs retest | Connect Shopify store dialog | A failed Shopify token request shows Shopify's raw HTML error page in the toast: "Couldn't validate the store: 400 : <!DOCTYPE html>...Oauth error invalid_request". |
| F-56 | P2 | Bug | needs retest | Integrations > Shopify channel row | The channel row still says Last order "None yet" after #1003 through #1011 were imported. |
| F-57 | P2 | Missing | needs retest | Shopify channel history | Channel history rows are not clickable and have no run detail. |
| F-58 | P2 | Bug | needs retest | Integrations > Shopify channel list | Clicking the store row opens the Edit dialog directly, instead of a channel detail or history view. |
| F-59 | P2 | Bug | needs retest | Fulfillment nav / /fulfillment/orders | `/fulfillment/orders` returns a 404, and the Fulfillment nav dropdown did not render. |
| F-60 | P2 | Bug | needs retest | Shipped orders list | The shipped list truncates tracking. SO000006 showed 1ZKS156203236324, missing the last two digits of 1ZKS15620323632438. |
| F-61 | P2 | Misleading | needs retest | Shipment / label panels | The sandbox carrier displays as "UPS · UPS Ground" on the order and label panels, even though the carrier is BG-TEST Sandbox Carrier. |
| F-62 | P2 | Misleading | needs retest | Connect Shopify store / connection settings | Saving the connection requires linking a Shopify location to a warehouse, but the dialog does not say so up front. Shop location had to be linked to TEAM21, the only option, before settings would save. |
| F-63 | P2 | Misleading | needs retest | Shopify connection > download interval | The minimum download interval is 5 minutes. Entering 1 is silently corrected to 5. |
| F-64 | P2 | Missing | needs retest | Shopify connection settings | There is no SKU-mapping setting in the Shopify connection. |

Store `w2raum-8j` was connected to WMS as a Custom App (Client ID and Secret) under BG-TEST Glow Co., warehouse TEAM21. Nine paid Bogus Gateway orders (`#1003`–`#1011`) plus one declined card were placed. What worked: the connection (after a fresh secret), the scheduled 5-minute download (the 6:32 PM run imported all six new orders with no manual click), address, SKU, and quantity import, and the allocate, pick, pack, and ship of `SO000006` (`#1003`) on BG-TEST Sandbox Carrier. Tracking `1ZKS15620323632438` was pushed back to Shopify at 6:18 PM (Send Shipment Info 1/1). Shopify marked the order Fulfilled and sent a ship-confirm email to mike@team-01.com.

Not listed as WMS bugs: storefront pickup was unavailable (Shopify said "No locations in United States with your items"), and Shopify reused the customer name "BG Test A" for the same email.

Trackable list:

- [ ] **F-47** · P0 · WMS · Bug · needs retest · Shopify channel > order download: Shopify cancellations are not synced.
- [ ] **F-48** · P0 · WMS · Bug · needs retest · Shopify channel > order download: Shopify order edits are not synced.
- [ ] **F-49** · P1 · WMS · Missing · needs retest · Shopify channel / Returns: A post-ship refund in Shopify creates no RMA, return, or alert in WMS.
- [ ] **F-50** · P1 · WMS · Money · needs retest · Shipment order totals (Shopify import): Imported order totals only add line prices, so shipping, discounts, and tax are dropped.
- [ ] **F-51** · P1 · WMS · Missing · needs retest · Shipment order carrier / service (Shopify import): Shopify shipping methods (Standard, Express) are not mapped.
- [ ] **F-52** · P1 · WMS · Bug · needs retest · Shipment order lines (Shopify kit import): Kit SKUs (GLW-K201 through GLW-K205) import as a single line and are not exploded into components.
- [ ] **F-53** · P1 · WMS · Bug · needs retest · Shipment order package weight: Weight units flip between the item and the package.
- [ ] **F-54** · P1 · WMS · Bug · needs retest · Shipment order > Download billing charges: The "Download billing charges" button on the order does nothing: no file, no toast, no message.
- [ ] **F-55** · P1 · WMS · Bug · needs retest · Connect Shopify store dialog: A failed Shopify token request shows Shopify's raw HTML error page in the toast: "Couldn't validate the store: 400 : <!DOCTYPE html>...Oauth error invalid_request".
- [ ] **F-56** · P2 · WMS · Bug · needs retest · Integrations > Shopify channel row: The channel row still says Last order "None yet" after #1003 through #1011 were imported.
- [ ] **F-57** · P2 · WMS · Missing · needs retest · Shopify channel history: Channel history rows are not clickable and have no run detail.
- [ ] **F-58** · P2 · WMS · Bug · needs retest · Integrations > Shopify channel list: Clicking the store row opens the Edit dialog directly, instead of a channel detail or history view.
- [ ] **F-59** · P2 · WMS · Bug · needs retest · Fulfillment nav / /fulfillment/orders: `/fulfillment/orders` returns a 404, and the Fulfillment nav dropdown did not render.
- [ ] **F-60** · P2 · WMS · Bug · needs retest · Shipped orders list: The shipped list truncates tracking.
- [ ] **F-61** · P2 · WMS · Misleading · needs retest · Shipment / label panels: The sandbox carrier displays as "UPS · UPS Ground" on the order and label panels, even though the carrier is BG-TEST Sandbox Carrier.
- [ ] **F-62** · P2 · WMS · Misleading · needs retest · Connect Shopify store / connection settings: Saving the connection requires linking a Shopify location to a warehouse, but the dialog does not say so up front.
- [ ] **F-63** · P2 · WMS · Misleading · needs retest · Shopify connection > download interval: The minimum download interval is 5 minutes.
- [ ] **F-64** · P2 · WMS · Missing · needs retest · Shopify connection settings: There is no SKU-mapping setting in the Shopify connection.

Full detail for F-47 through F-64 is in [Full list](#full-list).

## Cross-app check (Dec 1, 2026)

Recorded after linking project BTGC to the WMS client and creating Pulse job J-1004, Dec 1, 2026, America/Chicago. Not a live checklist.

| ID | Pri | App | Type | Status | Screen | What's wrong |
| --- | --- | --- | --- | --- | --- | --- |
| F-65 | P0 | Suite | Money | needs retest | WMS to Pulse / CRM after linking | WMS activity still never reaches Pulse or CRM after the Projects-to-WMS client link and a new Pulse job J-1004 created from the CRM deal. Pulse J-1004, program BTGC2, and Pulse Home all show $0 revenue, $0 cost, and 0 orders. Missing from Pulse and CRM: the 9 imported Shopify orders (SO000004 to SO000012), the SO000006 shipment, tracking 1ZKS15620323632438, and the $13.70 label cost. The CRM deal Updates and Activity tabs have no WMS entries. Revenue for today's work may also wait on the next automatic bill run (see F-07); the gap is not only missing links. Related money-model issue: F-08. |
| F-66 | P1 | Projects | Missing | needs retest | Project Client 360 | Client 360 copy says "Link a Pulse job to see what this work earns…", but there is no Link a Pulse job control. The only button is "Track profit for this project", which opens Pulse. |
| F-67 | P2 | Projects | Missing | needs retest | Project Client 360 > Warehouse | After the WMS client was linked, the Warehouse section shows aggregates only: 8 open orders, 219 shipped in the last 7 days, and the latest receipt BGT-PO-GLOW-001. There is no per-order or shipment detail (SO000006, tracking, or the $13.70 label), and no tasks were generated from WMS orders. |
| F-68 | P1 | Suite | Missing | needs retest | WMS client / app links | Before linking, the WMS client (Glow Co. LLC / BGGLOW) had no links to CRM, Pulse, or Projects. After the Projects link, the WMS client shows only the Projects chip, with no CRM or Pulse link. Nothing notifies or prompts the user to link the apps after a Shopify connection or a Won deal. See also F-29 (create the client once). |
| F-69 | P1 | Suite | Bug | needs retest | CRM Home / Projects Home | At about 7 PM CT on Dec 1, 2026, the CRM and Projects home pages showed "Wednesday, December 2", which is the UTC date rather than America/Chicago. |
| F-70 | P1 | Suite | Bug | needs retest | WMS app switcher | The WMS app switcher sends WMS to http://localhost:3000 and CRM to crm-kitstakllc.vercel.app instead of the production domains (wms.kitstak.app and crm.kitstak.app). |

Test data changed: project BTGC is now linked to the WMS client (Glow Co. LLC / BGGLOW). Client 360 then showed a live Warehouse section (8 open orders, 219 shipped in 7 days, latest receipt BGT-PO-GLOW-001). Pulse job J-1004 was created from the CRM deal because there was no way to link the existing J-1003 (see F-11). The WMS client record now shows a Projects chip.

Re-confirmed and not added again: Pulse Home still says no job is at risk, or $0 this month, while 2 alerts flag J-1003 at -13% (F-10). The CRM Won deal still shows 80% probability and forecast 17,614 (F-12). No way to link an existing Pulse job, and the resulting duplicate J-1004, is merged into F-11, with the J-1003 redirect in F-18. The 12/30 automatic bill run and missing $13.70 label-cost charge line are merged into F-07.

Trackable list:

- [ ] **F-65** · P0 · Suite · Money · needs retest · WMS to Pulse / CRM after linking: WMS activity still never reaches Pulse or CRM after the Projects-to-WMS client link and a new Pulse job J-1004 created from the CRM deal.
- [ ] **F-66** · P1 · Projects · Missing · needs retest · Project Client 360: Client 360 copy says "Link a Pulse job to see what this work earns…", but there is no Link a Pulse job control.
- [ ] **F-67** · P2 · Projects · Missing · needs retest · Project Client 360 > Warehouse: After the WMS client was linked, the Warehouse section shows aggregates only: 8 open orders, 219 shipped in the last 7 days, and the latest receipt BGT-PO-GLOW-001.
- [ ] **F-68** · P1 · Suite · Missing · needs retest · WMS client / app links: Before linking, the WMS client (Glow Co. LLC / BGGLOW) had no links to CRM, Pulse, or Projects.
- [ ] **F-69** · P1 · Suite · Bug · needs retest · CRM Home / Projects Home: At about 7 PM CT on Dec 1, 2026, the CRM and Projects home pages showed "Wednesday, December 2", which is the UTC date rather than America/Chicago.
- [ ] **F-70** · P1 · Suite · Bug · needs retest · WMS app switcher: The WMS app switcher sends WMS to http://localhost:3000 and CRM to crm-kitstakllc.vercel.app instead of the production domains (wms.kitstak.app and crm.kitstak.app).

Full detail for F-65 through F-70 is in [Full list](#full-list).

## Bug list check (Dec 7, 2026)

Added from the KitStak bug list on Dec 7, 2026, after checking what merged since Dec 3. None is still open: all five are fixed in code and need a retest.

| ID | Pri | App | Type | Status | Screen | What's wrong |
| --- | --- | --- | --- | --- | --- | --- |
| F-71 | P1 | Projects | Bug | needs retest | Programs > DUDE task order | DUDE-22 and DUDE-23 have invalid order keys (z00022 and z00023). PR #104 made new builds create next to them, but the keys themselves were still wrong when checked on Dec 7, before PR #135. No code in the repo writes that shape, so the source is unknown. |
| F-72 | P2 | Projects | Bug | needs retest | Programs > Quick add build | Quick add build dropped the WO from the build title (for example `build 817 DW-FP-18-10 WO1462 fri` gave `DW-FP-18-10 · Dec 4`), so builds had to be renamed by hand. PR #108 (merged Dec 3) reads the WO and puts it in the title. |
| F-73 | P1 | Suite | Money | needs retest | Programs > Pulse job J-26137 | Pulse still holds output from 19 cancelled DUDE builds, about 11,000 packs and $14,511.73 too high. PR #114 (merged Dec 3) stops cancelled output from counting from now on, but the lines already in Pulse were not removed. |
| F-74 | P1 | WMS | Bug | needs retest | Work orders > component picking | Picking ignored the "DUDE fewest lots" allocation rule. WO1462 was split over 3 lots, oldest first, including an 8-unit remnant. |
| F-75 | P2 | WMS | Bug | needs retest | Work orders > Print kit barcode | The print dialog ignored the label template picked. PR #116 fixed that, and PR #112 added lot, expiry, WO and qty to the Product Label. Not yet checked: LOT, WO and QTY fill in when the label is printed from a built WO. |

Trackable list:

- [ ] **F-71** · P1 · Projects · Bug · needs retest · Programs > DUDE task order: DUDE-22 and DUDE-23 have invalid order keys (z00022 and z00023).
- [ ] **F-72** · P2 · Projects · Bug · needs retest · Programs > Quick add build: Quick add build dropped the WO from the build title, so builds had to be renamed by hand.
- [ ] **F-73** · P1 · Suite · Money · needs retest · Programs > Pulse job J-26137: Pulse still holds output from 19 cancelled builds, about 11,000 packs and $14,511.73 too high.
- [ ] **F-74** · P1 · WMS · Bug · needs retest · Work orders > component picking: Picking ignored the "DUDE fewest lots" allocation rule.
- [ ] **F-75** · P2 · WMS · Bug · needs retest · Work orders > Print kit barcode: Label template choice is fixed; LOT, WO and QTY on a label printed from a built WO still need a check.

Full detail for F-71 through F-75 is in [Full list](#full-list).

## Full list

Every open item, F-01 through F-75, with priority, app, type, status, screen, repro, why it matters, suggested fix, and source notes.

### Scan table

| ID | Pri | App | Type | Status | Screen | What's wrong |
| --- | --- | --- | --- | --- | --- | --- |
| F-01 | P0 | WMS | Bug | needs retest | Shipment order > Create new job | Kit to Order never allocates. The allocator looks for stock of the kit SKU, not its components: "GLW-K201-F26 needs 1, 0 allocatable: no stock in this warehouse". All 65 Glow Co. kit orders failed. The same failure hit BGT-KIT-1 in the Nov 28 E2E ("needs 5, 0 allocatable"). Product help text still says "Assembled per order from its components at pick time." Switching to Kit to Stock with open orders gave no warning. Work orders only support kit-to-stock kits (KS-08). |
| F-02 | P0 | WMS | Money | needs retest | 3PL Billing > Calculate | Activity done after about 6 PM Chicago is dated the next day. "Current period to date" (11/30-11/30) returned $0.00 after all receiving, shipping and returns; a custom range 11/30-12/01 billed $3,023. The $0.00 bill still showed a "Successful" badge and "Calculation complete", with every fee saying "No activity in this period". |
| F-03 | P0 | WMS | Bug | needs retest | Return station | Receiving a return failed: "Pack type Each was not shipped on the order (Return Process: Pack type match)" because orders shipped as Case. The only workaround was turning off the company-wide Pack type match setting. Save is below the fold; the toggle alone does not persist. The setting is still off in the sandbox. |
| F-04 | P0 | WMS | Bug | needs retest | Return station > Quarantine | Quarantined kit K204 lands at BGT-RET-01 with status "Stock" and free qty 1, so it can be allocated. |
| F-05 | P0 | WMS | Money | needs retest | 3PL Billing > fee conditions | Receiving fees are "weight < 40" and "weight > 40"; a case of exactly 40 lb matches neither. Storage tiers read 1-99 / 99-499 / 499-inf, so 99 and 499 sit in two tiers. |
| F-06 | P0 | WMS | Money | needs retest | Order types / Ship / VAS fees | No customer pickup (will-call) order type or ship method; Ship requires an active label. The two Glow Co. pickups were marked by a note, got labels, appeared on the EOD manifest (218 packages; 216 really went to a carrier), and billed as $3 ecommerce orders ($6 extra versus $1.75 each). Customer pickup and return additional item only bill when someone logs a VAS operation by hand (Reference number required). Restocking a second unit does not create the $0.50 fee. |
| F-07 | P0 | WMS | Money | needs retest | 3PL Billing fees / header | No "first piece included, $X each additional" rule (workaround: $2.50 per order + $0.50 every piece, because the $0.35 label is already in the $3.00 order fee). No one-time fee (only Recurring, so a $500 setup would bill every period). No bill-on-day-of-month setting. After approval the header says "Next auto-run 12/30/2026 bills 11/30/2026 to 12/29/2026"; storage would bill at period end, not on the 1st. The $500 setup and $700 programming never landed on the WMS bill. Kitting work orders create no billable or VAS activity, and the rate card has no kitting line. The Dec 1 cross-app check also found that today's SO000006 shipment will not be billed until that 12/30 auto-run (last run 11/30), and the $13.70 label cost is not a charge line, so Pulse has no bill line for today's work (see F-65 and F-08). |
| F-08 | P0 | Suite | Money | needs retest | WMS bill, Projects BTGC2, Pulse J-1003, CRM deal | Four apps show four revenues for the same day: WMS draft bill $3,023 (expected $3,017); Projects BTGC2 $1,154 (218 × $3.00 + $500 setup, no receiving, returns or pickups); Pulse J-1003 $500 (setup fee only) against $1,306.80 labor, −161% margin; CRM deal $22,018 (projected monthly) with chip "1 program · $1,154 this month". Pulse did not pick up $654 per-order revenue after a Projects build ("Pulse is $654.00 off. Last sync 1 hour ago"). Creating a Pulse job from a won deal pastes the whole $22,017.50 as one job's revenue at "Job margin 100% Healthy" / Profit $22,017.50 with $0 cost (review also showed $19,800). Projects booked the setup fee as Nov 30 revenue ("First month with revenue") before the contract starts, and a Pulse card also showed "Revenue this month $0.00" beside $500 job-to-date. The rate card was typed in three places. Units were logged a second time as a Projects build so Pulse could see them ("Units for this job come from builds in Projects."). |
| F-09 | P0 | Suite | Infra | closed | Plan / checkout (Stripe) | On Nov 28, bundling CRM + WMS and continuing to checkout on this trial account opened live Stripe (session ID starts with cs_live_), not test mode. Stripe Link also opened a sign-in code prompt for the account email. The page showed 10 days free, then $3,084.48 per year starting December 8, 2026, $0.00 due today. Stopped before a card was entered. |
| F-10 | P1 | Pulse | Bug | needs retest | Pulse Home | After PR #87 the header says "No job is losing money or at risk" while 2 open alerts flag J-1003 at −13% margin. That job is missing from "Jobs that need you". Cause: profit.ts now excludes program_job from losing / at-risk counts when programs are enabled, and no Programs-level risk line was added. The older contradiction "Every open job is on track" plus "1 job needs you" is fixed, and the empty card now points at alerts. Alerts did exist at −13% (the trial had also seen "Nothing needs you right now" at −161.4%). |
| F-11 | P1 | CRM | Misleading | needs retest | Deal chips / Profit tab | The Glow Co. deal still offered only "Won, no Pulse job yet" / "New Pulse job from this deal" (or "Create Pulse job from this deal") even though J-1003 already existed. There is no way to link an existing Pulse job to the deal. The Dec 1 cross-app check confirmed this: using that button created a duplicate job, J-1004 (Planned, $22,017.50), next to J-1003 for the same client. J-1003 still does not appear in Pulse job lists, and /jobs/J-1003 redirects to /programs/BTGC2 (F-18). The older Projects message "No WMS client is connected to this project yet" is outdated: project BTGC is now linked to the WMS client. |
| F-12 | P1 | CRM | Misleading | needs retest | Deals board / deal panel / account | Won deal still at 80% close probability with forecast 17,614; grouped under "This quarter" not "Closed won"; Next step still "Discovery call with Maya Chen"; Owner and Expected close blank. Account Pipeline value 22,017.50 on a deal that is already Won. $22,018 is the projected monthly value but is labelled Deal value. |
| F-13 | P1 | WMS | Bug | needs retest | Lists with "Select all N matching" | Select all acts only on the 100 rows on the page. Allocation took 3 passes (100 / 100 / 18), pick and pack execute 8 rounds, labels 3 runs. |
| F-14 | P1 | WMS | Bug | needs retest | 3PL Billing > Calculate dialog | The dialog says a recalculation "keeps its bill number", but each recalc made a new number (...01 to ...04) and cancelled the old draft. Three cancelled drafts remain in the list. |
| F-15 | P1 | WMS | Bug | needs retest | Putaway tab | A stale table gave 409 CONFLICT "This item changed since you opened it" until Refresh after each confirm. |
| F-16 | P1 | WMS | Bug | needs retest | Work order > Auto-assign sources | FEFO auto-assign pulled components from pick faces that open orders rely on (WO4 from 1002 and 1010, WO5 from 1006). |
| F-17 | P1 | WMS | Bug | needs retest | PO import / Edit order / Billing form dates | The expected receiving date column is ignored; the PO date became the import date. On Edit order, a typed Scheduled pickup date does not persist. On the billing form, typing a Calc. start date leaves Save disabled; you must click the day in the calendar. |
| F-18 | P1 | Pulse | Bug | needs retest | Programs > Track in Pulse / Jobs | Track in Pulse completed with no visible change; BTGC2 stayed under "Not tracked yet" while /jobs said "1 program is tracked under Programs". J-1003 is hidden from /jobs ("No open jobs"); /jobs/J-1003 redirects to the program page. J-1002 had to be created by hand just to get a client, then Track in Pulse made J-1003. Pulse still cannot create a client except by saving a job ("Pulse adds it as a client when you save"). Re-confirmed in the Dec 1 cross-app check: /jobs/J-1003 still redirects to /programs/BTGC2, and J-1003 does not appear in the Pulse job lists. |
| F-19 | P1 | WMS | Misleading | needs retest | Receive / Putaway / Transfer / Locations | Cases are labelled as units: "15 lines · 2,400 units selected" (those were cases), "23,040 units waiting" beside "2,880 Case" rows, "600 free units move" (600 cases). Location capacity Qty has no unit. Area type "Pick" silently became "Picking" and "Reserve" became "Storage". |
| F-20 | P1 | WMS | Misleading | needs retest | Kit detail / Kit Inventory / Create job | A kit showed ATP −15 and "Buildable kits 0 - No component has enough stock" with components in stock. "Total Inventory Capacity" adds built kits that are already allocated; "Pending Order Qty" equals built qty; "Net Kitting Capacity 381" vs 400 on hand. Create job said "70 of 100 orders match this job's rules"; failed kit orders stay "Open", not Shortage, and the reason shows only in the pre-create dialog. |
| F-21 | P1 | WMS | Missing | needs retest | Report Hub / Schedules; Pulse Reports > Scheduled | WMS has 33 reports, no billing report, and no client-filtered daily report. A schedule sends the on-screen view and cannot filter by client, so "BGGLOW Transaction History daily" emails every client. Pulse's scheduled report is an in-app note only: "No email is sent". The WMS Transaction History schedule dialog prefilled a personal gmail address. |
| F-22 | P1 | WMS | Bug | needs retest | Shipments / customer email | After shipping SO000003 to mike@team-01.com, Shipments showed "Shipment mail sent: No". No setting was found to turn shipment emails on. A billing invite and an Email Delivery test to the same address did arrive from no-reply@mail.kitstak.com. |
| F-23 | P1 | WMS | Missing | needs retest | Allocation / Job Type | There is no standalone Allocate. Allocation only runs when creating a picking job, which first needed a new Job Type (5-step wizard, BGT-PICK-ECOM). |
| F-24 | P1 | WMS | Missing | partly fixed | Products / Locations import, Replenishment, Transfer | Kits cannot be imported as products (wizard, then a Kit-components import). Location import rejects "Staging" and "Pallet" types. No bulk pick-face capacity import; locations bulk update has no replenishment column. No manual replenishment trigger. Multi-select Transfer sends every row to one destination, so 15 pick faces took 15 transfers. |
| F-25 | P1 | WMS | Missing | partly fixed | Receiving | No case weight on the receive dialog, PO, or receipts. The under/over 40 lb split is only visible later on the bill. |
| F-26 | P1 | WMS | Missing | needs retest | Create RMA | No custom RMA code (CSV codes went in Note); 6 fixed reasons; no restock flag at RMA. Restocked units land as Each at BGT-RET-01 while pick faces hold Case. |
| F-27 | P1 | Pulse | Missing | partly fixed | Log work | Units cannot be typed ("Units for this job come from builds in Projects."). One row per job, so receiving, putaway, kitting, pick/pack and returns hours cannot be split. Overtime, Scrap and Rework columns have no meaning for 3PL fulfillment. |
| F-28 | P1 | CRM | Bug | partly fixed | Account card / Connected records | Industry holds the street address ("E 6th Street, Suite 200, Austin, TX 78702 +1"). Connected records lists each contact and deal twice ("Contacts" and "Linked here"). The Deals column, Connected records, and Pipeline value all repeat the same deal. |
| F-29 | P1 | Suite | Missing | partly fixed | CRM Won → WMS / Projects / Pulse | The same client, name and price were typed into CRM, WMS, Projects and Pulse. Pulse can only create a client by saving a job. A WMS client (BGGLOW) had to be created by hand after the deal was Won. |
| F-30 | P1 | WMS | Bug | needs retest | Locations | The "New location" button is missing; only a "More" menu shows. Likely hidden by the PR #87 CSS rule that hides [data-slot='page-primary'] when main:has([data-list-empty] .bg-primary). That :has() rule is fragile if the empty-state class appears on a non-empty page, or if a primary uses a different class. |
| F-31 | P1 | Pulse | Bug | needs retest | Alerts | On Nov 28 an alert stayed stale until "Check now" (KS-23). The margin rule still compares against the rule threshold (thresholdBp), not the job target; PR #87 only stores targetBp in new alert params. Home no longer claims all-clear while an alert is open, and on Dec 1 two J-1003 alerts were visible at −13%, so the old Alerts empty state "Nothing needs you right now" is not the current failure (see F-10). |
| F-32 | P1 | Suite | Infra | closed | GitHub / CI | No GitHub Actions workflows exist (no .github/workflows). Green on PR #87 meant only that Vercel builds passed. The PR notes Pulse 1 and Projects 4 failing unit tests (also failing on main), WMS time-budget or seed-timeout failures, and 4 CRM lint errors. Playwright e2e selectors were updated but not run. |
| F-33 | P2 | WMS | Bug | open | Work order create toast / Cancel order | The create toast showed the previous code ("WO000003 created" twice). After a cancel, the header still said Open until reload ("1 of 1 order cancelled"). |
| F-34 | P2 | WMS | Bug | needs retest | Shipment orders / completed job | On Nov 28, Ship order said SO000002 had no active shipping label. Create label was greyed out on the finished job, so the label was made under Shipments. Web pick and pack were force-completed under Job > Tasks. |
| F-35 | P2 | WMS | Noise | needs retest | Return orders / Work orders lists | Duplicate counts remain after PR #87: Return orders shows "All lines 7" next to "Completed 7"; Work orders shows "All 5" next to "Completed 5". Other list rules on the 11 checked pages passed (one header, no zero chips, pager only when needed, one primary). |
| F-36 | P2 | WMS | Noise | needs retest | Work orders search | A search for zzzz correctly shows "No work orders match" with a Clear filters button, but the table header still shows above it, slightly misaligned. |
| F-37 | P2 | WMS | Noise | needs retest | Dashboard | The "Your warehouse is ready" setup banner is still on the Dashboard. PR #87 left setup banners undone. The Dashboard itself is much quieter (donuts gone). |
| F-38 | P2 | WMS | Noise | needs retest | Products / Work orders / Return orders columns; kit wizard | Products still shows about 37 columns, mostly empty flags (Fragile, Oversized, Poster, Foldable, Digital product). PR #87 left default column sets unchanged: Work orders 22 columns, including a Pulse panel "Create Pulse job from this work order"; Return orders 29 columns, plus "Counts are lines" and "Return rules in force" with 8 toggles. The kit wizard asks Currency (20 options), Tax rate, FNSKU, and "Digital?". |
| F-39 | P2 | CRM | Noise | needs retest | CRM Home | Home still has the "All set" banner, Recently visited count tiles, and "Start from a template" after boards already exist. Other Home noise from the Nov 28 audit (four empty-state cards linking to My work, an empty Favorites card, a date line plus greeting, competing New board vs Import) was not all re-listed on Dec 1, but Home was confirmed still noisy. |
| F-40 | P2 | WMS | Noise | needs retest | Users | PR #87 explicitly left "Last sign-in: Never" unchanged. |
| F-41 | P2 | Pulse | Noise | needs retest | Job detail / Profit tabs; Projects view tabs | PR #87 left Projects view tabs and Pulse Profit tabs unchanged. The Nov 28 Pulse job-detail audit (score 5) had 8 KPI cards that repeated margin, profit and cost, plus chart blurbs. Pulse Profit was score 4. |
| F-42 | P2 | WMS | Noise | needs retest | Location edit, kit detail, Receive, bill detail, Order Operations, EOD, nav | Location edit still offers Mezzanine/Aisle/Rack, Cell display member, ABC code, Color code, Print & apply on packing, and Location capacity type; location group "Pick zone" repeats zone chip PICK. Kit detail showed on-hand, ATP and related cards at 0, and "Incomplete dimensions 0.00 × 0.00 × 0.00". Receiving defaulted to TEAM21-RECV; putaway Best chips pointed at TEAM21-PACK/SHIP/RET; 60 stacked green putaway toasts appeared. Bill detail listed unused fees at 0.00, "Detailed 0", and "Exported to integration: No - approve first". Order Operations showed 622 tasks (311 pick + 311 pack) for 218 orders. Execute required at least 3 characters for a target. The End of Day header checkbox also selects old manifests; a "Manifests not closed" banner remains for an 11/28 manifest; "100 label files are ready" was pop-up blocked. Task Management, Putaway & reports, and Receiving History overlap; Shipment History, Carrier Shipment Details, and EOD show the same shipments. |
| F-43 | P2 | Suite | Noise | needs retest | CRM boards and dashboards; Projects detail; remaining WMS lists | UI noise on pages not re-checked after PR #87's five rules. CRM: My work, Inbox, and Workspace header stacks and empty filters; Deals board five bands, 14 columns, overlapping Pipeline tabs, and six header controls; Sales Dashboard $0 KPIs and stage counts that do not match the Deals board (KS-07); Contacts, Accounts, and Activities similar stacks. Projects: project detail repeats identity; dashboard was not customizable (KS-30). Cross-app: detail pages repeat identity 3-5 times; mixed Create / Add / New verbs. WMS pages outside the Dec 1 11-list check (Job management, Count Plan, Packing Station, which had contradictory today counts) may still have leftover patterns. |
| F-44 | P2 | Projects | Bug | needs retest | Automations / Forms / notification email | Deal-won automation ran on a poll or after Check now, not instantly; it did then create project New deal (key ND) with 8 tasks (KS-26). A public form created a task with SO000001 in the description, but Linked records stayed empty (KS-28). Notification emails can only go to the account email (KS-31). Saves took 9-20 seconds (KS-25). |
| F-45 | P2 | Suite | Infra | closed | Pulse alerts CSV / WMS scheduled-report subjects | PR #87 renamed Pulse alerts CSV severity from "Heads up" to "Warning", sentence-cased WMS scheduled-report email subjects, and renamed "End Of The Day" to "End of the day". Existing BG-TEST schedule subjects will change. |
| F-46 | P2 | Suite | Bug | needs retest | E2E leftovers from Nov 28 | Still-relevant E2E items not already covered above, not re-verified since Nov 28: trial banners said Dec 9 while billing and Stripe said Dec 8 (KS-04); sample deals installed with no owners and $0 values (KS-06); a billing-only invite blocked Add user in WMS with "A user with this email already exists" (KS-09); Deals selection bar said "2 Deals selected" after renaming one (KS-10); Getting started stayed at 0% after a toast that the workspace was ready (KS-11); 28 CRM automation recipes have no email action (KS-12); PO side panel showed Client None while order details showed BG-TEST Client (KS-13); vendor shipping and billing read "No address on file" (KS-14); a PO draft disappeared and came back with one product, not cleanly reproduced (KS-15); contact delete had no confirm, then an empty-state banner over still-visible group headers (KS-17); /returns returned 404 (KS-18; Return station did work in the trial); the app catalog stayed on "Loading the app catalog…" (KS-19); Excel export did not download immediately and appeared later in history (KS-20); automations badges flickered 3 vs 1 in CRM and 0 then 1 in Projects (KS-21, KS-27). |
| F-47 | P0 | WMS | Bug | needs retest | Shopify channel > order download | Shopify cancellations are not synced. #1011 was cancelled and fully refunded at 6:34 PM Chicago; SO000007 stayed Open and allocatable after two scheduled downloads (6:37 and 6:43). |
| F-48 | P0 | WMS | Bug | needs retest | Shopify channel > order download | Shopify order edits are not synced. #1009 was edited from qty 3 to 2 ($144 to $96) at 6:35 PM Chicago; SO000009 still showed qty 3 and $144 after the same download runs. |
| F-49 | P1 | WMS | Missing | needs retest | Shopify channel / Returns | A post-ship refund in Shopify creates no RMA, return, or alert in WMS. #1003 (SO000006), already shipped, had its $24 item refunded with restock on in Shopify. |
| F-50 | P1 | WMS | Money | needs retest | Shipment order totals (Shopify import) | Imported order totals only add line prices, so shipping, discounts, and tax are dropped. Shipping and tax are stored as $0. #1003 shows $24 in WMS against Shopify's $32; #1005 shows $98 against $103.20 (Express, with BGTEST10 taking 10% off). |
| F-51 | P1 | WMS | Missing | needs retest | Shipment order carrier / service (Shopify import) | Shopify shipping methods (Standard, Express) are not mapped. Carrier, service, and requested option were None on every imported order. |
| F-52 | P1 | WMS | Bug | needs retest | Shipment order lines (Shopify kit import) | Kit SKUs (GLW-K201 through GLW-K205) import as a single line and are not exploded into components. Kit weight shows 0.00 oz. #1004 came in as GLW-K201. |
| F-53 | P1 | WMS | Bug | needs retest | Shipment order package weight | Weight units flip between the item and the package. On SO000006 (#1003), GLW-1001 imported at 9.92 oz, but the package weight showed 9.92 lb. |
| F-54 | P1 | WMS | Bug | needs retest | Shipment order > Download billing charges | The "Download billing charges" button on the order does nothing: no file, no toast, no message. Billing capture for shipped SO000006 (#1003) could not be verified. |
| F-55 | P1 | WMS | Bug | needs retest | Connect Shopify store dialog | A failed Shopify token request shows Shopify's raw HTML error page in the toast: "Couldn't validate the store: 400 : <!DOCTYPE html>...Oauth error invalid_request". |
| F-56 | P2 | WMS | Bug | needs retest | Integrations > Shopify channel row | The channel row still says Last order "None yet" after #1003 through #1011 were imported. |
| F-57 | P2 | WMS | Missing | needs retest | Shopify channel history | Channel history rows are not clickable and have no run detail. |
| F-58 | P2 | WMS | Bug | needs retest | Integrations > Shopify channel list | Clicking the store row opens the Edit dialog directly, instead of a channel detail or history view. |
| F-59 | P2 | WMS | Bug | needs retest | Fulfillment nav / /fulfillment/orders | `/fulfillment/orders` returns a 404, and the Fulfillment nav dropdown did not render. |
| F-60 | P2 | WMS | Bug | needs retest | Shipped orders list | The shipped list truncates tracking. SO000006 showed 1ZKS156203236324, missing the last two digits of 1ZKS15620323632438. |
| F-61 | P2 | WMS | Misleading | needs retest | Shipment / label panels | The sandbox carrier displays as "UPS · UPS Ground" on the order and label panels, even though the carrier is BG-TEST Sandbox Carrier. |
| F-62 | P2 | WMS | Misleading | needs retest | Connect Shopify store / connection settings | Saving the connection requires linking a Shopify location to a warehouse, but the dialog does not say so up front. Shop location had to be linked to TEAM21, the only option, before settings would save. |
| F-63 | P2 | WMS | Misleading | needs retest | Shopify connection > download interval | The minimum download interval is 5 minutes. Entering 1 is silently corrected to 5. |
| F-64 | P2 | WMS | Missing | needs retest | Shopify connection settings | There is no SKU-mapping setting in the Shopify connection. |
| F-65 | P0 | Suite | Money | needs retest | WMS to Pulse / CRM after linking | WMS activity still never reaches Pulse or CRM after the Projects-to-WMS client link and a new Pulse job J-1004 created from the CRM deal. Pulse J-1004, program BTGC2, and Pulse Home all show $0 revenue, $0 cost, and 0 orders. Missing from Pulse and CRM: the 9 imported Shopify orders (SO000004 to SO000012), the SO000006 shipment, tracking 1ZKS15620323632438, and the $13.70 label cost. The CRM deal Updates and Activity tabs have no WMS entries. Revenue for today's work may also wait on the next automatic bill run (see F-07); the gap is not only missing links. Related money-model issue: F-08. |
| F-66 | P1 | Projects | Missing | needs retest | Project Client 360 | Client 360 copy says "Link a Pulse job to see what this work earns…", but there is no Link a Pulse job control. The only button is "Track profit for this project", which opens Pulse. |
| F-67 | P2 | Projects | Missing | needs retest | Project Client 360 > Warehouse | After the WMS client was linked, the Warehouse section shows aggregates only: 8 open orders, 219 shipped in the last 7 days, and the latest receipt BGT-PO-GLOW-001. There is no per-order or shipment detail (SO000006, tracking, or the $13.70 label), and no tasks were generated from WMS orders. |
| F-68 | P1 | Suite | Missing | needs retest | WMS client / app links | Before linking, the WMS client (Glow Co. LLC / BGGLOW) had no links to CRM, Pulse, or Projects. After the Projects link, the WMS client shows only the Projects chip, with no CRM or Pulse link. Nothing notifies or prompts the user to link the apps after a Shopify connection or a Won deal. See also F-29 (create the client once). |
| F-69 | P1 | Suite | Bug | needs retest | CRM Home / Projects Home | At about 7 PM CT on Dec 1, 2026, the CRM and Projects home pages showed "Wednesday, December 2", which is the UTC date rather than America/Chicago. |
| F-70 | P1 | Suite | Bug | needs retest | WMS app switcher | The WMS app switcher sends WMS to http://localhost:3000 and CRM to crm-kitstakllc.vercel.app instead of the production domains (wms.kitstak.app and crm.kitstak.app). |
| F-71 | P1 | Projects | Bug | needs retest | Programs > DUDE task order | DUDE-22 and DUDE-23 have invalid order keys (z00022 and z00023). PR #104 made new builds create next to them, but the keys themselves were still wrong when checked on Dec 7, before PR #135. No code in the repo writes that shape, so the source is unknown. |
| F-72 | P2 | Projects | Bug | needs retest | Programs > Quick add build | Quick add build dropped the WO from the build title (for example `build 817 DW-FP-18-10 WO1462 fri` gave `DW-FP-18-10 · Dec 4`), so builds had to be renamed by hand. PR #108 (merged Dec 3) reads the WO and puts it in the title. |
| F-73 | P1 | Suite | Money | needs retest | Programs > Pulse job J-26137 | Pulse still holds output from 19 cancelled DUDE builds, about 11,000 packs and $14,511.73 too high. PR #114 (merged Dec 3) stops cancelled output from counting from now on, but the lines already in Pulse were not removed. |
| F-74 | P1 | WMS | Bug | needs retest | Work orders > component picking | Picking ignored the "DUDE fewest lots" allocation rule. WO1462 was split over 3 lots, oldest first, including an 8-unit remnant. |
| F-75 | P2 | WMS | Bug | needs retest | Work orders > Print kit barcode | The print dialog ignored the label template picked. PR #116 fixed that, and PR #112 added lot, expiry, WO and qty to the Product Label. Not yet checked: LOT, WO and QTY fill in when the label is printed from a built WO. |

### Fix table

| ID | Pri | App | What's wrong | Why it matters | Suggested fix | Source |
| --- | --- | --- | --- | --- | --- | --- |
| F-01 | P0 | WMS | Kit to Order never allocates. The allocator looks for stock of the kit SKU, not its components: "GLW-K201-F26 needs 1, 0 allocatable: no stock in this warehouse". All 65 Glow Co. kit orders failed. The same failure hit BGT-KIT-1 in the Nov 28 E2E ("needs 5, 0 allocatable"). Product help text still says "Assembled per order from its components at pick time." Switching to Kit to Stock with open orders gave no warning. Work orders only support kit-to-stock kits (KS-08). | Blocks kit fulfillment for a real ecommerce program. The only workaround was changing kit type and pre-building on five work orders. | Allocate components for Kit to Order, or hide that kit type until it works. Keep ATP in agreement with Kit Inventory. Warn if kit type changes while orders are open. | Trial; E2E KS-01 and KS-08 (KS-08 not re-verified); PR #87 did not touch the allocator |
| F-02 | P0 | WMS | Activity done after about 6 PM Chicago is dated the next day. "Current period to date" (11/30-11/30) returned $0.00 after all receiving, shipping and returns; a custom range 11/30-12/01 billed $3,023. The $0.00 bill still showed a "Successful" badge and "Calculation complete", with every fee saying "No activity in this period". | A same-day bill can show $0 and look successful. Evening warehouse work disappears from today. | Date activity in the warehouse time zone (America/Chicago). Do not badge a $0 bill as Successful when the period is empty only because of the date boundary. | Trial |
| F-03 | P0 | WMS | Receiving a return failed: "Pack type Each was not shipped on the order (Return Process: Pack type match)" because orders shipped as Case. The only workaround was turning off the company-wide Pack type match setting. Save is below the fold; the toggle alone does not persist. The setting is still off in the sandbox. | Blocks returns unless a company-wide rule is disabled, which then skips pack-type checks for every client. | Allow receiving Each of a Case-shipped order, or offer a per-receipt override. Put Save next to the toggle. | Trial; PR #87 did not change return rules |
| F-04 | P0 | WMS | Quarantined kit K204 lands at BGT-RET-01 with status "Stock" and free qty 1, so it can be allocated. | Quarantined goods can be picked and shipped. | Quarantine should not be free or allocatable until it is released. | Trial; PR #87 review confirmed untouched |
| F-05 | P0 | WMS | Receiving fees are "weight < 40" and "weight > 40"; a case of exactly 40 lb matches neither. Storage tiers read 1-99 / 99-499 / 499-inf, so 99 and 499 sit in two tiers. | Border weights and pallet counts can be billed twice, or not at all. | Use bounds that do not overlap or gap, for example <40 and ≥40, and 1-99 / 100-499 / 500+. | Trial |
| F-06 | P0 | WMS | No customer pickup (will-call) order type or ship method; Ship requires an active label. The two Glow Co. pickups were marked by a note, got labels, appeared on the EOD manifest (218 packages; 216 really went to a carrier), and billed as $3 ecommerce orders ($6 extra versus $1.75 each). Customer pickup and return additional item only bill when someone logs a VAS operation by hand (Reference number required). Restocking a second unit does not create the $0.50 fee. | Pickup orders are billed wrong and look like carrier shipments. Extra restocked units can go unbilled. | Add a pickup method that needs no label, is left off the carrier manifest, and bills $1.75 per order instead of the ecommerce fee. Auto-create the additional-item return fee when a second or later unit is restocked. | Trial; TLDR ($6 extra on the draft bill) |
| F-07 | P0 | WMS | No "first piece included, $X each additional" rule (workaround: $2.50 per order + $0.50 every piece, because the $0.35 label is already in the $3.00 order fee). No one-time fee (only Recurring, so a $500 setup would bill every period). No bill-on-day-of-month setting. After approval the header says "Next auto-run 12/30/2026 bills 11/30/2026 to 12/29/2026"; storage would bill at period end, not on the 1st. The $500 setup and $700 programming never landed on the WMS bill. Kitting work orders create no billable or VAS activity, and the rate card has no kitting line. The Dec 1 cross-app check also found that today's SO000006 shipment will not be billed until that 12/30 auto-run (last run 11/30), and the $13.70 label cost is not a charge line, so Pulse has no bill line for today's work (see F-65 and F-08). | The real rate card cannot be expressed. Storage would bill on the wrong day. Setup and programming have no correct home on the WMS contract. A same-day shipment stays invisible to billing and Pulse until the month-end auto-run. | Add additional-piece, one-time, and bill-on-the-1st (or a chosen day) rules. Put setup and programming on the WMS contract. Add a kitting line only if you charge for builds. Decide whether carrier label cost is a bill line, and do not make Pulse wait until month-end to see today's work. | Trial; rate card; storage is charged on the 1st of every month; cross-app check Dec 1 (12/30 auto-run; $13.70 label not a charge line) |
| F-08 | P0 | Suite | Four apps show four revenues for the same day: WMS draft bill $3,023 (expected $3,017); Projects BTGC2 $1,154 (218 × $3.00 + $500 setup, no receiving, returns or pickups); Pulse J-1003 $500 (setup fee only) against $1,306.80 labor, −161% margin; CRM deal $22,018 (projected monthly) with chip "1 program · $1,154 this month". Pulse did not pick up $654 per-order revenue after a Projects build ("Pulse is $654.00 off. Last sync 1 hour ago"). Creating a Pulse job from a won deal pastes the whole $22,017.50 as one job's revenue at "Job margin 100% Healthy" / Profit $22,017.50 with $0 cost (review also showed $19,800). Projects booked the setup fee as Nov 30 revenue ("First month with revenue") before the contract starts, and a Pulse card also showed "Revenue this month $0.00" beside $500 job-to-date. The rate card was typed in three places. Units were logged a second time as a Projects build so Pulse could see them ("Units for this job come from builds in Projects."). | Operators cannot trust margin, forecasts, or "this month" revenue. Pulse can look healthy on a setup fee before any work, then deeply unprofitable because receiving never arrives. Money should live in one place. | Make the WMS bill the source of truth and feed bill lines into Pulse as revenue. Drop the Projects price card and program revenue; keep Projects for onboarding tasks. CRM keeps deal value, labelled monthly or projected, and does not show program revenue. Do not copy deal value into Pulse job revenue. | Trial phases 2 and 7b; TLDR |
| F-09 | P0 | Suite | On Nov 28, bundling CRM + WMS and continuing to checkout on this trial account opened live Stripe (session ID starts with cs_live_), not test mode. Stripe Link also opened a sign-in code prompt for the account email. The page showed 10 days free, then $3,084.48 per year starting December 8, 2026, $0.00 due today. Stopped before a card was entered. | A sandbox or trial click could place a real charge. | Trial and sandbox accounts must use Stripe test mode (cs_test_). | E2E KS-02, Nov 28, not re-verified |
| F-10 | P1 | Pulse | After PR #87 the header says "No job is losing money or at risk" while 2 open alerts flag J-1003 at −13% margin. That job is missing from "Jobs that need you". Cause: profit.ts now excludes program_job from losing / at-risk counts when programs are enabled, and no Programs-level risk line was added. The older contradiction "Every open job is on track" plus "1 job needs you" is fixed, and the empty card now points at alerts. Alerts did exist at −13% (the trial had also seen "Nothing needs you right now" at −161.4%). | A losing program job is invisible on the daily attention screen. | Count program jobs in Home risk, or show an equivalent Programs risk line. Home must not say no job is at risk while alerts are open for a losing job. | PR #87 review finding 2; live check Dec 1, 2026; re-seen in the Dec 1 cross-app check (Pulse Home still $0 alongside the J-1003 alerts) |
| F-11 | P1 | CRM | The Glow Co. deal still offered only "Won, no Pulse job yet" / "New Pulse job from this deal" (or "Create Pulse job from this deal") even though J-1003 already existed. There is no way to link an existing Pulse job to the deal. The Dec 1 cross-app check confirmed this: using that button created a duplicate job, J-1004 (Planned, $22,017.50), next to J-1003 for the same client. J-1003 still does not appear in Pulse job lists, and /jobs/J-1003 redirects to /programs/BTGC2 (F-18). The older Projects message "No WMS client is connected to this project yet" is outdated: project BTGC is now linked to the WMS client. | Stale chips send people to create duplicate jobs and hide work that already exists. | Let a Won deal link an existing Pulse job. Resolve the chip to the linked job instead of "none yet". Do not offer only New Pulse job when one already exists for the client. | Trial; re-confirmed in the Dec 1 cross-app check (J-1004 created as a duplicate) |
| F-12 | P1 | CRM | Won deal still at 80% close probability with forecast 17,614; grouped under "This quarter" not "Closed won"; Next step still "Discovery call with Maya Chen"; Owner and Expected close blank. Account Pipeline value 22,017.50 on a deal that is already Won. $22,018 is the projected monthly value but is labelled Deal value. | Forecast and open pipeline are inflated by closed business. | Won deals should go to 100% (or drop probability), leave the pipeline, and move to Closed won. Label deal value as monthly or projected. | Trial; E2E KS-29; live check Dec 1 (80% and forecast 17,614 still shown) |
| F-13 | P1 | WMS | Select all acts only on the 100 rows on the page. Allocation took 3 passes (100 / 100 / 18), pick and pack execute 8 rounds, labels 3 runs. | A 220-order day cannot be actioned in one step. | "Select all N matching" must apply to the full matching set, or raise the cap and make the limit obvious. | Trial; PR #87 left the banner and server-side cap unchanged |
| F-14 | P1 | WMS | The dialog says a recalculation "keeps its bill number", but each recalc made a new number (...01 to ...04) and cancelled the old draft. Three cancelled drafts remain in the list. | Bill identity is unstable, cancelled drafts pile up, and the UI contradicts itself. | Recalc should keep the bill number as the dialog says, or the copy should say a new draft is created. | Trial |
| F-15 | P1 | WMS | A stale table gave 409 CONFLICT "This item changed since you opened it" until Refresh after each confirm. | Putting away a container (2,400 cases) cannot be confirmed in a continuous flow. | Refresh the row after each confirm, or confirm without a stale write. | Trial |
| F-16 | P1 | WMS | FEFO auto-assign pulled components from pick faces that open orders rely on (WO4 from 1002 and 1010, WO5 from 1006). | Building kits can steal stock already needed for open picks. | Auto-assign should prefer reserve or storage, or exclude locations already allocated to open orders. | Trial |
| F-17 | P1 | WMS | The expected receiving date column is ignored; the PO date became the import date. On Edit order, a typed Scheduled pickup date does not persist. On the billing form, typing a Calc. start date leaves Save disabled; you must click the day in the calendar. | Dates operators type are dropped, so receiving plans and the billing start can be wrong. | Honor imported and typed dates, and enable Save when the date field is valid. | Trial |
| F-18 | P1 | Pulse | Track in Pulse completed with no visible change; BTGC2 stayed under "Not tracked yet" while /jobs said "1 program is tracked under Programs". J-1003 is hidden from /jobs ("No open jobs"); /jobs/J-1003 redirects to the program page. J-1002 had to be created by hand just to get a client, then Track in Pulse made J-1003. Pulse still cannot create a client except by saving a job ("Pulse adds it as a client when you save"). Re-confirmed in the Dec 1 cross-app check: /jobs/J-1003 still redirects to /programs/BTGC2, and J-1003 does not appear in the Pulse job lists. | Status is contradictory, program jobs are hard to find, and duplicate jobs get created. | Track in Pulse should move the program out of "Not tracked yet", list or clearly link the job, and allow creating a client without a dummy job. | Trial; E2E KS-22 (separate Pulse client list); re-confirmed in the Dec 1 cross-app check |
| F-19 | P1 | WMS | Cases are labelled as units: "15 lines · 2,400 units selected" (those were cases), "23,040 units waiting" beside "2,880 Case" rows, "600 free units move" (600 cases). Location capacity Qty has no unit. Area type "Pick" silently became "Picking" and "Reserve" became "Storage". | Counts look many times too high if a case has inners. Location types do not match what was entered. | Show pack type on every quantity (cases vs eaches). Keep the area type the operator chose, or map it visibly. | Trial |
| F-20 | P1 | WMS | A kit showed ATP −15 and "Buildable kits 0 - No component has enough stock" with components in stock. "Total Inventory Capacity" adds built kits that are already allocated; "Pending Order Qty" equals built qty; "Net Kitting Capacity 381" vs 400 on hand. Create job said "70 of 100 orders match this job's rules"; failed kit orders stay "Open", not Shortage, and the reason shows only in the pre-create dialog. | Inventory and shortage status cannot be trusted during kitting. | ATP and buildable should use component stock. Mark failed allocations as Shortage and show the reason on the order. | Trial; E2E KS-01 (ATP −5 vs 95 buildable) |
| F-21 | P1 | WMS | WMS has 33 reports, no billing report, and no client-filtered daily report. A schedule sends the on-screen view and cannot filter by client, so "BGGLOW Transaction History daily" emails every client. Pulse's scheduled report is an in-app note only: "No email is sent". The WMS Transaction History schedule dialog prefilled a personal gmail address. | The daily client report belongs in WMS but cannot be scoped to one client. Pulse schedules never reach an inbox. | Add a client filter and a billing report on WMS schedules. Let Pulse schedules send email. Do not prefll personal addresses. | Trial phase 7b |
| F-22 | P1 | WMS | After shipping SO000003 to mike@team-01.com, Shipments showed "Shipment mail sent: No". No setting was found to turn shipment emails on. A billing invite and an Email Delivery test to the same address did arrive from no-reply@mail.kitstak.com. | Customers never get shipment or delivery mail. | Send shipment and delivery email, or expose a clear setting defaulted on for ecommerce. | E2E KS-03, Nov 28, not re-verified |
| F-23 | P1 | WMS | There is no standalone Allocate. Allocation only runs when creating a picking job, which first needed a new Job Type (5-step wizard, BGT-PICK-ECOM). | A daily allocation step is buried behind job-type setup. | Add a standalone Allocate action, and ship a default ecommerce picking job type. | Trial |
| F-24 | P1 | WMS | Kits cannot be imported as products (wizard, then a Kit-components import). Location import rejects "Staging" and "Pallet" types. No bulk pick-face capacity import; locations bulk update has no replenishment column. No manual replenishment trigger. Multi-select Transfer sends every row to one destination, so 15 pick faces took 15 transfers. | Standing up locations and kits for a real program is slow and easy to mis-key. | Allow kit and Staging/Pallet imports, bulk pick-face min/max, a replenishment trigger, and per-row transfer destinations. | Trial |
| F-25 | P1 | WMS | No case weight on the receive dialog, PO, or receipts. The under/over 40 lb split is only visible later on the bill. | Receiving fees depend on weight, but the warehouse cannot see or enter weight when the stock arrives. | Capture case weight at receive (and on the PO), and show the weight band before the bill. | Trial |
| F-26 | P1 | WMS | No custom RMA code (CSV codes went in Note); 6 fixed reasons; no restock flag at RMA. Restocked units land as Each at BGT-RET-01 while pick faces hold Case. | Return identifiers and restock intent are lost, and pack type at the return location does not match pick faces. | Allow custom RMA codes, more reasons, a restock flag at create, and a consistent pack type when restocking. | Trial |
| F-27 | P1 | Pulse | Units cannot be typed ("Units for this job come from builds in Projects."). One row per job, so receiving, putaway, kitting, pick/pack and returns hours cannot be split. Overtime, Scrap and Rework columns have no meaning for 3PL fulfillment. | Pulse cannot cost a fulfillment day by activity, and units do not come from WMS. | Accept units from WMS (orders, receipts, returns) or allow typing; allow multiple log rows per job; hide Overtime, Scrap and Rework on 3PL program jobs. | Trial |
| F-28 | P1 | CRM | Industry holds the street address ("E 6th Street, Suite 200, Austin, TX 78702 +1"). Connected records lists each contact and deal twice ("Contacts" and "Linked here"). The Deals column, Connected records, and Pipeline value all repeat the same deal. | Account data is mis-mapped and duplicated. | Map address to an address field, and show each linked record once. | Trial |
| F-29 | P1 | Suite | The same client, name and price were typed into CRM, WMS, Projects and Pulse. Pulse can only create a client by saving a job. A WMS client (BGGLOW) had to be created by hand after the deal was Won. | Four records drift immediately, and onboarding chips go stale (see F-11). | CRM Won should create or link the WMS client, the Projects program or project, and the Pulse client or job once. | Trial; E2E KS-22; TLDR fix 8 |
| F-30 | P1 | WMS | The "New location" button is missing; only a "More" menu shows. Likely hidden by the PR #87 CSS rule that hides [data-slot='page-primary'] when main:has([data-list-empty] .bg-primary). That :has() rule is fragile if the empty-state class appears on a non-empty page, or if a primary uses a different class. | Operators cannot add a location from the list page. | Do not hide the page primary on a populated Locations list. Keep "New location" visible. | PR #87 live check Dec 1; review finding 4 |
| F-31 | P1 | Pulse | On Nov 28 an alert stayed stale until "Check now" (KS-23). The margin rule still compares against the rule threshold (thresholdBp), not the job target; PR #87 only stores targetBp in new alert params. Home no longer claims all-clear while an alert is open, and on Dec 1 two J-1003 alerts were visible at −13%, so the old Alerts empty state "Nothing needs you right now" is not the current failure (see F-10). | Alerts can lag, and a job can miss its own target without firing if the rule threshold differs. | Refresh alerts without a manual Check now, and compare against the job's target when that is the intent. | E2E KS-23 and KS-24 (not fully re-verified); PR #87 review finding 3; live check Dec 1 (alerts present) |
| F-32 | P1 | Suite | No GitHub Actions workflows exist (no .github/workflows). Green on PR #87 meant only that Vercel builds passed. The PR notes Pulse 1 and Projects 4 failing unit tests (also failing on main), WMS time-budget or seed-timeout failures, and 4 CRM lint errors. Playwright e2e selectors were updated but not run. | Regressions such as the Pulse Home risk line can merge without a test run. | Add typecheck, lint, and unit tests in CI; stabilize the known failures; run e2e on PRs. | PR #87 review, Dec 1 |
| F-33 | P2 | WMS | The create toast showed the previous code ("WO000003 created" twice). After a cancel, the header still said Open until reload ("1 of 1 order cancelled"). | Operators can think the wrong work order was created, or that a cancel failed. | Toast the new code, and refresh the order header after cancel. | Trial |
| F-34 | P2 | WMS | On Nov 28, Ship order said SO000002 had no active shipping label. Create label was greyed out on the finished job, so the label was made under Shipments. Web pick and pack were force-completed under Job > Tasks. | The natural ship path failed after force-complete, which is how web batches were done in both tests. | Allow Create label from a completed job, or keep a label action on the order. | E2E KS-05, not re-verified (the trial created labels from Shipment orders) |
| F-35 | P2 | WMS | Duplicate counts remain after PR #87: Return orders shows "All lines 7" next to "Completed 7"; Work orders shows "All 5" next to "Completed 5". Other list rules on the 11 checked pages passed (one header, no zero chips, pager only when needed, one primary). | The "no number twice" rule still fails when every row is in one status. | Hide the duplicate All chip when it matches a single status count. | PR #87 live check Dec 1 |
| F-36 | P2 | WMS | A search for zzzz correctly shows "No work orders match" with a Clear filters button, but the table header still shows above it, slightly misaligned. | The empty state is right; the leftover header looks broken. | Hide the table header when there are no matching rows. | PR #87 live check Dec 1 |
| F-37 | P2 | WMS | The "Your warehouse is ready" setup banner is still on the Dashboard. PR #87 left setup banners undone. The Dashboard itself is much quieter (donuts gone). | A live warehouse with 218 shipped orders still looks like a setup screen. | Dismiss the banner once the warehouse has locations, products, or orders. | PR #87 review item 7; live check Dec 1 |
| F-38 | P2 | WMS | Products still shows about 37 columns, mostly empty flags (Fragile, Oversized, Poster, Foldable, Digital product). PR #87 left default column sets unchanged: Work orders 22 columns, including a Pulse panel "Create Pulse job from this work order"; Return orders 29 columns, plus "Counts are lines" and "Return rules in force" with 8 toggles. The kit wizard asks Currency (20 options), Tax rate, FNSKU, and "Digital?". | CTA screens show flags and columns that are not used for a standard ecommerce program. | Ship sensible default visible columns, move rare flags behind Hide or Show, and simplify the kit wizard. | Trial; PR #87 live check (Products ~37 columns) |
| F-39 | P2 | CRM | Home still has the "All set" banner, Recently visited count tiles, and "Start from a template" after boards already exist. Other Home noise from the Nov 28 audit (four empty-state cards linking to My work, an empty Favorites card, a date line plus greeting, competing New board vs Import) was not all re-listed on Dec 1, but Home was confirmed still noisy. | The first CRM screen is still a setup page after the workspace is in use. | Remove All set, hide template tiles once boards exist, drop zero count bars, and collapse empty cards. | Noise audit; live check Dec 1 |
| F-40 | P2 | WMS | PR #87 explicitly left "Last sign-in: Never" unchanged. | A Never value on the users list is noise and can look like a problem. | Hide Last sign-in until there is a real sign-in, or show an em dash without the word Never. | PR #87 review item 7, not re-verified live |
| F-41 | P2 | Pulse | PR #87 left Projects view tabs and Pulse Profit tabs unchanged. The Nov 28 Pulse job-detail audit (score 5) had 8 KPI cards that repeated margin, profit and cost, plus chart blurbs. Pulse Profit was score 4. | Profit screens still repeat the same numbers several times. | Cut job and profit KPIs to Revenue, Cost, Profit, and Margin, and simplify leftover view tabs. | PR #87 review item 7; noise audit; not re-verified after PR #87 |
| F-42 | P2 | WMS | Location edit still offers Mezzanine/Aisle/Rack, Cell display member, ABC code, Color code, Print & apply on packing, and Location capacity type; location group "Pick zone" repeats zone chip PICK. Kit detail showed on-hand, ATP and related cards at 0, and "Incomplete dimensions 0.00 × 0.00 × 0.00". Receiving defaulted to TEAM21-RECV; putaway Best chips pointed at TEAM21-PACK/SHIP/RET; 60 stacked green putaway toasts appeared. Bill detail listed unused fees at 0.00, "Detailed 0", and "Exported to integration: No - approve first". Order Operations showed 622 tasks (311 pick + 311 pack) for 218 orders. Execute required at least 3 characters for a target. The End of Day header checkbox also selects old manifests; a "Manifests not closed" banner remains for an 11/28 manifest; "100 label files are ready" was pop-up blocked. Task Management, Putaway & reports, and Receiving History overlap; Shipment History, Carrier Shipment Details, and EOD show the same shipments. | Daily CTA screens are crowded with zeros, leftover manifests, and duplicate navigation. | Hide zero kit cards and unused bill lines, default putaway to the client's staging, cap toasts, do not select old EOD manifests, and tighten fulfillment nav. | Trial |
| F-43 | P2 | Suite | UI noise on pages not re-checked after PR #87's five rules. CRM: My work, Inbox, and Workspace header stacks and empty filters; Deals board five bands, 14 columns, overlapping Pipeline tabs, and six header controls; Sales Dashboard $0 KPIs and stage counts that do not match the Deals board (KS-07); Contacts, Accounts, and Activities similar stacks. Projects: project detail repeats identity; dashboard was not customizable (KS-30). Cross-app: detail pages repeat identity 3-5 times; mixed Create / Add / New verbs. WMS pages outside the Dec 1 11-list check (Job management, Count Plan, Packing Station, which had contradictory today counts) may still have leftover patterns. | Residual chrome still slows daily use on boards and dashboards. | Re-run the noise audit after the five rules, and finish Deals, Sales Dashboard, Pulse job detail, and any WMS list not in the 11-page check. | Noise audit Nov 28; E2E KS-07 and KS-30; not re-verified after PR #87 |
| F-44 | P2 | Projects | Deal-won automation ran on a poll or after Check now, not instantly; it did then create project New deal (key ND) with 8 tasks (KS-26). A public form created a task with SO000001 in the description, but Linked records stayed empty (KS-28). Notification emails can only go to the account email (KS-31). Saves took 9-20 seconds (KS-25). | Onboarding can lag, WMS links are missed, and mail may go to the wrong inbox. | Run deal-won immediately, auto-link the WMS order from the form, allow a chosen notification address, and speed up saves. | E2E KS-25, KS-26, KS-28, KS-31, Nov 28, not re-verified |
| F-45 | P2 | Suite | PR #87 renamed Pulse alerts CSV severity from "Heads up" to "Warning", sentence-cased WMS scheduled-report email subjects, and renamed "End Of The Day" to "End of the day". Existing BG-TEST schedule subjects will change. | Anyone filtering on the old subject or CSV severity can miss mail or rows. | Keep the old values, or document the new strings and migrate saved filters. | PR #87 review finding 6 |
| F-46 | P2 | Suite | Still-relevant E2E items not already covered above, not re-verified since Nov 28: trial banners said Dec 9 while billing and Stripe said Dec 8 (KS-04); sample deals installed with no owners and $0 values (KS-06); a billing-only invite blocked Add user in WMS with "A user with this email already exists" (KS-09); Deals selection bar said "2 Deals selected" after renaming one (KS-10); Getting started stayed at 0% after a toast that the workspace was ready (KS-11); 28 CRM automation recipes have no email action (KS-12); PO side panel showed Client None while order details showed BG-TEST Client (KS-13); vendor shipping and billing read "No address on file" (KS-14); a PO draft disappeared and came back with one product, not cleanly reproduced (KS-15); contact delete had no confirm, then an empty-state banner over still-visible group headers (KS-17); /returns returned 404 (KS-18; Return station did work in the trial); the app catalog stayed on "Loading the app catalog…" (KS-19); Excel export did not download immediately and appeared later in history (KS-20); automations badges flickered 3 vs 1 in CRM and 0 then 1 in Projects (KS-21, KS-27). | These are lower severity, but several still confuse setup, invites, or exports if they remain. | Re-verify each, then fix the ones that still reproduce, starting with the live Stripe date mismatch (if the trial is still active), the invite conflict, and the app catalog load. | E2E KS-04, KS-06, KS-09 to KS-15, KS-17 to KS-21, KS-27, not re-verified |
| F-47 | P0 | WMS | Shopify cancellations are not synced. #1011 was cancelled and fully refunded at 6:34 PM Chicago; SO000007 stayed Open and allocatable after two scheduled downloads (6:37 and 6:43). | A cancelled storefront order can still be picked and shipped. | Import cancellation status on the scheduled download (and on a manual download). Mark the WMS order cancelled, or at least unallocatable, and surface a clear status. | Live Shopify test, Dec 1, 2026 |
| F-48 | P0 | WMS | Shopify order edits are not synced. #1009 was edited from qty 3 to 2 ($144 to $96) at 6:35 PM Chicago; SO000009 still showed qty 3 and $144 after the same download runs. | An edited order can be over-shipped and over-billed. | Apply Shopify quantity and total edits on download. Recalculate the WMS lines, or block allocation until the change is reviewed. | Live Shopify test, Dec 1, 2026 |
| F-49 | P1 | WMS | A post-ship refund in Shopify creates no RMA, return, or alert in WMS. #1003 (SO000006), already shipped, had its $24 item refunded with restock on in Shopify. | Returned or refunded units are invisible in the warehouse, so restock and return billing never start. | Create an RMA or at least an inbound alert when Shopify refunds a shipped order, and honor the restock flag. | Live Shopify test, Dec 1, 2026 |
| F-50 | P1 | WMS | Imported order totals only add line prices, so shipping, discounts, and tax are dropped. Shipping and tax are stored as $0. #1003 shows $24 in WMS against Shopify's $32; #1005 shows $98 against $103.20 (Express, with BGTEST10 taking 10% off). | WMS order value and any billing that uses it will not match the store. | Import shipping, discount, and tax onto the order and include them in the WMS total. | Live Shopify test, Dec 1, 2026 |
| F-51 | P1 | WMS | Shopify shipping methods (Standard, Express) are not mapped. Carrier, service, and requested option were None on every imported order. | Operators cannot see the customer's shipping choice, and labels may not use the right service. | Map Shopify shipping methods to a carrier and service, or at least store the requested option on the order. | Live Shopify test, Dec 1, 2026 |
| F-52 | P1 | WMS | Kit SKUs (GLW-K201 through GLW-K205) import as a single line and are not exploded into components. Kit weight shows 0.00 oz. #1004 came in as GLW-K201. | Kits cannot be picked as components, and weight for labels and billing is wrong. This stacks with F-01 (Kit to Order does not allocate). | Explode kit SKUs to their components on import, or keep the kit line but use the kit's defined components and weight. | Live Shopify test, Dec 1, 2026 |
| F-53 | P1 | WMS | Weight units flip between the item and the package. On SO000006 (#1003), GLW-1001 imported at 9.92 oz, but the package weight showed 9.92 lb. | A 16× weight error can pick the wrong carrier service or inflate shipping cost. | Keep one unit through import, packing, and the label, and convert explicitly if the package needs pounds. | Live Shopify test, Dec 1, 2026 |
| F-54 | P1 | WMS | The "Download billing charges" button on the order does nothing: no file, no toast, no message. Billing capture for shipped SO000006 (#1003) could not be verified. | There is no way to check whether a shipped Shopify order created billable activity. | Download or show the charges, or if none exist, say so. Confirm that a shipped channel order writes billing lines. | Live Shopify test, Dec 1, 2026 |
| F-55 | P1 | WMS | A failed Shopify token request shows Shopify's raw HTML error page in the toast: "Couldn't validate the store: 400 : <!DOCTYPE html>...Oauth error invalid_request". | The operator cannot tell what failed, and a raw HTML dump looks broken. | Show a plain message, for example that the Client ID or secret is wrong or the app is not installed on the store. | Live Shopify test, Dec 1, 2026 |
| F-56 | P2 | WMS | The channel row still says Last order "None yet" after #1003 through #1011 were imported. | The channel list looks as if no orders have arrived. | Update Last order when a download imports or matches orders. | Live Shopify test, Dec 1, 2026 |
| F-57 | P2 | WMS | Channel history rows are not clickable and have no run detail. | There is no way to inspect what a scheduled or manual download fetched. | Open a run detail from each history row (counts, errors, order numbers). | Live Shopify test, Dec 1, 2026 |
| F-58 | P2 | WMS | Clicking the store row opens the Edit dialog directly, instead of a channel detail or history view. | Easy to change connection settings when you only meant to inspect the channel. | Open a read-only channel page from the row, and keep Edit as its own action. | Live Shopify test, Dec 1, 2026 |
| F-59 | P2 | WMS | `/fulfillment/orders` returns a 404, and the Fulfillment nav dropdown did not render. | A primary fulfillment path is missing, so operators have to hunt for orders. | Restore the Fulfillment menu and either serve `/fulfillment/orders` or redirect to the working orders list. | Live Shopify test, Dec 1, 2026 |
| F-60 | P2 | WMS | The shipped list truncates tracking. SO000006 showed 1ZKS156203236324, missing the last two digits of 1ZKS15620323632438. | A copied or compared tracking number will not match Shopify or the carrier. | Show the full tracking number, or truncate visually but copy the full value. | Live Shopify test, Dec 1, 2026 |
| F-61 | P2 | WMS | The sandbox carrier displays as "UPS · UPS Ground" on the order and label panels, even though the carrier is BG-TEST Sandbox Carrier. | The label looks like a real UPS shipment. | Show the sandbox carrier name, and keep any UPS look-alike clearly marked as a test label. | Live Shopify test, Dec 1, 2026 |
| F-62 | P2 | WMS | Saving the connection requires linking a Shopify location to a warehouse, but the dialog does not say so up front. Shop location had to be linked to TEAM21, the only option, before settings would save. | The save appears to fail for no reason until a location is linked. | State the location-to-warehouse requirement in the connect or settings dialog, and prompt for it before Save. | Live Shopify test, Dec 1, 2026 |
| F-63 | P2 | WMS | The minimum download interval is 5 minutes. Entering 1 is silently corrected to 5. | Operators can think downloads will run every minute. | Show the 5-minute minimum in the field, and say when a value is raised. | Live Shopify test, Dec 1, 2026 |
| F-64 | P2 | WMS | There is no SKU-mapping setting in the Shopify connection. | Store SKUs that do not match WMS SKUs have to be fixed by hand, or orders will miss products. | Add a SKU-mapping setting on the Shopify connection. | Live Shopify test, Dec 1, 2026 |
| F-65 | P0 | Suite | WMS activity still never reaches Pulse or CRM after the Projects-to-WMS client link and a new Pulse job J-1004 created from the CRM deal. Pulse J-1004, program BTGC2, and Pulse Home all show $0 revenue, $0 cost, and 0 orders. Missing from Pulse and CRM: the 9 imported Shopify orders (SO000004 to SO000012), the SO000006 shipment, tracking 1ZKS15620323632438, and the $13.70 label cost. The CRM deal Updates and Activity tabs have no WMS entries. Revenue for today's work may also wait on the next automatic bill run (see F-07); the gap is not only missing links. Related money-model issue: F-08. | Linking the apps is not enough. Operators still cannot see today's shipments, tracking, or label cost in Pulse or CRM, so margin and account activity stay wrong. | Push WMS orders, shipments, tracking, and bill or cost lines into Pulse and the CRM deal once the client and job are linked. Do not require a monthly bill run before the activity itself appears. | Cross-app check, Dec 1, 2026 |
| F-66 | P1 | Projects | Client 360 copy says "Link a Pulse job to see what this work earns…", but there is no Link a Pulse job control. The only button is "Track profit for this project", which opens Pulse. | The project cannot be attached to an existing Pulse job (J-1003 or J-1004) from Projects. Combined with F-11, this is how duplicate jobs get created. | Add a Link a Pulse job action that picks an existing job for this client, and keep the copy in line with the control. | Cross-app check, Dec 1, 2026 |
| F-67 | P2 | Projects | After the WMS client was linked, the Warehouse section shows aggregates only: 8 open orders, 219 shipped in the last 7 days, and the latest receipt BGT-PO-GLOW-001. There is no per-order or shipment detail (SO000006, tracking, or the $13.70 label), and no tasks were generated from WMS orders. | Projects can confirm that warehouse work exists, but cannot be used to follow a specific order or shipment. | Show recent orders and shipments with links into WMS, or generate tasks from WMS orders when that is the intended workflow. | Cross-app check, Dec 1, 2026 |
| F-68 | P1 | Suite | Before linking, the WMS client (Glow Co. LLC / BGGLOW) had no links to CRM, Pulse, or Projects. After the Projects link, the WMS client shows only the Projects chip, with no CRM or Pulse link. Nothing notifies or prompts the user to link the apps after a Shopify connection or a Won deal. See also F-29 (create the client once). | Links are one-way or missing, so each app has to be wired by hand, and Shopify or Won events do not start that work. | Make links bidirectional and visible on the WMS client, and prompt to connect CRM, Projects, and Pulse after a Won deal or a new Shopify connection. | Cross-app check, Dec 1, 2026 |
| F-69 | P1 | Suite | At about 7 PM CT on Dec 1, 2026, the CRM and Projects home pages showed "Wednesday, December 2", which is the UTC date rather than America/Chicago. | The home page date is a day ahead during evening hours in the user's timezone, the same class of evening date-boundary issue as F-02 in billing. | Show the date in the user's or warehouse timezone (America/Chicago), not UTC. | Cross-app check, Dec 1, 2026 |
| F-70 | P1 | Suite | The WMS app switcher sends WMS to http://localhost:3000 and CRM to crm-kitstakllc.vercel.app instead of the production domains (wms.kitstak.app and crm.kitstak.app). | Users can land on a local URL that will not load, or on a Vercel preview host that does not share the production session cookie. | Point the app switcher at the production domains for each app. | Cross-app check, Dec 1, 2026 |
| F-71 | P1 | Projects | DUDE-22 and DUDE-23 have invalid order keys (z00022 and z00023). PR #104 made new builds create next to them, but the keys themselves were still wrong when checked on Dec 7, before PR #135. No code in the repo writes that shape, so the source is unknown. | Any path that does not go through the PR #104 workaround still throws "invalid order key". Agent task create (`packages/pm-bridge/src/write.ts`) still calls `generateKeyBetween` directly, so it would fail in DUDE. | Rewrite the two keys to valid ones with a one-time data fix. Route pm-bridge task create through the same rank helpers. Find what wrote the z-prefixed keys. | Bug list #1, Dec 7, 2026; open with dev, not retested |
| F-72 | P2 | Projects | Quick add build dropped the WO from the build title (for example `build 817 DW-FP-18-10 WO1462 fri` gave `DW-FP-18-10 · Dec 4`), so builds had to be renamed by hand. PR #108 (merged Dec 3) reads the WO and puts it in the title. | Builds without the WO cannot be matched to the WMS work order at a glance. | Retest on a test program, not DUDE, since retesting creates a real build. Builds made before the fix are not renamed. Only WO codes are recognized, not PO numbers. | Bug list #2, Dec 7, 2026; fix in PR #108, not retested |
| F-73 | P1 | Suite | Pulse still holds output from 19 cancelled DUDE builds, about 11,000 packs and $14,511.73 too high. PR #114 (merged Dec 3) stops cancelled output from counting from now on, but the lines already in Pulse were not removed. | DUDE revenue and units in Pulse are overstated, so job margin is wrong. | Run a backfill that removes the `pmb:` lines of cancelled builds. The Pulse sync only touches open months, so closed months need a separate fix or a reopen. | Bug list #11, Dec 7, 2026; open with dev |
| F-74 | P1 | WMS | Picking ignored the "DUDE fewest lots" allocation rule. WO1462 was split over 3 lots, oldest first, including an 8-unit remnant. | Builds mix lots that should not be mixed, and remnants are pulled into a run instead of being kept whole. | Use the job type's allocation algorithm when choosing component stock for a work order. `candidateBuckets` in `apps/wms/src/server/repositories/work-orders-commands.ts` always sorts by expiry, received date and walking path (FEFO). Related: F-16. | Bug list #13, Dec 7, 2026; open with dev |
| F-75 | P2 | WMS | The print dialog ignored the label template picked. PR #116 fixed that, and PR #112 added lot, expiry, WO and qty to the Product Label. Not yet checked: LOT, WO and QTY fill in when the label is printed from a built WO. | Kit labels without the lot and WO cannot be traced. | Print from the Kit summary after Build kits with a saved template and check LOT, WO and QTY. Printing from Products leaves them blank by design, since there is no lot there. | Bug list #12, Dec 7, 2026; fix in PR #112 and PR #116, needs retest |

### Item details

### F-01: Kit to Order never allocates

- [ ] **F-01** · **P0** · WMS · Bug · status: needs retest

- **Screen:** Shipment order > Create new job
- **What's wrong / repro:** Kit to Order never allocates. The allocator looks for stock of the kit SKU, not its components: "GLW-K201-F26 needs 1, 0 allocatable: no stock in this warehouse". All 65 Glow Co. kit orders failed. The same failure hit BGT-KIT-1 in the Nov 28 E2E ("needs 5, 0 allocatable"). Product help text still says "Assembled per order from its components at pick time." Switching to Kit to Stock with open orders gave no warning. Work orders only support kit-to-stock kits (KS-08).
- **Why it matters:** Blocks kit fulfillment for a real ecommerce program. The only workaround was changing kit type and pre-building on five work orders.
- **Suggested fix:** Allocate components for Kit to Order, or hide that kit type until it works. Keep ATP in agreement with Kit Inventory. Warn if kit type changes while orders are open.
- **Source / status notes:** Trial; E2E KS-01 and KS-08 (KS-08 not re-verified); PR #87 did not touch the allocator; fixed in PR #176, merged Dec 8, 2026, needs a live retest. Kit to Order kits allocate, pick and pack from their components (tenant migration 0004). Still to do: re-run allocation on the 65 Glow Co. kit orders.

### F-02: Activity done after about 6 PM Chicago is dated the next day

- [ ] **F-02** · **P0** · WMS · Money · status: needs retest

- **Screen:** 3PL Billing > Calculate
- **What's wrong / repro:** Activity done after about 6 PM Chicago is dated the next day. "Current period to date" (11/30-11/30) returned $0.00 after all receiving, shipping and returns; a custom range 11/30-12/01 billed $3,023. The $0.00 bill still showed a "Successful" badge and "Calculation complete", with every fee saying "No activity in this period".
- **Why it matters:** A same-day bill can show $0 and look successful. Evening warehouse work disappears from today.
- **Suggested fix:** Date activity in the warehouse time zone (America/Chicago). Do not badge a $0 bill as Successful when the period is empty only because of the date boundary.
- **Source / status notes:** Trial; fixed in PR #138, merged Dec 7, 2026, needs a live retest. Still to do: run the rate card audit, then recalculate the November draft bills before approving them.

### F-03: Receiving a return failed: "Pack type Each was not shipped on the order (Return Process: Pack type match)" because orders shipped as Case

- [ ] **F-03** · **P0** · WMS · Bug · status: needs retest

- **Screen:** Return station
- **What's wrong / repro:** Receiving a return failed: "Pack type Each was not shipped on the order (Return Process: Pack type match)" because orders shipped as Case. The only workaround was turning off the company-wide Pack type match setting. Save is below the fold; the toggle alone does not persist. The setting is still off in the sandbox.
- **Why it matters:** Blocks returns unless a company-wide rule is disabled, which then skips pack-type checks for every client.
- **Suggested fix:** Allow receiving Each of a Case-shipped order, or offer a per-receipt override. Put Save next to the toggle.
- **Source / status notes:** Trial; PR #87 did not change return rules; fixed in PR #176, merged Dec 8, 2026, needs a live retest. Returns accept eaches of a case-shipped order, counted in units. "Receive anyway" with a reason covers a real pack type mismatch (new permission canOverridePackType). Still to do: turn Pack type match back on in the sandbox.

### F-04: Quarantined kit K204 lands at BGT-RET-01 with status "Stock" and free qty 1, so it can be allocated

- [ ] **F-04** · **P0** · WMS · Bug · status: needs retest

- **Screen:** Return station > Quarantine
- **What's wrong / repro:** Quarantined kit K204 lands at BGT-RET-01 with status "Stock" and free qty 1, so it can be allocated.
- **Why it matters:** Quarantined goods can be picked and shipped.
- **Suggested fix:** Quarantine should not be free or allocatable until it is released.
- **Source / status notes:** Trial; PR #87 review confirmed untouched; fixed in PR #136, merged Dec 7, 2026, needs a live retest. Still to do: run the quarantine backfill: dry run first, then `--apply`.

### F-05: Receiving fees are "weight < 40" and "weight > 40"; a case of exactly 40 lb matches neither

- [ ] **F-05** · **P0** · WMS · Money · status: needs retest

- **Screen:** 3PL Billing > fee conditions
- **What's wrong / repro:** Receiving fees are "weight < 40" and "weight > 40"; a case of exactly 40 lb matches neither. Storage tiers read 1-99 / 99-499 / 499-inf, so 99 and 499 sit in two tiers.
- **Why it matters:** Border weights and pallet counts can be billed twice, or not at all.
- **Suggested fix:** Use bounds that do not overlap or gap, for example <40 and ≥40, and 1-99 / 100-499 / 500+.
- **Source / status notes:** Trial; fixed in PR #138, merged Dec 7, 2026, needs a live retest. Still to do: run the rate card audit (`billing:rate-card-audit`) and fix any fee it lists.

### F-06: No customer pickup (will-call) order type or ship method; Ship requires an active label

- [ ] **F-06** · **P0** · WMS · Money · status: needs retest

- **Screen:** Order types / Ship / VAS fees
- **What's wrong / repro:** No customer pickup (will-call) order type or ship method; Ship requires an active label. The two Glow Co. pickups were marked by a note, got labels, appeared on the EOD manifest (218 packages; 216 really went to a carrier), and billed as $3 ecommerce orders ($6 extra versus $1.75 each). Customer pickup and return additional item only bill when someone logs a VAS operation by hand (Reference number required). Restocking a second unit does not create the $0.50 fee.
- **Why it matters:** Pickup orders are billed wrong and look like carrier shipments. Extra restocked units can go unbilled.
- **Suggested fix:** Add a pickup method that needs no label, is left off the carrier manifest, and bills $1.75 per order instead of the ecommerce fee. Auto-create the additional-item return fee when a second or later unit is restocked.
- **Source / status notes:** Trial; TLDR ($6 extra on the draft bill); fixed in PR #176, merged Dec 8, 2026, needs a live retest. A Customer pickup (will call) ship method needs no label to ship and is never on End of Day. Charge If "SO - Is Customer Pickup" is added. Customer Pickup and Return Additional Item VAS fees bill automatically. Still to do: add a Customer Pickup VAS fee for Glow Co. (for example $1.75 per order), or a Shipment fee with the pickup Charge If. Return Additional Item fees already on rate cards start billing restocked extra units from the next calculation.

### F-07: No "first piece included, $X each additional" rule (workaround: $2.50 per order + $0.50 every piece, because the $0.35 label is already in the $3.00 order fee)

- [ ] **F-07** · **P0** · WMS · Money · status: needs retest

- **Screen:** 3PL Billing fees / header
- **What's wrong / repro:** No "first piece included, $X each additional" rule (workaround: $2.50 per order + $0.50 every piece, because the $0.35 label is already in the $3.00 order fee). No one-time fee (only Recurring, so a $500 setup would bill every period). No bill-on-day-of-month setting. After approval the header says "Next auto-run 12/30/2026 bills 11/30/2026 to 12/29/2026"; storage would bill at period end, not on the 1st. The $500 setup and $700 programming never landed on the WMS bill. Kitting work orders create no billable or VAS activity, and the rate card has no kitting line. The Dec 1 cross-app check also found that today's SO000006 shipment will not be billed until that 12/30 auto-run (last run 11/30), and the $13.70 label cost is not a charge line, so Pulse has no bill line for today's work (see F-65 and F-08).
- **Why it matters:** The real rate card cannot be expressed. Storage would bill on the wrong day. Setup and programming have no correct home on the WMS contract. A same-day shipment stays invisible to billing and Pulse until the month-end auto-run.
- **Suggested fix:** Add additional-piece, one-time, and bill-on-the-1st (or a chosen day) rules. Put setup and programming on the WMS contract. Add a kitting line only if you charge for builds. Decide whether carrier label cost is a bill line, and do not make Pulse wait until month-end to see today's work.
- **Source / status notes:** Trial; rate card; storage is charged on the 1st of every month; cross-app check Dec 1 (12/30 auto-run; $13.70 label not a charge line); fixed in PR #176, merged Dec 8, 2026, needs a live retest. Rate card rules for additional piece, one-time fees with a due day, contract bill day, "On Bill Day" storage, kitting and label cost markup (tenant migrations 0008 to 0010). Still to do: set the Glow Co. contract bill day to the 1st (cancel existing bills or duplicate the contract first). Add $500 setup and $700 programming as one-time fees. Run `deploy/data-fixes/2026-12-08-glow-storage-on-bill-day.sql` after the deploy.

### F-08: Four apps show four revenues for the same day: WMS draft bill $3,023 (expected $3,017); Projects BTGC2 $1,154 (218 × $3.00 + $500 setup, no receiving, returns or pickups); Pulse J-1003 $500 (setup fee only) against $1,306.80 labor, −161% margin; CRM deal $22,018 (projected monthly) with chip "1 program · $1,154 this month"

- [ ] **F-08** · **P0** · Suite · Money · status: needs retest

- **Screen:** WMS bill, Projects BTGC2, Pulse J-1003, CRM deal
- **What's wrong / repro:** Four apps show four revenues for the same day: WMS draft bill $3,023 (expected $3,017); Projects BTGC2 $1,154 (218 × $3.00 + $500 setup, no receiving, returns or pickups); Pulse J-1003 $500 (setup fee only) against $1,306.80 labor, −161% margin; CRM deal $22,018 (projected monthly) with chip "1 program · $1,154 this month". Pulse did not pick up $654 per-order revenue after a Projects build ("Pulse is $654.00 off. Last sync 1 hour ago"). Creating a Pulse job from a won deal pastes the whole $22,017.50 as one job's revenue at "Job margin 100% Healthy" / Profit $22,017.50 with $0 cost (review also showed $19,800). Projects booked the setup fee as Nov 30 revenue ("First month with revenue") before the contract starts, and a Pulse card also showed "Revenue this month $0.00" beside $500 job-to-date. The rate card was typed in three places. Units were logged a second time as a Projects build so Pulse could see them ("Units for this job come from builds in Projects.").
- **Why it matters:** Operators cannot trust margin, forecasts, or "this month" revenue. Pulse can look healthy on a setup fee before any work, then deeply unprofitable because receiving never arrives. Money should live in one place.
- **Suggested fix:** Make the WMS bill the source of truth and feed bill lines into Pulse as revenue. Drop the Projects price card and program revenue; keep Projects for onboarding tasks. CRM keeps deal value, labelled monthly or projected, and does not show program revenue. Do not copy deal value into Pulse job revenue.
- **Source / status notes:** Trial phases 2 and 7b; TLDR; fixed in PR #140, merged Dec 7, 2026, needs a live retest. Pulse migration 0020 was applied Dec 7. Set each job's revenue source on the job.

### F-09: On Nov 28, bundling CRM + WMS and continuing to checkout on this trial account opened live Stripe (session ID starts with cs_live_), not test mode

- [x] **F-09** · **P0** · Suite · Infra · status: closed, by design

- **Screen:** Plan / checkout (Stripe)
- **What's wrong / repro:** On Nov 28, bundling CRM + WMS and continuing to checkout on this trial account opened live Stripe (session ID starts with cs_live_), not test mode. Stripe Link also opened a sign-in code prompt for the account email. The page showed 10 days free, then $3,084.48 per year starting December 8, 2026, $0.00 due today. Stopped before a card was entered.
- **Why it matters:** A sandbox or trial click could place a real charge.
- **Suggested fix:** Trial and sandbox accounts must use Stripe test mode (cs_test_).
- **Source / status notes:** E2E KS-02, Nov 28, not re-verified; closed Dec 7, 2026 as by design.

### F-10: After PR #87 the header says "No job is losing money or at risk" while 2 open alerts flag J-1003 at −13% margin

- [ ] **F-10** · **P1** · Pulse · Bug · status: needs retest

- **Screen:** Pulse Home
- **What's wrong / repro:** After PR #87 the header says "No job is losing money or at risk" while 2 open alerts flag J-1003 at −13% margin. That job is missing from "Jobs that need you". Cause: profit.ts now excludes program_job from losing / at-risk counts when programs are enabled, and no Programs-level risk line was added. The older contradiction "Every open job is on track" plus "1 job needs you" is fixed, and the empty card now points at alerts. Alerts did exist at −13% (the trial had also seen "Nothing needs you right now" at −161.4%).
- **Why it matters:** A losing program job is invisible on the daily attention screen.
- **Suggested fix:** Count program jobs in Home risk, or show an equivalent Programs risk line. Home must not say no job is at risk while alerts are open for a losing job.
- **Source / status notes:** PR #87 review finding 2; live check Dec 1, 2026; re-seen in the Dec 1 cross-app check (Pulse Home still $0 alongside the J-1003 alerts); fixed in PR #178, merged Dec 8, 2026, needs a live retest. Pulse Home counts losing and at-risk programs, with a Programs risk link.

### F-11: The Glow Co. deal still offered only "Won, no Pulse job yet" / "New Pulse job from this deal" (or "Create Pulse job from this deal") even though J-1003 already existed

- [ ] **F-11** · **P1** · CRM · Misleading · status: needs retest

- **Screen:** Deal chips / Profit tab
- **What's wrong / repro:** The Glow Co. deal still offered only "Won, no Pulse job yet" / "New Pulse job from this deal" (or "Create Pulse job from this deal") even though J-1003 already existed. There is no way to link an existing Pulse job to the deal. The Dec 1 cross-app check confirmed this: using that button created a duplicate job, J-1004 (Planned, $22,017.50), next to J-1003 for the same client. J-1003 still does not appear in Pulse job lists, and /jobs/J-1003 redirects to /programs/BTGC2 (F-18). The older Projects message "No WMS client is connected to this project yet" is outdated: project BTGC is now linked to the WMS client.
- **Why it matters:** Stale chips send people to create duplicate jobs and hide work that already exists.
- **Suggested fix:** Let a Won deal link an existing Pulse job. Resolve the chip to the linked job instead of "none yet". Do not offer only New Pulse job when one already exists for the client.
- **Source / status notes:** Trial; re-confirmed in the Dec 1 cross-app check (J-1004 created as a duplicate); fixed in PR #178, merged Dec 8, 2026, needs a live retest. A won deal can link to an existing open Pulse job for its client ("Link J-x").

### F-12: Won deal still at 80% close probability with forecast 17,614; grouped under "This quarter" not "Closed won"; Next step still "Discovery call with Maya Chen"; Owner and Expected close blank

- [ ] **F-12** · **P1** · CRM · Misleading · status: needs retest

- **Screen:** Deals board / deal panel / account
- **What's wrong / repro:** Won deal still at 80% close probability with forecast 17,614; grouped under "This quarter" not "Closed won"; Next step still "Discovery call with Maya Chen"; Owner and Expected close blank. Account Pipeline value 22,017.50 on a deal that is already Won. $22,018 is the projected monthly value but is labelled Deal value.
- **Why it matters:** Forecast and open pipeline are inflated by closed business.
- **Suggested fix:** Won deals should go to 100% (or drop probability), leave the pipeline, and move to Closed won. Label deal value as monthly or projected.
- **Source / status notes:** Trial; E2E KS-29; live check Dec 1 (80% and forecast 17,614 still shown); fixed in PR #178, merged Dec 8, 2026, needs a live retest. Won or lost deals get probability 100 or 0 and move to Closed won or Closed lost. Pipeline counts open deals only. The template field is renamed "Deal value, monthly". Still to do: existing CRM boards keep the old title and settings; rename the field or set open deals only by hand if wanted.

### F-13: Select all acts only on the 100 rows on the page

- [ ] **F-13** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Lists with "Select all N matching"
- **What's wrong / repro:** Select all acts only on the 100 rows on the page. Allocation took 3 passes (100 / 100 / 18), pick and pack execute 8 rounds, labels 3 runs.
- **Why it matters:** A 220-order day cannot be actioned in one step.
- **Suggested fix:** "Select all N matching" must apply to the full matching set, or raise the cap and make the limit obvious.
- **Source / status notes:** Trial; PR #87 left the banner and server-side cap unchanged; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Select all N matching acts on every matching row, up to 1,000 per bulk action (200 for Shipments and End of Day).

### F-14: The dialog says a recalculation "keeps its bill number", but each recalc made a new number (...01 to ...04) and cancelled the old draft

- [ ] **F-14** · **P1** · WMS · Bug · status: needs retest

- **Screen:** 3PL Billing > Calculate dialog
- **What's wrong / repro:** The dialog says a recalculation "keeps its bill number", but each recalc made a new number (...01 to ...04) and cancelled the old draft. Three cancelled drafts remain in the list.
- **Why it matters:** Bill identity is unstable, cancelled drafts pile up, and the UI contradicts itself.
- **Suggested fix:** Recalc should keep the bill number as the dialog says, or the copy should say a new draft is created.
- **Source / status notes:** Trial; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Recalculating an overlapping draft bill keeps its bill number. Already cancelled drafts stay for the audit trail.

### F-15: A stale table gave 409 CONFLICT "This item changed since you opened it" until Refresh after each confirm

- [ ] **F-15** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Putaway tab
- **What's wrong / repro:** A stale table gave 409 CONFLICT "This item changed since you opened it" until Refresh after each confirm.
- **Why it matters:** Putting away a container (2,400 cases) cannot be confirmed in a continuous flow.
- **Suggested fix:** Refresh the row after each confirm, or confirm without a stale write.
- **Source / status notes:** Trial; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Putaway confirms keep the row current; a real conflict reloads the list with a clear message.

### F-16: FEFO auto-assign pulled components from pick faces that open orders rely on (WO4 from 1002 and 1010, WO5 from 1006)

- [ ] **F-16** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Work order > Auto-assign sources
- **What's wrong / repro:** FEFO auto-assign pulled components from pick faces that open orders rely on (WO4 from 1002 and 1010, WO5 from 1006).
- **Why it matters:** Building kits can steal stock already needed for open picks.
- **Suggested fix:** Auto-assign should prefer reserve or storage, or exclude locations already allocated to open orders.
- **Source / status notes:** Trial; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Work order auto-assign takes storage first, then free pick faces, then pick faces holding stock for open orders; never allocated units.

### F-17: The expected receiving date column is ignored; the PO date became the import date

- [ ] **F-17** · **P1** · WMS · Bug · status: needs retest

- **Screen:** PO import / Edit order / Billing form dates
- **What's wrong / repro:** The expected receiving date column is ignored; the PO date became the import date. On Edit order, a typed Scheduled pickup date does not persist. On the billing form, typing a Calc. start date leaves Save disabled; you must click the day in the calendar.
- **Why it matters:** Dates operators type are dropped, so receiving plans and the billing start can be wrong.
- **Suggested fix:** Honor imported and typed dates, and enable Save when the date field is valid.
- **Source / status notes:** Trial; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Typed dates save without leaving the field and accept month-first dates. PO import has a PO Date column and reads dates in the warehouse time zone. Live check: type dates in Edit order and the billing contract.

### F-18: Track in Pulse completed with no visible change; BTGC2 stayed under "Not tracked yet" while /jobs said "1 program is tracked under Programs"

- [ ] **F-18** · **P1** · Pulse · Bug · status: needs retest

- **Screen:** Programs > Track in Pulse / Jobs
- **What's wrong / repro:** Track in Pulse completed with no visible change; BTGC2 stayed under "Not tracked yet" while /jobs said "1 program is tracked under Programs". J-1003 is hidden from /jobs ("No open jobs"); /jobs/J-1003 redirects to the program page. J-1002 had to be created by hand just to get a client, then Track in Pulse made J-1003. Pulse still cannot create a client except by saving a job ("Pulse adds it as a client when you save"). Re-confirmed in the Dec 1 cross-app check: /jobs/J-1003 still redirects to /programs/BTGC2, and J-1003 does not appear in the Pulse job lists.
- **Why it matters:** Status is contradictory, program jobs are hard to find, and duplicate jobs get created.
- **Suggested fix:** Track in Pulse should move the program out of "Not tracked yet", list or clearly link the job, and allow creating a client without a dummy job.
- **Source / status notes:** Trial; E2E KS-22 (separate Pulse client list); re-confirmed in the Dec 1 cross-app check; fixed in PR #178, merged Dec 8, 2026, needs a live retest. The Pulse Jobs note names each tracked program and links its job.

### F-19: Cases are labelled as units: "15 lines · 2,400 units selected" (those were cases), "23,040 units waiting" beside "2,880 Case" rows, "600 free units move" (600 cases)

- [ ] **F-19** · **P1** · WMS · Misleading · status: needs retest

- **Screen:** Receive / Putaway / Transfer / Locations
- **What's wrong / repro:** Cases are labelled as units: "15 lines · 2,400 units selected" (those were cases), "23,040 units waiting" beside "2,880 Case" rows, "600 free units move" (600 cases). Location capacity Qty has no unit. Area type "Pick" silently became "Picking" and "Reserve" became "Storage".
- **Why it matters:** Counts look many times too high if a case has inners. Location types do not match what was entered.
- **Suggested fix:** Show pack type on every quantity (cases vs eaches). Keep the area type the operator chose, or map it visibly.
- **Source / status notes:** Trial; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Quantities show their pack type (cases vs eaches) on Receive, Putaway, Transfer and Locations. Location capacity has a unit. Area type mapping is shown in import results. Putaway now moves whole packs (it used to treat units as cases).

### F-20: A kit showed ATP −15 and "Buildable kits 0 - No component has enough stock" with components in stock

- [ ] **F-20** · **P1** · WMS · Misleading · status: needs retest

- **Screen:** Kit detail / Kit Inventory / Create job
- **What's wrong / repro:** A kit showed ATP −15 and "Buildable kits 0 - No component has enough stock" with components in stock. "Total Inventory Capacity" adds built kits that are already allocated; "Pending Order Qty" equals built qty; "Net Kitting Capacity 381" vs 400 on hand. Create job said "70 of 100 orders match this job's rules"; failed kit orders stay "Open", not Shortage, and the reason shows only in the pre-create dialog.
- **Why it matters:** Inventory and shortage status cannot be trusted during kitting.
- **Suggested fix:** ATP and buildable should use component stock. Mark failed allocations as Shortage and show the reason on the order.
- **Source / status notes:** Trial; E2E KS-01 (ATP −5 vs 95 buildable); fixed in PR #178, merged Dec 8, 2026, needs a live retest. Kit capacity uses free stock without double counting. Failed kit orders become Shortage with the reason on the order.

### F-21: WMS has 33 reports, no billing report, and no client-filtered daily report

- [ ] **F-21** · **P1** · WMS · Missing · status: needs retest

- **Screen:** Report Hub / Schedules; Pulse Reports > Scheduled
- **What's wrong / repro:** WMS has 33 reports, no billing report, and no client-filtered daily report. A schedule sends the on-screen view and cannot filter by client, so "BGGLOW Transaction History daily" emails every client. Pulse's scheduled report is an in-app note only: "No email is sent". The WMS Transaction History schedule dialog prefilled a personal gmail address.
- **Why it matters:** The daily client report belongs in WMS but cannot be scoped to one client. Pulse schedules never reach an inbox.
- **Suggested fix:** Add a client filter and a billing report on WMS schedules. Let Pulse schedules send email. Do not prefll personal addresses.
- **Source / status notes:** Trial phase 7b; fixed in PR #178, merged Dec 8, 2026, needs a live retest. WMS schedules take a client filter, there is a new Billing lines report, and no email is prefilled. Pulse schedules now email the CSV. Still to do: Pulse needs RESEND_API_KEY and EMAIL_FROM. Live check: Build now on a Pulse schedule.

### F-22: After shipping SO000003 to mike@team-01.com, Shipments showed "Shipment mail sent: No"

- [ ] **F-22** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Shipments / customer email
- **What's wrong / repro:** After shipping SO000003 to mike@team-01.com, Shipments showed "Shipment mail sent: No". No setting was found to turn shipment emails on. A billing invite and an Email Delivery test to the same address did arrive from no-reply@mail.kitstak.com.
- **Why it matters:** Customers never get shipment or delivery mail.
- **Suggested fix:** Send shipment and delivery email, or expose a clear setting defaulted on for ecommerce.
- **Source / status notes:** E2E KS-03, Nov 28, not re-verified; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Shipping an order emails the customer. The Shipments grid shows Yes, Held or No with why (tenant migration 0013). Still to do: set EMAIL_CUSTOMER_SENDS to on or an allowlist. Delivery mail is not sent (nothing marks a shipment delivered).

### F-23: There is no standalone Allocate

- [ ] **F-23** · **P1** · WMS · Missing · status: needs retest

- **Screen:** Allocation / Job Type
- **What's wrong / repro:** There is no standalone Allocate. Allocation only runs when creating a picking job, which first needed a new Job Type (5-step wizard, BGT-PICK-ECOM).
- **Why it matters:** A daily allocation step is buried behind job-type setup.
- **Suggested fix:** Add a standalone Allocate action, and ship a default ecommerce picking job type.
- **Source / status notes:** Trial; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Standalone Allocate on the orders list. Every warehouse gets a default ECOM-PICK picking job type (tenant migration 0018).

### F-24: Kits cannot be imported as products (wizard, then a Kit-components import)

- [ ] **F-24** · **P1** · WMS · Missing · status: partly fixed

- **Screen:** Products / Locations import, Replenishment, Transfer
- **What's wrong / repro:** Kits cannot be imported as products (wizard, then a Kit-components import). Location import rejects "Staging" and "Pallet" types. No bulk pick-face capacity import; locations bulk update has no replenishment column. No manual replenishment trigger. Multi-select Transfer sends every row to one destination, so 15 pick faces took 15 transfers.
- **Why it matters:** Standing up locations and kits for a real program is slow and easy to mis-key.
- **Suggested fix:** Allow kit and Staging/Pallet imports, bulk pick-face min/max, a replenishment trigger, and per-row transfer destinations.
- **Source / status notes:** Trial; partly fixed in PR #178, merged Dec 8, 2026: product import takes Kit Type and Kit Components. Location import maps Pallet to Racks and Staging to Floor, and has Replenishment Type. Retest that part live. Still to do: a manual replenishment trigger and a per-row transfer destination.

### F-25: No case weight on the receive dialog, PO, or receipts

- [ ] **F-25** · **P1** · WMS · Missing · status: partly fixed

- **Screen:** Receiving
- **What's wrong / repro:** No case weight on the receive dialog, PO, or receipts. The under/over 40 lb split is only visible later on the bill.
- **Why it matters:** Receiving fees depend on weight, but the warehouse cannot see or enter weight when the stock arrives.
- **Suggested fix:** Capture case weight at receive (and on the PO), and show the weight band before the bill.
- **Source / status notes:** Trial; partly fixed in PR #178, merged Dec 8, 2026: receive items has a Case weight (lb) field and shows the receiving fee weight band (tenant migration 0014). Retest that part live. Still to do: billing still uses product weight; a "Case weight" fee condition is needed.

### F-26: No custom RMA code (CSV codes went in Note); 6 fixed reasons; no restock flag at RMA

- [ ] **F-26** · **P1** · WMS · Missing · status: needs retest

- **Screen:** Create RMA
- **What's wrong / repro:** No custom RMA code (CSV codes went in Note); 6 fixed reasons; no restock flag at RMA. Restocked units land as Each at BGT-RET-01 while pick faces hold Case.
- **Why it matters:** Return identifiers and restock intent are lost, and pack type at the return location does not match pick faces.
- **Suggested fix:** Allow custom RMA codes, more reasons, a restock flag at create, and a consistent pack type when restocking.
- **Source / status notes:** Trial; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Custom RMA code (unique per client), 8 more return reasons, a restock switch at Create RMA, and restock into the pick face pack type (tenant migrations 0020, 0021).

### F-27: Units cannot be typed ("Units for this job come from builds in Projects.")

- [ ] **F-27** · **P1** · Pulse · Missing · status: partly fixed

- **Screen:** Log work
- **What's wrong / repro:** Units cannot be typed ("Units for this job come from builds in Projects."). One row per job, so receiving, putaway, kitting, pick/pack and returns hours cannot be split. Overtime, Scrap and Rework columns have no meaning for 3PL fulfillment.
- **Why it matters:** Pulse cannot cost a fulfillment day by activity, and units do not come from WMS.
- **Suggested fix:** Accept units from WMS (orders, receipts, returns) or allow typing; allow multiple log rows per job; hide Overtime, Scrap and Rework on 3PL program jobs.
- **Source / status notes:** Trial; partly fixed in PR #178, merged Dec 8, 2026: warehouse units sync onto fed jobs, and the log says where units come from. Retest that part live. Still to do: hide Overtime, Scrap and Rework.

### F-28: Industry holds the street address ("E 6th Street, Suite 200, Austin, TX 78702 +1")

- [ ] **F-28** · **P1** · CRM · Bug · status: partly fixed

- **Screen:** Account card / Connected records
- **What's wrong / repro:** Industry holds the street address ("E 6th Street, Suite 200, Austin, TX 78702 +1"). Connected records lists each contact and deal twice ("Contacts" and "Linked here"). The Deals column, Connected records, and Pipeline value all repeat the same deal.
- **Why it matters:** Account data is mis-mapped and duplicated.
- **Suggested fix:** Map address to an address field, and show each linked record once.
- **Source / status notes:** Trial; partly fixed in PR #178, merged Dec 8, 2026: connected records show once. Retest that part live. Still to do: fix the Industry address data by hand (source not found in code).

### F-29: The same client, name and price were typed into CRM, WMS, Projects and Pulse

- [ ] **F-29** · **P1** · Suite · Missing · status: partly fixed

- **Screen:** CRM Won → WMS / Projects / Pulse
- **What's wrong / repro:** The same client, name and price were typed into CRM, WMS, Projects and Pulse. Pulse can only create a client by saving a job. A WMS client (BGGLOW) had to be created by hand after the deal was Won.
- **Why it matters:** Four records drift immediately, and onboarding chips go stale (see F-11).
- **Suggested fix:** CRM Won should create or link the WMS client, the Projects program or project, and the Pulse client or job once.
- **Source / status notes:** Trial; E2E KS-22; TLDR fix 8; partly fixed in PR #178, merged Dec 8, 2026: pick a CRM account when creating a WMS client. Pick a deal or account to prefill a new project. Retest that part live. Still to do: prompts after a Shopify connection or a Won deal, a Pulse client without a job, and a client code suggestion.

### F-30: The "New location" button is missing; only a "More" menu shows

- [ ] **F-30** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Locations
- **What's wrong / repro:** The "New location" button is missing; only a "More" menu shows. Likely hidden by the PR #87 CSS rule that hides [data-slot='page-primary'] when main:has([data-list-empty] .bg-primary). That :has() rule is fragile if the empty-state class appears on a non-empty page, or if a primary uses a different class.
- **Why it matters:** Operators cannot add a location from the list page.
- **Suggested fix:** Do not hide the page primary on a populated Locations list. Keep "New location" visible.
- **Source / status notes:** PR #87 live check Dec 1; review finding 4; fixed in PR #178, merged Dec 8, 2026, needs a live retest. The New location button stays visible on Locations.

### F-31: On Nov 28 an alert stayed stale until "Check now" (KS-23)

- [ ] **F-31** · **P1** · Pulse · Bug · status: needs retest

- **Screen:** Alerts
- **What's wrong / repro:** On Nov 28 an alert stayed stale until "Check now" (KS-23). The margin rule still compares against the rule threshold (thresholdBp), not the job target; PR #87 only stores targetBp in new alert params. Home no longer claims all-clear while an alert is open, and on Dec 1 two J-1003 alerts were visible at −13%, so the old Alerts empty state "Nothing needs you right now" is not the current failure (see F-10).
- **Why it matters:** Alerts can lag, and a job can miss its own target without firing if the rule threshold differs.
- **Suggested fix:** Refresh alerts without a manual Check now, and compare against the job's target when that is the intent.
- **Source / status notes:** E2E KS-23 and KS-24 (not fully re-verified); PR #87 review finding 3; live check Dec 1 (alerts present); fixed in PR #178, merged Dec 8, 2026, needs a live retest. Margin alerts use the job's own target and refresh on load (Pulse migration 0021).

### F-32: No GitHub Actions workflows exist (no .github/workflows)

- [x] **F-32** · **P1** · Suite · Infra · status: closed

- **Screen:** GitHub / CI
- **What's wrong / repro:** No GitHub Actions workflows exist (no .github/workflows). Green on PR #87 meant only that Vercel builds passed. The PR notes Pulse 1 and Projects 4 failing unit tests (also failing on main), WMS time-budget or seed-timeout failures, and 4 CRM lint errors. Playwright e2e selectors were updated but not run.
- **Why it matters:** Regressions such as the Pulse Home risk line can merge without a test run.
- **Suggested fix:** Add typecheck, lint, and unit tests in CI; stabilize the known failures; run e2e on PRs.
- **Source / status notes:** PR #87 review, Dec 1; closed Dec 8, 2026 by [#180](https://github.com/KitStak/kitstak-platform/pull/180), merged with every check green. Every pull request and push to main runs typecheck and unit tests per app against a migrated, seeded Postgres 16. The known failures are fixed: Projects and Pulse date-bound tests now freeze the clock (Projects migration 0010 lets build finish dates follow the test clock), a Ledger grant was missing on a fresh database (Ledger migration 0017), a billing test still expected the old Crew price, and a Crew test failed after 4 PM Eastern. WMS perf budgets are doubled on CI runners only (PERF_BUDGET_SCALE=2). Lint and Playwright e2e are not run in CI yet.

### F-33: The create toast showed the previous code ("WO000003 created" twice)

- [ ] **F-33** · **P2** · WMS · Bug · status: open

- **Screen:** Work order create toast / Cancel order
- **What's wrong / repro:** The create toast showed the previous code ("WO000003 created" twice). After a cancel, the header still said Open until reload ("1 of 1 order cancelled").
- **Why it matters:** Operators can think the wrong work order was created, or that a cancel failed.
- **Suggested fix:** Toast the new code, and refresh the order header after cancel.
- **Source / status notes:** Trial; Dec 8, 2026: could not be reproduced from the code on main; needs a live repro (create a work order, delete it, create another).

### F-34: On Nov 28, Ship order said SO000002 had no active shipping label

- [ ] **F-34** · **P2** · WMS · Bug · status: needs retest

- **Screen:** Shipment orders / completed job
- **What's wrong / repro:** On Nov 28, Ship order said SO000002 had no active shipping label. Create label was greyed out on the finished job, so the label was made under Shipments. Web pick and pack were force-completed under Job > Tasks.
- **Why it matters:** The natural ship path failed after force-complete, which is how web batches were done in both tests.
- **Suggested fix:** Allow Create label from a completed job, or keep a label action on the order.
- **Source / status notes:** E2E KS-05, not re-verified (the trial created labels from Shipment orders); fixed in PR #162, merged Dec 8, 2026, needs a live retest. Create label is also on the order page's Other actions menu.

### F-35: Duplicate counts remain after PR #87: Return orders shows "All lines 7" next to "Completed 7"; Work orders shows "All 5" next to "Completed 5"

- [ ] **F-35** · **P2** · WMS · Noise · status: needs retest

- **Screen:** Return orders / Work orders lists
- **What's wrong / repro:** Duplicate counts remain after PR #87: Return orders shows "All lines 7" next to "Completed 7"; Work orders shows "All 5" next to "Completed 5". Other list rules on the 11 checked pages passed (one header, no zero chips, pager only when needed, one primary).
- **Why it matters:** The "no number twice" rule still fails when every row is in one status.
- **Suggested fix:** Hide the duplicate All chip when it matches a single status count.
- **Source / status notes:** PR #87 live check Dec 1; fixed in PR #143, merged Dec 8, 2026, needs a live retest

### F-36: A search for zzzz correctly shows "No work orders match" with a Clear filters button, but the table header still shows above it, slightly misaligned

- [ ] **F-36** · **P2** · WMS · Noise · status: needs retest

- **Screen:** Work orders search
- **What's wrong / repro:** A search for zzzz correctly shows "No work orders match" with a Clear filters button, but the table header still shows above it, slightly misaligned.
- **Why it matters:** The empty state is right; the leftover header looks broken.
- **Suggested fix:** Hide the table header when there are no matching rows.
- **Source / status notes:** PR #87 live check Dec 1; fixed in PR #145, merged Dec 8, 2026, needs a live retest

### F-37: The "Your warehouse is ready" setup banner is still on the Dashboard

- [ ] **F-37** · **P2** · WMS · Noise · status: needs retest

- **Screen:** Dashboard
- **What's wrong / repro:** The "Your warehouse is ready" setup banner is still on the Dashboard. PR #87 left setup banners undone. The Dashboard itself is much quieter (donuts gone).
- **Why it matters:** A live warehouse with 218 shipped orders still looks like a setup screen.
- **Suggested fix:** Dismiss the banner once the warehouse has locations, products, or orders.
- **Source / status notes:** PR #87 review item 7; live check Dec 1; fixed in PR #147 and PR #170, merged Dec 8, 2026, needs a live retest. Help > Setup guide reopens the finished checklist.

### F-38: Products still shows about 37 columns, mostly empty flags (Fragile, Oversized, Poster, Foldable, Digital product)

- [ ] **F-38** · **P2** · WMS · Noise · status: needs retest

- **Screen:** Products / Work orders / Return orders columns; kit wizard
- **What's wrong / repro:** Products still shows about 37 columns, mostly empty flags (Fragile, Oversized, Poster, Foldable, Digital product). PR #87 left default column sets unchanged: Work orders 22 columns, including a Pulse panel "Create Pulse job from this work order"; Return orders 29 columns, plus "Counts are lines" and "Return rules in force" with 8 toggles. The kit wizard asks Currency (20 options), Tax rate, FNSKU, and "Digital?".
- **Why it matters:** CTA screens show flags and columns that are not used for a standard ecommerce program.
- **Suggested fix:** Ship sensible default visible columns, move rare flags behind Hide or Show, and simplify the kit wizard.
- **Source / status notes:** Trial; PR #87 live check (Products ~37 columns); fixed in PR #160, merged Dec 8, 2026, needs a live retest. Still to do: Anyone who saved column choices keeps them; reset the grid layout to see the new defaults.

### F-39: Home still has the "All set" banner, Recently visited count tiles, and "Start from a template" after boards already exist

- [ ] **F-39** · **P2** · CRM · Noise · status: needs retest

- **Screen:** CRM Home
- **What's wrong / repro:** Home still has the "All set" banner, Recently visited count tiles, and "Start from a template" after boards already exist. Other Home noise from the Nov 28 audit (four empty-state cards linking to My work, an empty Favorites card, a date line plus greeting, competing New board vs Import) was not all re-listed on Dec 1, but Home was confirmed still noisy.
- **Why it matters:** The first CRM screen is still a setup page after the workspace is in use.
- **Suggested fix:** Remove All set, hide template tiles once boards exist, drop zero count bars, and collapse empty cards.
- **Source / status notes:** Noise audit; live check Dec 1; fixed in PR #146, merged Dec 8, 2026, needs a live retest

### F-40: PR #87 explicitly left "Last sign-in: Never" unchanged

- [ ] **F-40** · **P2** · WMS · Noise · status: needs retest

- **Screen:** Users
- **What's wrong / repro:** PR #87 explicitly left "Last sign-in: Never" unchanged.
- **Why it matters:** A Never value on the users list is noise and can look like a problem.
- **Suggested fix:** Hide Last sign-in until there is a real sign-in, or show an em dash without the word Never.
- **Source / status notes:** PR #87 review item 7, not re-verified live; fixed in PR #150, merged Dec 8, 2026, needs a live retest

### F-41: PR #87 left Projects view tabs and Pulse Profit tabs unchanged

- [ ] **F-41** · **P2** · Pulse · Noise · status: needs retest

- **Screen:** Job detail / Profit tabs; Projects view tabs
- **What's wrong / repro:** PR #87 left Projects view tabs and Pulse Profit tabs unchanged. The Nov 28 Pulse job-detail audit (score 5) had 8 KPI cards that repeated margin, profit and cost, plus chart blurbs. Pulse Profit was score 4.
- **Why it matters:** Profit screens still repeat the same numbers several times.
- **Suggested fix:** Cut job and profit KPIs to Revenue, Cost, Profit, and Margin, and simplify leftover view tabs.
- **Source / status notes:** PR #87 review item 7; noise audit; not re-verified after PR #87; fixed in PR #144 and PR #153, merged Dec 8, 2026, needs a live retest

### F-42: Location edit still offers Mezzanine/Aisle/Rack, Cell display member, ABC code, Color code, Print & apply on packing, and Location capacity type; location group "Pick zone" repeats zone chip PICK

- [ ] **F-42** · **P2** · WMS · Noise · status: needs retest

- **Screen:** Location edit, kit detail, Receive, bill detail, Order Operations, EOD, nav
- **What's wrong / repro:** Location edit still offers Mezzanine/Aisle/Rack, Cell display member, ABC code, Color code, Print & apply on packing, and Location capacity type; location group "Pick zone" repeats zone chip PICK. Kit detail showed on-hand, ATP and related cards at 0, and "Incomplete dimensions 0.00 × 0.00 × 0.00". Receiving defaulted to TEAM21-RECV; putaway Best chips pointed at TEAM21-PACK/SHIP/RET; 60 stacked green putaway toasts appeared. Bill detail listed unused fees at 0.00, "Detailed 0", and "Exported to integration: No - approve first". Order Operations showed 622 tasks (311 pick + 311 pack) for 218 orders. Execute required at least 3 characters for a target. The End of Day header checkbox also selects old manifests; a "Manifests not closed" banner remains for an 11/28 manifest; "100 label files are ready" was pop-up blocked. Task Management, Putaway & reports, and Receiving History overlap; Shipment History, Carrier Shipment Details, and EOD show the same shipments.
- **Why it matters:** Daily CTA screens are crowded with zeros, leftover manifests, and duplicate navigation.
- **Suggested fix:** Hide zero kit cards and unused bill lines, default putaway to the client's staging, cap toasts, do not select old EOD manifests, and tighten fulfillment nav.
- **Source / status notes:** Trial; fixed in PR #167 and PR #168, merged Dec 8, 2026, needs a live retest. Putaway Best skips staging locations, and bulk labels open as one file.

### F-43: UI noise on pages not re-checked after PR #87's five rules

- [ ] **F-43** · **P2** · Suite · Noise · status: needs retest

- **Screen:** CRM boards and dashboards; Projects detail; remaining WMS lists
- **What's wrong / repro:** UI noise on pages not re-checked after PR #87's five rules. CRM: My work, Inbox, and Workspace header stacks and empty filters; Deals board five bands, 14 columns, overlapping Pipeline tabs, and six header controls; Sales Dashboard $0 KPIs and stage counts that do not match the Deals board (KS-07); Contacts, Accounts, and Activities similar stacks. Projects: project detail repeats identity; dashboard was not customizable (KS-30). Cross-app: detail pages repeat identity 3-5 times; mixed Create / Add / New verbs. WMS pages outside the Dec 1 11-list check (Job management, Count Plan, Packing Station, which had contradictory today counts) may still have leftover patterns.
- **Why it matters:** Residual chrome still slows daily use on boards and dashboards.
- **Suggested fix:** Re-run the noise audit after the five rules, and finish Deals, Sales Dashboard, Pulse job detail, and any WMS list not in the 11-page check.
- **Source / status notes:** Noise audit Nov 28; E2E KS-07 and KS-30; not re-verified after PR #87; fixed in PR #149 and PR #155, merged Dec 8, 2026, needs a live retest. New Deals boards only; existing boards keep their columns.

### F-44: Deal-won automation ran on a poll or after Check now, not instantly; it did then create project New deal (key ND) with 8 tasks (KS-26)

- [ ] **F-44** · **P2** · Projects · Bug · status: needs retest

- **Screen:** Automations / Forms / notification email
- **What's wrong / repro:** Deal-won automation ran on a poll or after Check now, not instantly; it did then create project New deal (key ND) with 8 tasks (KS-26). A public form created a task with SO000001 in the description, but Linked records stayed empty (KS-28). Notification emails can only go to the account email (KS-31). Saves took 9-20 seconds (KS-25).
- **Why it matters:** Onboarding can lag, WMS links are missed, and mail may go to the wrong inbox.
- **Suggested fix:** Run deal-won immediately, auto-link the WMS order from the form, allow a chosen notification address, and speed up saves.
- **Source / status notes:** E2E KS-25, KS-26, KS-28, KS-31, Nov 28, not re-verified; fixed in PR #159 and PR #165, merged Dec 8, 2026, needs a live retest. Still to do: Check that Projects task saves feel instant; slow saves log as `[projects] slow action` in Vercel. A separate notification email (KS-31) was left out by decision.

### F-45: PR #87 renamed Pulse alerts CSV severity from "Heads up" to "Warning", sentence-cased WMS scheduled-report email subjects, and renamed "End Of The Day" to "End of the day"

- [x] **F-45** · **P2** · Suite · Infra · status: closed

- **Screen:** Pulse alerts CSV / WMS scheduled-report subjects
- **What's wrong / repro:** PR #87 renamed Pulse alerts CSV severity from "Heads up" to "Warning", sentence-cased WMS scheduled-report email subjects, and renamed "End Of The Day" to "End of the day". Existing BG-TEST schedule subjects will change.
- **Why it matters:** Anyone filtering on the old subject or CSV severity can miss mail or rows.
- **Suggested fix:** Keep the old values, or document the new strings and migrate saved filters.
- **Source / status notes:** PR #87 review finding 6; Closed Dec 8, 2026: no code change needed. Report subjects are built at send time and the Pulse CSV is download only.

### F-46: Still-relevant E2E items not already covered above, not re-verified since Nov 28: trial banners said Dec 9 while billing and Stripe said Dec 8 (KS-04); sample deals installed with no owners and $0 values (KS-06); a billing-only invite blocked Add user in WMS with "A user with this email already exists" (KS-09); Deals selection bar said "2 Deals selected" after renaming one (KS-10); Getting started stayed at 0% after a toast that the workspace was ready (KS-11); 28 CRM automation recipes have no email action (KS-12); PO side panel showed Client None while order details showed BG-TEST Client (KS-13); vendor shipping and billing read "No address on file" (KS-14); a PO draft disappeared and came back with one product, not cleanly reproduced (KS-15); contact delete had no confirm, then an empty-state banner over still-visible group headers (KS-17); /returns returned 404 (KS-18; Return station did work in the trial); the app catalog stayed on "Loading the app catalog…" (KS-19); Excel export did not download immediately and appeared later in history (KS-20); automations badges flickered 3 vs 1 in CRM and 0 then 1 in Projects (KS-21, KS-27)

- [ ] **F-46** · **P2** · Suite · Bug · status: needs retest

- **Screen:** E2E leftovers from Nov 28
- **What's wrong / repro:** Still-relevant E2E items not already covered above, not re-verified since Nov 28: trial banners said Dec 9 while billing and Stripe said Dec 8 (KS-04); sample deals installed with no owners and $0 values (KS-06); a billing-only invite blocked Add user in WMS with "A user with this email already exists" (KS-09); Deals selection bar said "2 Deals selected" after renaming one (KS-10); Getting started stayed at 0% after a toast that the workspace was ready (KS-11); 28 CRM automation recipes have no email action (KS-12); PO side panel showed Client None while order details showed BG-TEST Client (KS-13); vendor shipping and billing read "No address on file" (KS-14); a PO draft disappeared and came back with one product, not cleanly reproduced (KS-15); contact delete had no confirm, then an empty-state banner over still-visible group headers (KS-17); /returns returned 404 (KS-18; Return station did work in the trial); the app catalog stayed on "Loading the app catalog…" (KS-19); Excel export did not download immediately and appeared later in history (KS-20); automations badges flickered 3 vs 1 in CRM and 0 then 1 in Projects (KS-21, KS-27).
- **Why it matters:** These are lower severity, but several still confuse setup, invites, or exports if they remain.
- **Suggested fix:** Re-verify each, then fix the ones that still reproduce, starting with the live Stripe date mismatch (if the trial is still active), the invite conflict, and the app catalog load.
- **Source / status notes:** E2E KS-04, KS-06, KS-09 to KS-15, KS-17 to KS-21, KS-27, not re-verified; fixed in PR #152 and PR #157 and PR #169, merged Dec 8, 2026, needs a live retest. Still to do: KS-10, KS-15, KS-19 and KS-21 could not be reproduced from code; recheck them live. PR #175 (merged Dec 8, 2026) adds Resend to Portal pending invites and the billing team list, and fixes billing team Send invite not emailing again. PR #173 (merged Dec 8, 2026) limits WMS resend of a billing-only invite to owners; a resend names the person who pressed it and counts toward the daily invite cap.

### F-47: Shopify cancellations are not synced

- [ ] **F-47** · **P0** · WMS · Bug · status: needs retest

- **Screen:** Shopify channel > order download
- **What's wrong / repro:** Shopify cancellations are not synced. #1011 was cancelled and fully refunded at 6:34 PM Chicago; SO000007 stayed Open and allocatable after two scheduled downloads (6:37 and 6:43).
- **Why it matters:** A cancelled storefront order can still be picked and shipped.
- **Suggested fix:** Import cancellation status on the scheduled download (and on a manual download). Mark the WMS order cancelled, or at least unallocatable, and surface a clear status.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #133, merged Dec 7, 2026, needs a live retest

### F-48: Shopify order edits are not synced

- [ ] **F-48** · **P0** · WMS · Bug · status: needs retest

- **Screen:** Shopify channel > order download
- **What's wrong / repro:** Shopify order edits are not synced. #1009 was edited from qty 3 to 2 ($144 to $96) at 6:35 PM Chicago; SO000009 still showed qty 3 and $144 after the same download runs.
- **Why it matters:** An edited order can be over-shipped and over-billed.
- **Suggested fix:** Apply Shopify quantity and total edits on download. Recalculate the WMS lines, or block allocation until the change is reviewed.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #133, merged Dec 7, 2026, needs a live retest

### F-49: A post-ship refund in Shopify creates no RMA, return, or alert in WMS

- [ ] **F-49** · **P1** · WMS · Missing · status: needs retest

- **Screen:** Shopify channel / Returns
- **What's wrong / repro:** A post-ship refund in Shopify creates no RMA, return, or alert in WMS. #1003 (SO000006), already shipped, had its $24 item refunded with restock on in Shopify.
- **Why it matters:** Returned or refunded units are invisible in the warehouse, so restock and return billing never start.
- **Suggested fix:** Create an RMA or at least an inbound alert when Shopify refunds a shipped order, and honor the restock flag.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. A Shopify refund on a shipped order creates an expected return.

### F-50: Imported order totals only add line prices, so shipping, discounts, and tax are dropped

- [ ] **F-50** · **P1** · WMS · Money · status: needs retest

- **Screen:** Shipment order totals (Shopify import)
- **What's wrong / repro:** Imported order totals only add line prices, so shipping, discounts, and tax are dropped. Shipping and tax are stored as $0. #1003 shows $24 in WMS against Shopify's $32; #1005 shows $98 against $103.20 (Express, with BGTEST10 taking 10% off).
- **Why it matters:** WMS order value and any billing that uses it will not match the store.
- **Suggested fix:** Import shipping, discount, and tax onto the order and include them in the WMS total.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Shopify shipping, discount and tax are in the order total (tenant migration 0011).

### F-51: Shopify shipping methods (Standard, Express) are not mapped

- [ ] **F-51** · **P1** · WMS · Missing · status: needs retest

- **Screen:** Shipment order carrier / service (Shopify import)
- **What's wrong / repro:** Shopify shipping methods (Standard, Express) are not mapped. Carrier, service, and requested option were None on every imported order.
- **Why it matters:** Operators cannot see the customer's shipping choice, and labels may not use the right service.
- **Suggested fix:** Map Shopify shipping methods to a carrier and service, or at least store the requested option on the order.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Shopify shipping methods map to a carrier service. Still to do: map methods on the new tab.

### F-52: Kit SKUs (GLW-K201 through GLW-K205) import as a single line and are not exploded into components

- [ ] **F-52** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Shipment order lines (Shopify kit import)
- **What's wrong / repro:** Kit SKUs (GLW-K201 through GLW-K205) import as a single line and are not exploded into components. Kit weight shows 0.00 oz. #1004 came in as GLW-K201.
- **Why it matters:** Kits cannot be picked as components, and weight for labels and billing is wrong. This stacks with F-01 (Kit to Order does not allocate).
- **Suggested fix:** Explode kit SKUs to their components on import, or keep the kit line but use the kit's defined components and weight.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Kit lines weigh what their components weigh when the kit has no weight.

### F-53: Weight units flip between the item and the package

- [ ] **F-53** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Shipment order package weight
- **What's wrong / repro:** Weight units flip between the item and the package. On SO000006 (#1003), GLW-1001 imported at 9.92 oz, but the package weight showed 9.92 lb.
- **Why it matters:** A 16× weight error can pick the wrong carrier service or inflate shipping cost.
- **Suggested fix:** Keep one unit through import, packing, and the label, and convert explicitly if the package needs pounds.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Package weight shows in the unit it was saved in.

### F-54: The "Download billing charges" button on the order does nothing: no file, no toast, no message

- [ ] **F-54** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Shipment order > Download billing charges
- **What's wrong / repro:** The "Download billing charges" button on the order does nothing: no file, no toast, no message. Billing capture for shipped SO000006 (#1003) could not be verified.
- **Why it matters:** There is no way to check whether a shipped Shopify order created billable activity.
- **Suggested fix:** Download or show the charges, or if none exist, say so. Confirm that a shipped channel order writes billing lines.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Download billing charges always gives a file or a message.

### F-55: A failed Shopify token request shows Shopify's raw HTML error page in the toast: "Couldn't validate the store: 400 : <!DOCTYPE html>...Oauth error invalid_request"

- [ ] **F-55** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Connect Shopify store dialog
- **What's wrong / repro:** A failed Shopify token request shows Shopify's raw HTML error page in the toast: "Couldn't validate the store: 400 : <!DOCTYPE html>...Oauth error invalid_request".
- **Why it matters:** The operator cannot tell what failed, and a raw HTML dump looks broken.
- **Suggested fix:** Show a plain message, for example that the Client ID or secret is wrong or the app is not installed on the store.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. A plain message when Shopify refuses the app credentials.

### F-56: The channel row still says Last order "None yet" after #1003 through #1011 were imported

- [ ] **F-56** · **P2** · WMS · Bug · status: needs retest

- **Screen:** Integrations > Shopify channel row
- **What's wrong / repro:** The channel row still says Last order "None yet" after #1003 through #1011 were imported.
- **Why it matters:** The channel list looks as if no orders have arrived.
- **Suggested fix:** Update Last order when a download imports or matches orders.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #151, merged Dec 8, 2026, needs a live retest

### F-57: Channel history rows are not clickable and have no run detail

- [ ] **F-57** · **P2** · WMS · Missing · status: needs retest

- **Screen:** Shopify channel history
- **What's wrong / repro:** Channel history rows are not clickable and have no run detail.
- **Why it matters:** There is no way to inspect what a scheduled or manual download fetched.
- **Suggested fix:** Open a run detail from each history row (counts, errors, order numbers).
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #166, merged Dec 8, 2026, needs a live retest

### F-58: Clicking the store row opens the Edit dialog directly, instead of a channel detail or history view

- [ ] **F-58** · **P2** · WMS · Bug · status: needs retest

- **Screen:** Integrations > Shopify channel list
- **What's wrong / repro:** Clicking the store row opens the Edit dialog directly, instead of a channel detail or history view.
- **Why it matters:** Easy to change connection settings when you only meant to inspect the channel.
- **Suggested fix:** Open a read-only channel page from the row, and keep Edit as its own action.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #166, merged Dec 8, 2026, needs a live retest

### F-59: `/fulfillment/orders` returns a 404, and the Fulfillment nav dropdown did not render

- [ ] **F-59** · **P2** · WMS · Bug · status: needs retest

- **Screen:** Fulfillment nav / /fulfillment/orders
- **What's wrong / repro:** `/fulfillment/orders` returns a 404, and the Fulfillment nav dropdown did not render.
- **Why it matters:** A primary fulfillment path is missing, so operators have to hunt for orders.
- **Suggested fix:** Restore the Fulfillment menu and either serve `/fulfillment/orders` or redirect to the working orders list.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #164, merged Dec 8, 2026, needs a live retest

### F-60: The shipped list truncates tracking

- [ ] **F-60** · **P2** · WMS · Bug · status: needs retest

- **Screen:** Shipped orders list
- **What's wrong / repro:** The shipped list truncates tracking. SO000006 showed 1ZKS156203236324, missing the last two digits of 1ZKS15620323632438.
- **Why it matters:** A copied or compared tracking number will not match Shopify or the carrier.
- **Suggested fix:** Show the full tracking number, or truncate visually but copy the full value.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #161, merged Dec 8, 2026, needs a live retest. Still to do: Reset the grid layout if the tracking column was resized before.

### F-61: The sandbox carrier displays as "UPS · UPS Ground" on the order and label panels, even though the carrier is BG-TEST Sandbox Carrier

- [ ] **F-61** · **P2** · WMS · Misleading · status: needs retest

- **Screen:** Shipment / label panels
- **What's wrong / repro:** The sandbox carrier displays as "UPS · UPS Ground" on the order and label panels, even though the carrier is BG-TEST Sandbox Carrier.
- **Why it matters:** The label looks like a real UPS shipment.
- **Suggested fix:** Show the sandbox carrier name, and keep any UPS look-alike clearly marked as a test label.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #163, merged Dec 8, 2026, needs a live retest. Real carrier quotes now also show the account name. PR #172 (merged Dec 8, 2026) adds the Test label tag to End of Day rows and the return label carrier picker.

### F-62: Saving the connection requires linking a Shopify location to a warehouse, but the dialog does not say so up front

- [ ] **F-62** · **P2** · WMS · Misleading · status: needs retest

- **Screen:** Connect Shopify store / connection settings
- **What's wrong / repro:** Saving the connection requires linking a Shopify location to a warehouse, but the dialog does not say so up front. Shop location had to be linked to TEAM21, the only option, before settings would save.
- **Why it matters:** The save appears to fail for no reason until a location is linked.
- **Suggested fix:** State the location-to-warehouse requirement in the connect or settings dialog, and prompt for it before Save.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #158, merged Dec 8, 2026, needs a live retest

### F-63: The minimum download interval is 5 minutes

- [ ] **F-63** · **P2** · WMS · Misleading · status: needs retest

- **Screen:** Shopify connection > download interval
- **What's wrong / repro:** The minimum download interval is 5 minutes. Entering 1 is silently corrected to 5.
- **Why it matters:** Operators can think downloads will run every minute.
- **Suggested fix:** Show the 5-minute minimum in the field, and say when a value is raised.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #154, merged Dec 8, 2026, needs a live retest

### F-64: There is no SKU-mapping setting in the Shopify connection

- [ ] **F-64** · **P2** · WMS · Missing · status: needs retest

- **Screen:** Shopify connection settings
- **What's wrong / repro:** There is no SKU-mapping setting in the Shopify connection.
- **Why it matters:** Store SKUs that do not match WMS SKUs have to be fixed by hand, or orders will miss products.
- **Suggested fix:** Add a SKU-mapping setting on the Shopify connection.
- **Source / status notes:** Live Shopify test, Dec 1, 2026; fixed in PR #156, merged Dec 8, 2026, needs a live retest. Still to do: Map store SKUs on the store's SKU mapping tab after Download Products.

### F-65: WMS activity still never reaches Pulse or CRM after the Projects-to-WMS client link and a new Pulse job J-1004 created from the CRM deal

- [ ] **F-65** · **P0** · Suite · Money · status: needs retest

- **Screen:** WMS to Pulse / CRM after linking
- **What's wrong / repro:** WMS activity still never reaches Pulse or CRM after the Projects-to-WMS client link and a new Pulse job J-1004 created from the CRM deal. Pulse J-1004, program BTGC2, and Pulse Home all show $0 revenue, $0 cost, and 0 orders. Missing from Pulse and CRM: the 9 imported Shopify orders (SO000004 to SO000012), the SO000006 shipment, tracking 1ZKS15620323632438, and the $13.70 label cost. The CRM deal Updates and Activity tabs have no WMS entries. Revenue for today's work may also wait on the next automatic bill run (see F-07); the gap is not only missing links. Related money-model issue: F-08.
- **Why it matters:** Linking the apps is not enough. Operators still cannot see today's shipments, tracking, or label cost in Pulse or CRM, so margin and account activity stay wrong.
- **Suggested fix:** Push WMS orders, shipments, tracking, and bill or cost lines into Pulse and the CRM deal once the client and job are linked. Do not require a monthly bill run before the activity itself appears.
- **Source / status notes:** Cross-app check, Dec 1, 2026; fixed in PR #140 and PR #134, merged Dec 7, 2026, needs a live retest. Pulse migration 0020 was applied Dec 7. The app links prompt is still F-68.

### F-66: Client 360 copy says "Link a Pulse job to see what this work earns…", but there is no Link a Pulse job control

- [ ] **F-66** · **P1** · Projects · Missing · status: needs retest

- **Screen:** Project Client 360
- **What's wrong / repro:** Client 360 copy says "Link a Pulse job to see what this work earns…", but there is no Link a Pulse job control. The only button is "Track profit for this project", which opens Pulse.
- **Why it matters:** The project cannot be attached to an existing Pulse job (J-1003 or J-1004) from Projects. Combined with F-11, this is how duplicate jobs get created.
- **Suggested fix:** Add a Link a Pulse job action that picks an existing job for this client, and keep the copy in line with the control.
- **Source / status notes:** Cross-app check, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. Projects can link an existing Pulse job (the picker route was never served).

### F-67: After the WMS client was linked, the Warehouse section shows aggregates only: 8 open orders, 219 shipped in the last 7 days, and the latest receipt BGT-PO-GLOW-001

- [ ] **F-67** · **P2** · Projects · Missing · status: needs retest

- **Screen:** Project Client 360 > Warehouse
- **What's wrong / repro:** After the WMS client was linked, the Warehouse section shows aggregates only: 8 open orders, 219 shipped in the last 7 days, and the latest receipt BGT-PO-GLOW-001. There is no per-order or shipment detail (SO000006, tracking, or the $13.70 label), and no tasks were generated from WMS orders.
- **Why it matters:** Projects can confirm that warehouse work exists, but cannot be used to follow a specific order or shipment.
- **Suggested fix:** Show recent orders and shipments with links into WMS, or generate tasks from WMS orders when that is the intended workflow.
- **Source / status notes:** Cross-app check, Dec 1, 2026; fixed in PR #148, merged Dec 8, 2026, needs a live retest

### F-68: Before linking, the WMS client (Glow Co. LLC / BGGLOW) had no links to CRM, Pulse, or Projects

- [ ] **F-68** · **P1** · Suite · Missing · status: needs retest

- **Screen:** WMS client / app links
- **What's wrong / repro:** Before linking, the WMS client (Glow Co. LLC / BGGLOW) had no links to CRM, Pulse, or Projects. After the Projects link, the WMS client shows only the Projects chip, with no CRM or Pulse link. Nothing notifies or prompts the user to link the apps after a Shopify connection or a Won deal. See also F-29 (create the client once).
- **Why it matters:** Links are one-way or missing, so each app has to be wired by hand, and Shopify or Won events do not start that work.
- **Suggested fix:** Make links bidirectional and visible on the WMS client, and prompt to connect CRM, Projects, and Pulse after a Won deal or a new Shopify connection.
- **Source / status notes:** Cross-app check, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. The WMS client page shows connected apps with Link to CRM, Start a project and Link to Pulse. Live check: the CRM queries were not run against a real CRM database.

### F-69: At about 7 PM CT on Dec 1, 2026, the CRM and Projects home pages showed "Wednesday, December 2", which is the UTC date rather than America/Chicago

- [ ] **F-69** · **P1** · Suite · Bug · status: needs retest

- **Screen:** CRM Home / Projects Home
- **What's wrong / repro:** At about 7 PM CT on Dec 1, 2026, the CRM and Projects home pages showed "Wednesday, December 2", which is the UTC date rather than America/Chicago.
- **Why it matters:** The home page date is a day ahead during evening hours in the user's timezone, the same class of evening date-boundary issue as F-02 in billing.
- **Suggested fix:** Show the date in the user's or warehouse timezone (America/Chicago), not UTC.
- **Source / status notes:** Cross-app check, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. CRM and Projects home show the date in the person's own time zone.

### F-70: The WMS app switcher sends WMS to http://localhost:3000 and CRM to crm-kitstakllc.vercel.app instead of the production domains (wms.kitstak.app and crm.kitstak.app)

- [ ] **F-70** · **P1** · Suite · Bug · status: needs retest

- **Screen:** WMS app switcher
- **What's wrong / repro:** The WMS app switcher sends WMS to http://localhost:3000 and CRM to crm-kitstakllc.vercel.app instead of the production domains (wms.kitstak.app and crm.kitstak.app).
- **Why it matters:** Users can land on a local URL that will not load, or on a Vercel preview host that does not share the production session cookie.
- **Suggested fix:** Point the app switcher at the production domains for each app.
- **Source / status notes:** Cross-app check, Dec 1, 2026; fixed in PR #178, merged Dec 8, 2026, needs a live retest. App switchers use the real kitstak.app domains in production. Still to do: check that URL_CRM and URL_WMS in deploy/secrets.env are the kitstak.app domains, run `node deploy/push-env.mjs`, then redeploy WMS.

### F-71: DUDE-22 and DUDE-23 have invalid order keys (z00022 and z00023)

- [ ] **F-71** · **P1** · Projects · Bug · status: needs retest

- **Screen:** Programs > DUDE task order
- **What's wrong / repro:** DUDE-22 and DUDE-23 have invalid order keys (z00022 and z00023). PR #104 made new builds create next to them, but the keys themselves were still wrong when checked on Dec 7, before PR #135. No code in the repo writes that shape, so the source is unknown.
- **Why it matters:** Any path that does not go through the PR #104 workaround still throws "invalid order key". Agent task create (`packages/pm-bridge/src/write.ts`) still calls `generateKeyBetween` directly, so it would fail in DUDE.
- **Suggested fix:** Rewrite the two keys to valid ones with a one-time data fix. Route pm-bridge task create through the same rank helpers. Find what wrote the z-prefixed keys.
- **Source / status notes:** Bug list #1, Dec 7, 2026; fixed in PR #135, merged Dec 7, 2026, needs a live retest. Projects migration 0009 was applied Dec 7 and rewrote 0 keys. Check that DUDE-22 and DUDE-23 now sort and save.

### F-72: Quick add build dropped the WO from the build title, so builds had to be renamed by hand

- [ ] **F-72** · **P2** · Projects · Bug · status: needs retest

- **Screen:** Programs > Quick add build
- **What's wrong / repro:** Quick add build dropped the WO from the build title (for example `build 817 DW-FP-18-10 WO1462 fri` gave `DW-FP-18-10 · Dec 4`), so builds had to be renamed by hand. PR #108 (merged Dec 3) reads the WO and puts it in the title.
- **Why it matters:** Builds without the WO cannot be matched to the WMS work order at a glance.
- **Suggested fix:** Retest on a test program, not DUDE, since retesting creates a real build. Builds made before the fix are not renamed. Only WO codes are recognized, not PO numbers.
- **Source / status notes:** Bug list #2, Dec 7, 2026; fix in PR #108, not retested

### F-73: Pulse still holds output from 19 cancelled builds, about 11,000 packs and $14,511.73 too high

- [ ] **F-73** · **P1** · Suite · Money · status: needs retest

- **Screen:** Programs > Pulse job J-26137
- **What's wrong / repro:** Pulse still holds output from 19 cancelled DUDE builds, about 11,000 packs and $14,511.73 too high. PR #114 (merged Dec 3) stops cancelled output from counting from now on, but the lines already in Pulse were not removed.
- **Why it matters:** DUDE revenue and units in Pulse are overstated, so job margin is wrong.
- **Suggested fix:** Run a backfill that removes the `pmb:` lines of cancelled builds. The Pulse sync only touches open months, so closed months need a separate fix or a reopen.
- **Source / status notes:** Bug list #11, Dec 7, 2026; fixed in PR #135, merged Dec 7, 2026, needs a live retest. Still to do: run the cancelled builds script: dry run, then `--apply --credit-closed`. Closed months stay as they are; a matching credit posts in the current month.

### F-74: Picking ignored the "DUDE fewest lots" allocation rule

- [ ] **F-74** · **P1** · WMS · Bug · status: needs retest

- **Screen:** Work orders > component picking
- **What's wrong / repro:** Picking ignored the "DUDE fewest lots" allocation rule. WO1462 was split over 3 lots, oldest first, including an 8-unit remnant.
- **Why it matters:** Builds mix lots that should not be mixed, and remnants are pulled into a run instead of being kept whole.
- **Suggested fix:** Use the job type's allocation algorithm when choosing component stock for a work order. `candidateBuckets` in `apps/wms/src/server/repositories/work-orders-commands.ts` always sorts by expiry, received date and walking path (FEFO). Related: F-16.
- **Source / status notes:** Bug list #13, Dec 7, 2026; fixed in PR #137, merged Dec 7, 2026, needs a live retest. Still to do: confirm what the DUDE fewest lots rule orders by (the rule now drives work order picking). Dec 8, 2026: also changed in PR #178, merged Dec 8, 2026, needs a live retest. Work order sourcing also uses the job type's allocation algorithm within each location group. Live check: confirm the DUDE fewest lots order.

### F-75: Label template choice is fixed; LOT, WO and QTY on a label printed from a built WO still need a check

- [ ] **F-75** · **P2** · WMS · Bug · status: needs retest

- **Screen:** Work orders > Print kit barcode
- **What's wrong / repro:** The print dialog ignored the label template picked. PR #116 fixed that, and PR #112 added lot, expiry, WO and qty to the Product Label. Not yet checked: LOT, WO and QTY fill in when the label is printed from a built WO.
- **Why it matters:** Kit labels without the lot and WO cannot be traced.
- **Suggested fix:** Print from the Kit summary after Build kits with a saved template and check LOT, WO and QTY. Printing from Products leaves them blank by design, since there is no lot there.
- **Source / status notes:** Bug list #12, Dec 7, 2026; fix in PR #112 and PR #116, needs retest

## Fixed in PR #87, and excluded

Removed from this list because they were verified fixed in the live sandbox on Dec 1, 2026, America/Chicago, after PR #87 merged.

- [x] Pulse Home wording and empty state. "Every open job is on track" no longer appears with "N jobs need you"; the empty card points at alerts. The new risk-line regression is F-10.
- [x] Projects wording (client, Profit) and the BTGC2 setup card, which now shows "1 step left" correctly.
- [x] WMS 11 list pages: one header row, no zero chips, pager only when there is more than one page, and a single primary button.
- [x] WMS Work orders empty search shows "No work orders match" with Clear filters. The leftover header alignment is F-36.
- [x] WMS Dashboard is much quieter; the donuts are gone. The leftover "Your warehouse is ready" banner is F-37.
- [x] Terminology: customer vs client, FedEx, and title case, including "End of the day". Subject-casing side effects are F-45.
- [x] Dark mode on Work orders looked fine.

Also excluded: login drops during the Dec 1 deploy, including mid-trial session notes that were treated as the same class of issue after you said the sites were building. They are not listed as a product bug.

## Sources

- [KitStak Ecommerce Program Trial - Detailed Report](https://cursor.com/canvas/store-cf298bf4-302f-44b8-834a-ff9a9a8c2241/485d6364-6297-44de-a376-d54493b5d3f0) · 71 trial issues, phases, sandbox state
- [KitStak Ecommerce Program Trial - TLDR](https://cursor.com/canvas/store-cf298bf4-302f-44b8-834a-ff9a9a8c2241/5811dc67-1344-46fe-8b0d-d0af19da0adf) · Money table and top 10 trial fixes
- [KitStak UI Noise Audit · Nov 28, 2026](https://cursor.com/canvas/store-cf298bf4-302f-44b8-834a-ff9a9a8c2241/72e2bd3e-7c0c-4de3-aff9-8b08b7e1d410): Sixty pages scored for UI noise
- [KitStak Full-Depth E2E Test · Nov 28, 2026](https://cursor.com/canvas/store-cf298bf4-302f-44b8-834a-ff9a9a8c2241/f69407c7-4927-4415-806a-f89a0bea39ef): KS-01 to KS-31; still-relevant items marked not re-verified
- [PR #87](https://github.com/KitStak/kitstak-platform/pull/87) · feat: quiet pages across CRM, WMS, Projects and Pulse
