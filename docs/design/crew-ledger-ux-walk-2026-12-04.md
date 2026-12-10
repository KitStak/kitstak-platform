# Crew and Ledger UI Walk (Team1, live)

Date: 2026-12-04. Scope: every nav area and settings page of crew.kitstak.app and ledger.kitstak.app, signed in as the Team1 owner in Chrome. Method: live drive, read only. Nothing was created or saved in either app during the walk (the 25 Crew people and their start dates were imported earlier in the same session, on purpose).

Limitation: this is UI observation only. No database, API or security audit was done, so "bug" here means what the screen shows, and a few items are marked as suspected where the database would settle it.

Headline: both apps are well built and read clearly, with real empty states, plain language and live links to the other KitStak apps. What holds them back today is setup and data, not design. Crew has people but nothing they can clock in with or be scheduled on, and Ledger is an empty set of books with QuickBooks unable to connect and 8 programs that cannot bill because none has a customer.

## Grades

| App    | Design and UX | Correctness (bugs seen) | Data and setup readiness | Overall |
| ------ | ------------- | ----------------------- | ------------------------ | ------- |
| Crew   | A-            | B-                      | D                        | B-      |
| Ledger | A-            | B                       | F                        | C+      |

The overall grade weights the bugs and the readiness gaps, because both apps are live for Team1. With the data loaded and the bugs below fixed, both would grade A-.

## Crew

### Shell and navigation

Top nav: Home, Schedule, Time, People, Attendance, Plan, More (Time off, Skills, Import, Settings), plus search and command palette, site switcher, Today, notices, help, app switcher, theme and account. Every page is reachable within 2 clicks of Home, well inside a 9 click budget. Search found people by name on the first try.

### Bugs

