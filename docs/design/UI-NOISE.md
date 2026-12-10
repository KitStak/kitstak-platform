# KitStak page noise rules

Five rules that keep every page quiet. They come from the UI noise audit of 2026-11-28 (60 pages in
CRM, WMS, Projects and Pulse). `UI-CLEANUP.md` is the contract for home screens, color and pills; this
file is the contract for every page. When a page drifts from it, the page is wrong.

## 1. One header stack

- A page has at most two header rows above its content: title and actions, then tabs and toolbar.
- **Breadcrumbs only on records.** A page the navigation links to has no breadcrumb: the active nav item
  already says where you are. A record or a nested page keeps a trail to its parent list, without "Home".
- **No restating subhead.** The gray line under a title goes away when it says what the page is. It stays
  only when it carries a fact the page does not show elsewhere (a period, a freshness time, a warning about
  what a setting changes). Text that teaches lives in the empty state.
- **The title and the active tab are one thing.** When the active tab has the same words as the title,
  the tab strip is the header: the `h1` stays for screen readers only, and the tabs share one row with the actions.
  A strip with one tab is not drawn.
- **No button that repeats a tab** or a nav link.

## 2. Nothing at zero

- A status chip with a count of 0 is not drawn, unless it is the active filter. "All" is always drawn while
  there is at least one other chip. If every chip is 0, the row is not drawn.
- A list that is empty with no filter or search shows its empty state alone: no table header, pager,
  bulk actions, column picker, chips or footers.
- A list that is empty because of a filter keeps its filters and says so, with a "Clear filters" action.
  The words for the two cases are different: "No return orders yet" and "No return orders match".
- A pager is drawn only when there is more than one page.
- Bulk actions are drawn only when something is selected.
- An empty group has no column header row and no footer. A sum footer is not drawn when there is nothing to sum.

## 3. One primary button

- At most one crimson button is on screen per page (dialogs and drawers count separately).
- While the empty state is showing, its button is the primary and the header does not repeat the action.
  Once the list has rows, the header has the primary and the empty state is gone.
- An action in the app top bar ("New task", "Log work") is a secondary button, so the page's own primary is the only
  crimson one. It is not repeated on the page. The page in question
  keeps its own create button only if it creates a different thing.
- Rows and cards never have primary buttons. A grid of cards uses secondary or outline buttons.
- More than two header actions go into a "More" menu, with the primary and one secondary left out.

## 4. No number twice

- A number in a summary sentence, a hero or a table total does not also get a card.
- Rows keep their values. A list, table or history shows the same columns on every row, even when a card next to it
  shows one of those numbers.
- A KPI card for 0 or $0 is not drawn when 0 means "nothing yet". It stays when 0 is the answer to a question
  people ask every day ("Overdue 0" may go, "Orders to pack 0" on the pack screen may stay). If every card
  would go, the row is not drawn.
- A chart with one point is not drawn. A chart has no sentence that reads its own values back.
- A leaderboard with one row at 100% is not drawn.
- Two numbers on screen that look like the same thing must be the same number, or their labels must say how they
  differ ("My open tasks", "All open tasks").

## 5. One word for each thing

Screen words. Code names, URLs, table names and API fields do not change.

| Thing                                                                         | Word                        | Not                                                                                        |
| ----------------------------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| The company we do work for (`core.customers`, `wms.clients`, `pulse.clients`) | Client                      | Customer, Account, 3PL customer                                                            |
| A company record in the CRM pipeline                                          | Account                     | Client, Customer. A CRM screen that shows the linked warehouse or Pulse record says Client |
| The person or store an order ships to (WMS only)                              | Customer                    | Client                                                                                     |
| Where a workspace, app or person is configured                                | Settings                    | Administration, Admin, Preferences                                                         |
| Money in minus cost on jobs                                                   | Profit                      | Job profit, Profit on jobs. The company total is always "Company profit"                   |
| Work sold on top of a job                                                     | Extra services              | Profit by service                                                                          |
| WMS orders to ship                                                            | Shipment orders             | Order backlog, Orders (as a page name), Backlog orders                                     |
| Shipment orders not shipped yet                                               | Open orders                 | Unfulfilled orders, Backlog orders, Total orders                                           |
| Done WMS orders                                                               | Shipped and canceled orders | Shipped & Canceled Orders                                                                  |
| WMS kitting work                                                              | Work order                  | Job, Create kit. A WMS "Job" is only a picking job (wave)                                  |
| A Pulse unit of work                                                          | Job                         | Work order                                                                                 |
| The carrier                                                                   | FedEx                       | Fedex, FEDEX                                                                               |

Verbs:

- **New** opens the form that makes a record: "New deal", "New work order", "New shipment order", "New RMA".
- **Create** is only the submit button inside that form: "Create work order".
- **Add** puts a thing inside another thing: "Add line", "Add user", "Add column", "Add to job pool".
- Titles, tabs, navigation, buttons and headings are sentence case. Acronyms and product names keep
  their capitals (LP, RMA, ATP, SKU, 3PL, VAS, FedEx).

Plurals go through a helper that knows the word. Never `${noun}s`.

Pulse money states (On track, Heads up, At risk, Losing money, Not enough data) and Projects health (On track, At risk,
Off track) are two different scales and both stay. `docs/integration/ONBOARDING.md` owns setup step titles.
