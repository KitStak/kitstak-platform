# Fix list retest, Dec 9, 2026

A browser walk through of the "needs retest" items on [MASTER_FIX_LIST.md](../MASTER_FIX_LIST.md), with a screenshot for each verdict.

## How this was tested

- **Where:** a local build of `main` at 711e74b (every fix PR through #181), all apps running in dev mode against a freshly migrated and seeded Postgres. Production (kitstak.app) was not reachable from the test machine, so nothing here is a production check.
- **Data:** the seeded demo orgs (KitStak for WMS, Pulse and Projects; Northwind Robotics for CRM). The Glow Co., DUDE and live Shopify data from the original reports are not in the demo, so items that depend on them are marked as such.
- **Browser:** Chromium through Playwright, signed in for real, time zone America/Chicago, screenshots at 2x.
- **Verdicts:** FIXED means the screenshot shows the fixed behavior. STILL NEEDS WORK means it does not. CAN'T VERIFY LOCALLY means it needs production data, a production step or a live integration. NOT RUN means the flow was not reached in this pass.

## Summary

Of the 66 items marked needs retest, about 50 were checked in the browser.

**Still needs work**

| ID | App | What the retest found |
| --- | --- | --- |
| F-10 | Pulse | Programs shows MAHCO "At risk", but the Pulse Home header has no program risk line. Home and Programs judge program risk by different rules. |
| F-44 | Projects | Forms now link the order. The "Deal won" automation is still not instant: it waited over 3 minutes until a Projects page load, otherwise the 5 minute cron. |
| F-46 (KS-17) | CRM | Delete in the contacts bulk bar removed 64 contacts at once with no confirm, only an Undo toast. |
| F-08 | CRM | The won Gripwell deal still shows a "1 program · $12,260 this month" chip. The fix list says CRM should not show program revenue. |
| F-42 | WMS | Bill detail is fixed, but the location page still shows Mezzanine / aisle / rack, ABC code and Print & apply on packing. |
| F-27 | Pulse | Partly fixed, as recorded: units sync, but Scrap, Rework and Overtime columns still show. |
| F-29 | Suite | Partly fixed, as recorded: no prompt to create or link the WMS client after a Won deal. |

**Small things seen along the way**

- F-22: the "Held: Customer email is turned off on this server" text spills into the next Shipments column.
- F-65: the Pulse job page still says "Earned revenue comes from the work log" when the job's revenue comes from the warehouse bill.
- F-12: Next step is not cleared when a deal is won.
- F-40: WMS Users shows a blank Last sign-in even for the admin who just signed in.

**Still to check live or by hand:** F-70 (app switcher env on production), F-71 and F-73 (production DUDE data), F-47 to F-50, F-52, F-53 and F-55 (live Shopify store), F-03, F-04, F-15, F-16, F-24, F-74 and F-75 (longer warehouse flows not run here; F-03 and F-04 are P0), F-46 KS-04, KS-09, KS-11, KS-13 to KS-15 and KS-18 to KS-21. Production steps listed in the fix list (backfills, rate card audit, Glow Co. contract setup, env vars) are still needed regardless of these results.

## Local data changed by the retest

Local demo only, nothing in production: SO010842 shipped; SO010840, SO010845, SO010846 and SO010852 allocated; NOVA-KIT-ROAD added to SO010840 and APX-KIT-TEE3 to SO010700; Scheduled pickup set on SO010852; Harbor Roast November draft recalculated; Pinnacle Freight, Westbrook Energy and Orion Components deals set to Won; Gripwell deal linked to J-1077; build TEES-84, task REQ-10, project OCDA and a "Retest Deals Dec 9" board created.


## WMS

Checked on the local dev stack (main at 711e74b, seeded KitStak demo org, signed in as admin@kitstak.io, browser in America/Chicago).

| ID | Verdict | Evidence | Notes |
| --- | --- | --- | --- |
| F-01 | FIXED | [kit line added](shots/F-01-wms-kit-search.webp), [Allocate](shots/F-01-wms-kit-allocate-menu.webp), [after](shots/F-01-wms-kit-order-after.webp) | Added Kit to Order NOVA-KIT-ROAD to open order SO010840 and ran Allocate. The kit allocated through its components (65W charger, 2m cable, 10K PowerCell, 1 each) and the order went to Ready to pick. The 65 Glow Co. orders still need the production re-run. |
| F-02 | PARTLY VERIFIED | [Calculate dialog](shots/F-14-wms-calc-dialog.webp) | The Calculate dialog now dates the range in "Warehouse time · today 12/09/2026". The after 6 PM Chicago case needs activity at that hour; not run. |
| F-05 | FIXED (tiers) | [contract fees](shots/F-07-wms-billing-contract.webp) | Tiers read 1 to 1000, 1001 to 5000, 5001 to ∞, with no shared border. The rate card audit is a production step. |
| F-06 | FIXED (order option) | [order Shipping step](shots/F-06-wms-order-shipping-pickup.webp) | Order Shipping step has "Customer pickup (will call)". The Glow Co. pickup fee is a production step. Ship of a pickup order not run. |
| F-07 | FIXED (form); prod steps open | [new billing form](shots/F-07-wms-billing-new-form.webp), [contract](shots/F-07-wms-billing-contract.webp) | New billing form has a Bill day picker (1st to 28th). Glow Co. bill day, setup and programming fees, and the storage SQL are production steps. |
| F-13 | FIXED | [Shipments select all](shots/F-13-wms-select-all-matching.webp) | Header checkbox on 446 shipments shows "All 100 on this page are selected" and "Select the first 200 matching. Bulk actions take up to 200 at a time, of 446 matching." |
| F-14 | FIXED | [dialog](shots/F-14-wms-calc-dialog-replace-err.webp), [done](shots/F-14-wms-calc-done.webp), [bills after](shots/F-14-wms-bills-after-recalc.webp) | Recalculated Harbor Roast's November draft with "Replace and calculate". It kept bill 2612090000000005, no cancelled draft was added, and the contract still lists 3 bills. |
| F-17 | FIXED (billing form, Edit order) | [billing typed date](shots/F-17-wms-billing-typed-date.webp), [Edit order typed](shots/F-17-wms-edit-order-typed-pickup.webp), [after reload](shots/F-17-wms-edit-order-after-reload.webp) | Typed 12/01/2026 into Calc. start date: Create and add fees stays enabled. Typed 2026/12/15 10:00 into Scheduled pickup on SO010852, saved, reloaded: the value stayed. PO import date column not checked. |
| F-19 | FIXED (Locations) | [location capacity](shots/F-19-wms-location-capacity.webp) | Location capacity shows its unit (Min 18 Each, Max 72 Each). Putaway had no tasks in the demo, so the cases vs eaches labels there were not seen. |
| F-20 | FIXED (kit detail) | [kit detail](shots/F-20-wms-kit-detail.webp) | Kit to order PXP-KIT-TRAVEL shows ATP 204, "204 buildable from components". Create job Shortage path not run. |
| F-21 | FIXED (Billing lines report) | [Reports](shots/F-21-wms-reports.webp), [Billing lines](shots/F-21-wms-billing-lines-report.webp) | Report Hub lists the Billing lines report. Schedule client filter and Pulse schedule email not checked (Pulse needs RESEND_API_KEY). |
| F-22 | FIXED | [ship confirm](shots/F-22-wms-ship-1-select.webp), [shipped](shots/F-22-wms-ship-2-dialog.webp), [Shipments grid](shots/F-22-wms-ship-3-shipments.webp) | Shipped SO010842 end to end. Shipments shows "Held: Customer email is turned off on this server". Nit: the long Held text spills into the next column. Older seeded rows show a plain No. |
| F-23 | FIXED | [Warehouse ops menu](shots/F-23-wms-orders-allocate-menu.webp), [after Allocate](shots/F-01-wms-order-after-allocate.webp) | Orders list > Warehouse ops > Allocate ("Reserve stock now; create the picking job later") moved SO010846 to Ready to pick with no picking job. |
| F-25 | PARTLY FIXED (as recorded) | [Receive](shots/F-25-wms-po-receive.webp) | Receive items has a "Case weight (lb)" field. Billing by case weight is still to do. |
| F-26 | FIXED | [reasons](shots/F-26-wms-rma-items-step.webp), [step 3](shots/F-26-wms-rma-step3.webp) | 14 return reasons (was 6). Step 3 takes a custom RMA code (GLOW-RET-0001 shows in the summary) and has a Restock when received switch. RMA not created. |
| F-30 | FIXED | [Locations](shots/F-30-wms-locations.webp) | New location shows next to More on a populated Locations list. |
| F-34 | FIXED | [order Other actions](shots/F-34-wms-order-other-actions.webp) | Create label is on the order page menu. |
| F-35 | CAN'T FULLY VERIFY | [Return orders](shots/F-35-wms-return-orders.webp), [Work orders](shots/F-35-wms-work-orders.webp) | Demo counts differ by status (All lines 16, Completed 6), so the "All equals Completed" case does not occur here. |
| F-36 | FIXED | [search zzzz](shots/F-36-wms-wo-search-zzzz.webp) | "No work orders match" with Clear filters and no table header above it. |
| F-37 | FIXED | [Dashboard](shots/F-37-wms-dashboard.webp), [Help menu](shots/F-37-wms-help-menu.webp) | No setup banner on a working Dashboard. Help menu has Setup guide. |
| F-38 | FIXED | [Products](shots/F-38-wms-products.webp), [Work orders](shots/F-35-wms-work-orders.webp), [Return orders](shots/F-35-wms-return-orders.webp) | Default columns: Products about 10, Work orders 10, Return orders 12. |
| F-40 | FIXED | [Users](shots/F-40-wms-users.webp) | No "Never". Note: Last sign-in is blank even for the admin who just signed in. |
| F-42 | PARTLY FIXED | [bill detail](shots/F-42-wms-bill-detail.webp), [location detail](shots/F-19-wms-location-detail.webp) | Bill detail hides zero fees ("3 fees had no billable activity and came to 0. Show them"). Location detail still lists Mezzanine / aisle / rack, ABC code and Print & apply on packing. Other F-42 screens not checked. |
| F-51 | FIXED (UI) | [Shipping methods tab](shots/F-51-wms-shopify-shipping-methods-tab.webp) | Shopify connection has a Shipping methods tab to map a method to a carrier service. Needs a live Shopify order to prove the mapping. |
| F-54 | FIXED | [order page](shots/F-54-wms-download-billing-charges.webp) | Download billing charges on SO010842 saved SO010842-billing-charges.csv and showed "Billing charges downloaded". |
| F-56 | FIXED | [channel list](shots/F-58-wms-shopify-channel-list.webp) | Last order shows 12/09/2026 10:35 AM instead of "None yet". |
| F-57 | PARTLY VERIFIED | [store detail](shots/F-57-wms-shopify-row-click.webp) | Store detail lists Recent runs with counts and an "All channel history" link. Clicking a run row was not tried. |
| F-58 | FIXED | [store detail](shots/F-57-wms-shopify-row-click.webp) | Clicking the store row opens a detail panel, not the Edit dialog. |
| F-59 | FIXED | [/fulfillment/orders](shots/F-59-wms-fulfillment-orders.webp) | Opens Shipment orders instead of a 404. |
| F-60 | FIXED | [Shipped list](shots/F-60-wms-shipped-tracking.webp) | Full tracking numbers, for example 1ZKS14350351043299 (18 characters) and 9400111402744353011356 (22). |
| F-61 | FIXED (order panel) | [order Shipping panel](shots/F-01-wms-kit-order-after.webp) | Order shows Carrier "KitStak Sandbox", Service "UPS Ground", not "UPS · UPS Ground". Label panel tag not checked. |
| F-62 | FIXED | [Connect store](shots/F-62-wms-connect-store-drawer.webp), [Warehouse tab](shots/F-62-wms-shopify-warehouse-tab.webp) | Connect store says "Next: link a location to a warehouse" before you save. |
| F-63 | FIXED | [Configuration tab](shots/F-63-wms-shopify-configuration-tab.webp) | Each method says "Minimum 5 minutes." |
| F-64 | FIXED | [SKU mapping tab](shots/F-64-wms-shopify-sku-mapping-tab.webp) | SKU mapping tab lists unmapped store SKUs with a KitStak product picker. |
| F-68 | FIXED (WMS page) | [client page](shots/F-68-wms-client-detail.webp) | Apex Threads shows Connected apps: Projects, Pulse, and Link to CRM. The CRM queries against a real CRM database are a live check. |
| F-70 | CAN'T VERIFY LOCALLY | [app switcher](shots/F-70-wms-app-switcher.webp) | Locally each app link follows its own URL (CRM 3100, WMS 3000). Production needs URL_CRM and URL_WMS checked in deploy/secrets.env and a redeploy. |
| F-03, F-04, F-15, F-16, F-24, F-74, F-75 | NOT RUN | none | Return Station receive and quarantine, putaway conflict, work order sourcing and kit label printing need longer warehouse flows than this pass covered. F-04 and F-03 are P0 and should be next. |
| F-47, F-48, F-49, F-50, F-52, F-53, F-55 | CAN'T VERIFY LOCALLY | none | Need a live Shopify store (cancel, edit, refund, totals, kit import, token error). The demo stores run on a simulated feed. |

## Pulse and Projects

Checked Dec 9, 2026 on a local build of main (commit 711e74b) with the seeded demo data, browser time zone America/Chicago. Orgs: KitStak (admin@kitstak.io) and Northwind Robotics (Maya Chen), whichever had the data for the item.

| ID | Verdict | Evidence | Notes |
| --- | --- | --- | --- |
| F-08 | FIXED (control); money match needs prod | [edit dialog](shots/F-08-pulse-job-edit-revenue-source.webp) | Edit job has "Revenue comes from: This job's price / The warehouse bill" with "Pick one, so revenue is never counted twice." The Glow Co. four-app revenue match can only be checked on prod data. |
| F-10 | STILL NEEDS WORK | [Home](shots/F-10-pulse-home-northwind.webp), [Programs](shots/F-18-pulse-programs-northwind.webp), [Home programs card](shots/F-10-pulse-home-northwind-programs-card.webp) | Programs shows MAHCO "At risk" ("Need a look 1"), and the Home Programs card gives it an amber dot, but the Home header says only "6 jobs need you. 12 alerts are open." with no "1 program is losing money or at risk" link. Home counts program jobs by job stats (J-1042 is on_track there); the Programs page rates health from program alerts. The two rules disagree. |
| F-18 | FIXED | [Jobs note](shots/F-18-pulse-jobs-northwind.webp) | Jobs list ends with "3 programs are tracked under Programs. DUDE on J-1041, GLOVE on J-1040, MAHCO on J-1042." with links. |
| F-27 | STILL NEEDS WORK (partly fixed) | [Log work](shots/F-27-pulse-log-northwind.webp) | Fixed: J-1041 units show "Synced" (locked) with "Units for this job come from builds in Projects. Type your crew's hours here." Still open: Scrap, Rework and Overtime columns still show on every row. |
| F-31 | FIXED | [Alerts](shots/F-31-pulse-alerts-after-target-30.webp), [job after target change](shots/F-31-pulse-job-J1015-after.webp) | Changed J-1015's target to 30% and opened Alerts without pressing Check now: alerts_checked_at moved from 16:09 to 16:28 UTC on page load, and the job read "a little under your 30% target". Alerts quote the job's own target ("Your target is 30%"). The demo has no "Margin under a number" rule, so that rule's job target path was not exercised in the UI. Target put back to 18%. |
| F-41 | FIXED | [job detail](shots/F-41-pulse-job-detail-J1019.webp), [Profit](shots/F-41-pulse-profit.webp), [Projects view switcher](shots/F-66-projects-APX-overview.webp) | Job KPI row is Revenue, Cost, Profit, Job margin. Profit has one Time tab. Projects shows one "Board" view switcher, not six view tabs. The hero card still repeats margin beside the forecast profit. |
| F-65 | FIXED (locally) | [Money in](shots/F-65-pulse-job-money-in-from-wms-bill.webp), [overview](shots/F-65-pulse-job-overview-from-wms-bill.webp) | Set J-1015 (Apex) to "The warehouse bill": WMS bill lines arrived as daily revenue ($6,383, Nov 23 to Dec 9). Copy issue: the same page still says "Earned revenue comes from the work log" under Invoices. Reverted to the job price. Glow Co. orders and tracking need prod. |
| F-73 | CAN'T VERIFY LOCALLY | none | Needs the prod DUDE J-26137 data. A local dry run of `programs:cancelled-builds northwind-robotics` ran cleanly: "No line holds output of a cancelled build." Still to do: run it on prod (dry run, then `--apply --credit-closed`). |
| F-66 | FIXED | [overview](shots/F-66-projects-APX-overview.webp), [dialog](shots/F-66-projects-link-pulse-job-dialog.webp) | Profit panel has "Link a Pulse job", which opens a picker of the client's Pulse jobs. |
| F-67 | FIXED | [Client 360](shots/F-67-projects-client360-warehouse.webp) | Warehouse section lists recent orders by code and status (SO010851 Ready to Pack and so on), plus late receipts. It does not show tracking numbers or label cost. |
| F-69 | FIXED | [Projects at 7:05 PM CT](shots/F-69-projects-home-7pm-chicago.webp), [CRM at 7:05 PM CT](shots/F-69-crm-home-7pm-chicago.webp) | Browser clock set to Dec 9, 7:05 PM Chicago (Dec 10 in UTC). Both homes show "Wednesday, December 9". |
| F-71 | CAN'T VERIFY LOCALLY | none | Demo DUDE tasks have valid keys (a0, a1...). The bad z00022 and z00023 keys are only in prod. Check DUDE-22 and DUDE-23 live. |
| F-72 | FIXED | [preview](shots/F-72-projects-quick-add-build-preview.webp), [created](shots/F-72-projects-quick-add-build-created.webp) | "build 50 tee bundle L WO1462 fri" on the TEES test program created TEES-84 "Tee bundle L · WO1462 · Dec 11". The test build is still in the local demo. |
| F-44 | STILL NEEDS WORK (forms fixed) | [form task](shots/F-44-projects-form-task-linked-records.webp), [recipe on](shots/F-44-projects-deal-won-recipe-on.webp), [project made](shots/F-44-projects-list-after-deal-won.webp) | Forms: a public form answer naming SO010851 made REQ-10, and Linked records shows "SO010851 · WMS order". Deal won: turned on the "Deal won, start the work" recipe and moved the deal Orion Components to Won. The wake event was queued at once but sat for over 3 minutes, until a Projects page load drained it, and project OCDA appeared 3 seconds after that page load. With nobody in Projects, this still waits for the 5 minute cron. Recipe turned off again. |
| F-29 (Projects) | FIXED (name); client part not checkable | [wizard](shots/F-29-projects-new-project-deal-prefill.webp) | Picking a deal in New project (template "Client onboarding") renamed the project to the deal "Pinnacle Aerospace · Robot-as-a-Service plan" (key PARA). The Northwind demo has no CRM account linked to a client, so client prefill could not be shown. With "Blank project", a name has to be typed at step 2 before the deal is picked, so the name prefill never applies. |

## CRM

Checked on the local dev stack (main at 711e74b, seeded Northwind Robotics demo org, signed in as Maya Chen, browser in America/Chicago).

| ID | Verdict | Evidence | Notes |
| --- | --- | --- | --- |
| F-11 | FIXED | [before](shots/F-11-crm-won-deal-link-pulse-job.webp), [after](shots/F-11-crm-after-link.webp) | Won deal "Gripwell Safety Supply · Glove kitting program" with no job offers "Jobs for this client are already in Pulse" with Link J-1077 and Link J-1040; "New Pulse job instead" is second. Link J-1077 worked: Profit tab then shows "Job from this deal" J-1077 and the chip reads "Job J-1077". |
| F-12 | FIXED | [before](shots/F-12-crm-before-stage-change.webp), [stage picker](shots/F-12-crm-stage-picker.webp), [after Won](shots/F-12-crm-after-won.webp), [account pipeline](shots/F-12-crm-account-pipeline-value.webp), [deals board](shots/F-12-crm-deals-board.webp), [pipeline page](shots/F-12-crm-pipeline.webp) | Pinnacle Freight deal moved Lead 10% "This quarter" to Won: probability became 100%, forecast 280,000, group "Closed won". Pinnacle account Pipeline value now 0 (its two deals are won and lost). Field reads "Deal value, monthly". Pipeline page counts 66 open deals. Next step text is not cleared on Won (still "Demo for night-shift supervisors"). |
| F-28 | FIXED (connected records); CAN'T VERIFY LOCALLY (Industry address) | [account card](shots/F-28-crm-account-connected-records.webp) | Driftwood Freight Connected records lists each contact and deal once (Contacts 2, Deals 4, onboarding 1, renewal 1). The Industry address data is a manual production fix; demo data is clean. |
| F-39 | FIXED | [Home](shots/F-39-crm-home.webp), [Help > Setup guide](shots/F-39-crm-home-guide-open.webp) | No "All set" card and no "Start from a template" on a normal Home visit. ?guide=open shows the finished checklist with a close button. Recently visited cards stay by design (the fix only dropped empty groups). |
| F-43 | FIXED (new boards, funnel); existing boards unchanged by design | [new Deals board](shots/F-43-crm-new-deals-board.webp), [create dialog](shots/F-43-crm-new-deals-board-dialog.webp), [Sales Dashboard](shots/F-43-crm-sales-dashboard.webp), [My work](shots/F-43-crm-my-work.webp) | A new Deals board from the template shows 10 columns with Timeline, Next step, Source and Last updated hidden (Hide 4). Funnel says "Reached this stage" with "N here now"; Won 42 here now matches the 42 deals in Closed won. The seeded Deals board still shows 15 columns (existing boards keep theirs). |
| F-69 | FIXED | [Home at 11 PM Chicago](shots/F-69-crm-home-date-after-utc-midnight.webp) | Browser clock set to Dec 10 05:00 UTC (Dec 9 11 PM Chicago, 9 PM LA, Maya's saved zone). Home says "Wednesday, December 9", not the UTC date. |
| F-46 KS-06 | FIXED | [new Deals board](shots/F-43-crm-new-deals-board.webp) | Sample deals installed with owner Maya Chen and values $48,000 and $18,000. |
| F-46 KS-10 | FIXED | [2 selected](shots/F-46-KS10-crm-two-selected.webp), [after rename](shots/F-46-KS10-crm-after-rename.webp), [1 selected, renamed](shots/F-46-KS10-crm-one-selected-renamed.webp) | Selection count stays right after an inline rename: 2 stays 2, 1 stays 1. |
| F-46 KS-11 | CAN'T VERIFY LOCALLY | None | Needs a brand new workspace that installs the Sales CRM template; the demo org's guide is already 100%. |
| F-46 KS-12 | FIXED (action); recipes still have no email recipe | [action list](shots/F-46-KS12-crm-automation-actions.webp), [recipe search "email"](shots/F-46-KS12-crm-recipes-email-search.webp) | New automation > Add an action lists "Send email" under Communicate. Searching the 28 recipes for "email" finds none. |
| F-46 KS-17 | STILL NEEDS WORK | [64 selected, Delete in bar](shots/F-46-KS17-crm-contact-selected.webp) | Clicking Delete in the bulk bar deleted all 64 selected contacts at once with no confirm dialog (Undo toast only, per bulk-bar.tsx). Rows were restored afterwards through the app's bulk restore API (124 contacts again). |
| F-46 KS-21 | CAN'T VERIFY LOCALLY | [automations page](shots/F-46-KS12-crm-automation-send-email.webp) | Badge flicker is timing based; on each load Board automations showed a steady 4. Not reproducible from code per the fix list. |
| F-29 (CRM part) | STILL NEEDS WORK (partly fixed, as recorded) | [won deal chips](shots/F-12-crm-after-won.webp) | After Won the deal shows "Won · no program yet" and "Won, no Pulse job yet · New job" chips, but nothing prompts to create or link the WMS client. Matches the fix list's still to do. |

Retest side effects in the local demo data: Pinnacle Freight · Inspection drones (phase 2) is now Won, Gripwell Safety Supply · Glove kitting program is linked to Pulse J-1077, and a "Retest Deals Dec 9" board was added to Sales CRM.

Outside CRM scope: the Gripwell won deal still shows a "1 program · $12,260 this month" chip, which is the program revenue F-08 says CRM should not show.