1. **Labor class counts and filter say 0 people.** Settings lists every labor class with "0 people", and filtering People by either "Team 1 Employee" class returns "0 people shown", yet each person's page shows Labor class "Team 1 Employee". Suspected cause: the People import left labor class empty (the file had no labor_class column) and the person form shows the first option instead of None. Either the default class should be applied on import, or the form should show None honestly.
2. **Duplicate labor classes.** Settings has T1 "Team 1 Employee" (Crew's own, marked Default) and TEAM-1-EMPLOYEE "Team 1 Employee" (from Pulse), and the same pair for TEMP and Temp Employee. The help text says Pulse owns labor classes once it is set up, but Crew's own copies stay editable and stay the default. Every class dropdown shows "Team 1 Employee" twice with no way to tell them apart.
3. **Activity times are in UTC.** A person's Activity tab says "added the person, Dec 4, 2026, 4:34 PM". The import itself ran at 10:34 AM Chicago, and the import page shows 10:34 AM. Activity should use the site or browser time zone.
4. **The plan shows a green "enough people" message while it is incomplete.** Plan says "Every planned day in the next 14 has enough people" on the same screen as "Pick a default shift", "0.00 hours needed" and "1 without a pace" (Dec 7) and "2 without a pace" (Dec 11). With no default shift and no paces, the plan cannot know, so it should say so, not show all clear.
5. **The Home checklist does not tick "Set up the time clock".** A "Front door" time clock link exists, shows as Working and was seen just now, and the phone clock is on, but step 3 on Home is still open.
6. **Site links never made.** Connected apps shows Pulse, Projects, WMS and CRM as Connected and synced at 10:30 AM, but the Team 1 site is "Not linked" to a Pulse site and to a WMS warehouse. Planned builds and work orders depend on that link, so plan rows from WMS and Projects may be missing.
7. **Unlabeled icon buttons.** The More menu items and several icon buttons in Settings (save, add area and the site switcher) have no accessible name, so screen readers and automation see blank buttons.
8. **The wage start date is the import date.** Franky Fuertes's wage shows "From Dec 4, 2026". QuickBooks says that rate started 2026-02-06, so labor cost estimates for anything before today have no wage.
9. **Week start is set two ways.** General settings say the week starts on Sunday for new sites, while Team 1 starts on Monday. That is correct behavior but confusing; label the org setting "Default week start for new sites".

### Missing data (Crew)

| Item                                | State today                                                   | Where it can come from                                                                         |
| ----------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Email for all 25 people             | Empty                                                         | 8 are workspace members with team-01.com emails, and Crew already knows them in the Login list |
| Phone and emergency contacts        | Empty                                                         | QuickBooks employee export (the connector cannot read contact info)                            |
| Login links                         | None, so no phone clock or My work                            | Link the 8 workspace members (Bryan, Chris, Franky, Josh, Lauren, Mike, Shelly, Tyler)         |
| Kiosk PINs and badges               | None, so nobody can clock in at the Badge only kiosk          | Print PIN slips, or switch the kiosk to PIN                                                    |
| Labor class                         | Empty or unclear (bug 1)                                      | Site default class or Pulse class                                                              |
| Usual area                          | Production, Shipping and Receiving and Ecomm all show 0 usual | You decide                                                                                     |
| Lead                                | None for anyone (QuickBooks has no managers)                  | You decide                                                                                     |
| Wages for salaried people           | 8 salaried people have none                                   | Left out on purpose (your call)                                                                |
| Overtime exempt                     | Not set for anyone                                            | QuickBooks does not expose it; likely the salaried people                                      |
| Shift templates and a default shift | None, so the schedule and plan cannot work                    | Needs to be entered                                                                            |
| Target paces                        | None                                                          | Pulse job paces, or entered                                                                    |
| Labor rules                         | Not saved, Federal by default                                 | Confirm Federal for Texas and save                                                             |
| Time off balances                   | None, and PTO and Sick both use a balance                     | QuickBooks has sick and vacation balances per person, and Crew has a balance import            |
| WMS user links                      | 25 of 25 not linked                                           | Matched by email, so it needs the emails above                                                 |
| Geofence for the phone clock        | No fence                                                      | Site coordinates                                                                               |

### What Crew does well

Empty states explain the feature and carry the next button (Time, Attendance, Time off, Skills, Plan). The People import is excellent: column mapping, a full check before anything saves, a clear new versus changed count, and undo. Pay is hidden from leads by the server, and the copy says so. The Plan pulls a won CRM deal (Frida 2026 Q4 WMT trays) in as work coming, which is real cross-app value. The person page has hub tabs (Schedule, Time, Attendance, Time off, Skills, Pay, Activity) with an audit trail.

### Suggested improvements (Crew)

- Put a data completeness card on Home and People: "25 people, 0 with email, 0 with PIN, 0 with a labor class", each opening a filtered list or a bulk action (pattern F).
- Add bulk edit on People for area, labor class, lead and overtime exempt, since the list already has selection boxes.
- On "Add your shift templates first", add the Add template button right in the empty state (it only says what to do today).
- After a People import, offer the next steps on the result page: print PINs, link logins, set labor class (patterns A and C).
- Let the People import take an effective date for wages, or default it to the start date.

## Ledger

### Shell and navigation

Top nav: Home, Invoices, Collections, Bills, Expenses, Bank, Close, More (Customers, Vendors, Payments, Journal, Reports, Import and export, Settings), plus a New invoice button, search, notifications, help and app switcher. Everything is within 2 clicks. The More menu items have labels and icons, unlike Crew's.

### Bugs

1. **The QuickBooks connector cannot connect, and it shows server internals.** Settings, Accounting tool, says the server is missing QBO_CLIENT_ID, QBO_CLIENT_SECRET, QBO_REDIRECT_URI and LEDGER_INTEGRATION_KEY, and it names those environment variables to the customer. It needs the keys set in Vercel, and the copy should say "QuickBooks is not available yet, contact KitStak support" without the variable names.
2. **Programs cannot bill.** Invoices, From program, lists 8 programs (Big Face, Bulletpoint, DUDE Wipes Heat Shrink, Explore Scientific, FOAM, Mahco Display Builds, Mahco Ecommerce, Ultra Glove), each saying "No customer picked yet", but the Draft November and Draft December buttons are still enabled. They should be disabled with a "Pick a customer first" link.
3. **"From Pulse" says all clear when it cannot know.** It reads "Every Pulse job with a customer is billed up to date". With only 3 Ledger customers, most jobs likely have no customer, so the screen should count the jobs left out for having no customer.
4. **A test customer in production.** ZTEST Test Client is in the live customer list and in the invoice customer picker.
5. **"4 of 5 included people have a role" does not add up.** The page lists 8 people and 4 roles. If the 5 is a seat count, say "4 of 5 seats used".
6. **The Journal date filter takes typed text.** From and To are plain fields with a YYYY-MM-DD hint, while every other date in Ledger uses a date picker.
7. **Some empty states have no create button.** Bills ("No bills to pay") and Vendors ("No vendors yet") explain what to do but give no button in the empty state, unlike Invoices, Payments and Close.

### Missing data (Ledger)

| Item                                           | State today                                                                        | Where it can come from                                           |
| ---------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Opening balances, open invoices and open bills | None, and every report and card shows $0.00                                        | Import and export, Move from QuickBooks                          |
| Customers                                      | 3 (DUDE Wipes, Frida Baby, ZTEST), none with an invoice email                      | Add from CRM, and the program list shows at least 6 more         |
| Program to customer links                      | 0 of 8                                                                             | Invoicing settings on each program                               |
| Items                                          | None, so invoice lines cannot start from an item                                   | QuickBooks product and service list, or entered                  |
| WMS operation and program fee mapping          | All 11 unmapped                                                                    | Needs items first                                                |
| Vendors                                        | None, including temp agencies (Crew reads approved agency hours against them)      | QuickBooks vendor list                                           |
| Tax rates                                      | None                                                                               | Needed only if Team1 charges sales tax                           |
| Company profile                                | No logo, address or payment instructions, so invoice PDFs would print without them | Settings, General                                                |
| Bank statements                                | Checking and Company card never reconciled                                         | Statement import (CSV, OFX, QFX)                                 |
| Chart of accounts                              | Ledger's default chart, not Team1's QuickBooks chart                               | Chart import, or the account match step once QuickBooks connects |
| Ledger roles                                   | Chris Harrison, Franky, Josh and Tyler have no access                              | You decide                                                       |

### What Ledger does well

The copy explains the accounting in plain words ("A mistake is fixed by a reversing entry, never an edit"). Reports are complete for a small 3PL (P&L, balance sheet, trial balance, aging, 1099, earned versus billed, close pack, audit log), keep filters in the address and export CSV. Invoices from WMS, Pulse and programs are first-class buttons. The guarded chart of accounts marks the accounts Ledger depends on and blocks archiving them. The Move from QuickBooks walkthrough is the right on-ramp.

### Suggested improvements (Ledger)

- Make Home's "Getting started" a real checklist with progress: company profile, customers with emails, items, programs linked, opening balances, first statement (pattern C).
- On Customers, flag rows with no invoice email and offer "Fill from CRM" in bulk.
- On From program, group the programs with no customer at the top behind one "Link customers" action.
- Hide the ZTEST customer, or show test data with a clear badge.
- Pair "Draft" buttons with a preview count of the lines they would create.

## Cross-app observations

The two apps share a look, a shell and a voice, which is a real strength. Both apps depend on the same missing links: people emails (Crew to WMS and logins), customers (Ledger to programs, Pulse and CRM) and the site link (Crew to Pulse and WMS). One cross-app "Setup health" page in Portal listing these gaps would fix most readiness grades faster than any single screen change.

## Verification

Crew areas covered: Home, Today, Schedule, Shift templates, Time, People list, person page (Overview, Pay, Activity), Attendance, Plan, Target paces, Time off, Skills, Import, Settings, Labor rules, Time clocks, Connected apps. Ledger areas covered: Home, Invoices, New invoice, From Pulse, From program, Collections, Bills, Expenses, Bank, Close, Customers, Vendors, Payments, Journal, Reports, P&L, Import and export, Settings (index, General, Chart of accounts, Items, Tax, People and roles, Accounting tool, Connected apps). Not opened: Crew Agencies, Requests and Export; Ledger Recurring, Estimates, Payment terms, Numbering, Reminders, Approvals, Close checklist and Sample data. No console errors were logged on the Ledger pages checked. Click budget: every destination was within 2 clicks of Home in both apps.
