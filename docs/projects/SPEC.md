# KitStak Projects: product + build spec

The fourth KitStak app: a project management system that rivals Asana, Linear, Monday, ClickUp
and Jira, and is simple enough for an 8th grader. Runs standalone or bundled with Portal/CRM/WMS.

## Topology

|                    | Dev                                                                                                               | Prod                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| App                | `apps/projects` (npm `kitstak-projects`), `http://localhost:3400`                                                 | `projects.kitstak.app` (Vercel project `projects`) |
| DB                 | shared Postgres, new schema **`pm`**                                                                              | same Supabase DB                                   |
| Auth               | same Better Auth via `@kitstak/auth` (copy portal's `src/server/auth.ts` pattern; cookie `kitstak.session_token`) | `AUTH_COOKIE_DOMAIN=.kitstak.app`                  |
| Entitlement module | `projects` (add to `core.entitlements` CHECK, `@kitstak/db` schema, `@kitstak/entitlements` MODULES)              |                                                    |

Local dev DB (already migrated + seeded): `postgres://postgres@localhost:5432/kitstak`.
Shared `BETTER_AUTH_SECRET` is in `/var/lib/kspg/secret`; every app has `.env.local` (gitignored).
Logins: `admin@kitstak.io` / `KitStak-Demo-2026!` (org `kitstak`), `maya@northwind-robotics.example` / `Northwind-Demo-2026!` (org `northwind-robotics`).
Start Postgres if down: `su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /var/lib/kspg/data -l /var/lib/kspg/log -o '-p 5432 -k /tmp' start"`.

## Stack (match portal + CRM exactly)

Next.js 16.4.5 App Router (read `node_modules/next/dist/docs/` first: this Next has breaking changes; `proxy.ts` not middleware), React 19.3, Tailwind 4 via `@tailwindcss/turbopack`, `@kitstak/ui` tokens.css + theme + logo + app-switcher, Drizzle + pg via `@kitstak/db/client-pg`, zod 4, lucide-react, radix, cmdk, `@dnd-kit/*` (CRM uses it), vitest. Look and feel MUST match CRM/portal: same tokens, typography, density, sidebar shell, top bar with app switcher, org switcher, user menu, theme toggle, command palette (Cmd+K).

## Data model (`pm` schema, org-scoped by `core.organization.id`, uuid PKs, timestamptz, soft delete)

- `pm.spaces` (team/department grouping, color, icon)
- `pm.projects` (space, name, key e.g. `OPS`, description rich text, status: planning/active/on_hold/completed/archived, health: on_track/at_risk/off_track, owner, start/due, color, icon, `crm_customer_id` -> core.customers, `crm_item_id` (CRM deal/account item), `wms_ref` jsonb, template flag, archived_at)
- `pm.project_members` (role owner/editor/commenter/viewer)
- `pm.statuses` (per-project workflow columns: name, category todo/in_progress/done/cancelled, color, position)
- `pm.sections` (list grouping)
- `pm.tasks` (project, number per project -> `OPS-42`, title, description, status_id, priority urgent/high/medium/low/none, assignee, reporter, start_date, due_date, estimate_points, estimate_minutes, parent_task_id (subtasks), position (fractional string rank), milestone flag, completed_at, labels, custom field values jsonb, `links` to CRM/WMS)
- `pm.task_dependencies` (blocks / blocked_by)
- `pm.labels`, `pm.task_labels`
- `pm.custom_fields` (text/number/select/multiselect/date/person/checkbox/currency/url)
- `pm.comments` (markdown, @mentions, reactions), `pm.attachments`
- `pm.activity` (immutable audit/event log: who did what, before/after)
- `pm.time_entries` (timer + manual)
- `pm.notifications` (inbox: mention, assign, due soon, status change, comment) + `pm.watchers`
- `pm.milestones`, `pm.goals` (OKR style with key results + progress rollup from projects)
- `pm.saved_views` (per project/user: type board/list/table/timeline/calendar/workload + filters/sort/group JSON)
- `pm.automations` (trigger -> conditions -> actions, "When status changes to Done, notify owner")
- `pm.templates` (project templates: Product launch, Client onboarding, Warehouse go-live, Sprint, Event, Marketing campaign)
- `pm.integration_links` (task/project <-> `crm_item` | `crm_account` | `core_customer` | `wms_order` | `wms_work_order` | `wms_receipt` | `wms_count` with cached title/status/url)
- `pm.forms` (intake form -> creates task)

Migrations live in `apps/projects/drizzle` with its own runner (pattern: `packages/db/scripts/db-migrate.ts`, own table `drizzle.__kitstak_projects_migrations`, enable RLS on every table, never `drizzle-kit push`). Entitlement CHECK change goes in a new `packages/db/drizzle` migration.

## Product surface (all must be real, working, persisted)

1. **Home / My work**: greeting, today/overdue/upcoming, my tasks across projects, recent projects, inbox preview. "New task" lives in the top bar only (on Home and My work it starts assigned to you).
2. **Inbox** (notifications) with read/unread, archive, filters (a filter with nothing in it is not drawn) and a reading pane once an item is picked.
3. **Projects directory** (portfolio): cards + table, health, progress, owner, due, filters; create from blank or template (wizard).
4. **Project views** (tabs, each saveable): Overview (description, health, milestones, progress, members, linked CRM/WMS), **Board** (drag between status columns, swimlanes by assignee/priority, WIP counts), **List** (grouped sections, inline edit, drag reorder, multi-select bulk edit), **Table** (spreadsheet: columns incl. custom fields, sort/filter/group, inline edit), **Timeline/Gantt** (bars drag/resize, dependencies arrows, milestones, today line, zoom day/week/month), **Calendar** (month/week, drag to reschedule), **Workload** (per assignee capacity), **Files**, **Activity**.
5. **Task detail** (side drawer + full page, URL addressable `/p/OPS/42`): title, rich description, status, assignee, dates, priority, labels, custom fields, subtasks with progress, dependencies, attachments, comments with @mentions + reactions, activity history, time tracking timer, watchers, CRM/WMS links, copy link, duplicate, move, delete with undo.
6. **Quick add everywhere** with natural language ("Call Acme tomorrow !high @maya #sales").
7. **Command palette** Cmd+K (navigate, create, search tasks/projects), keyboard shortcuts (`c` create, `/` search, `j/k` navigate, `?` help sheet).
8. **Goals** (OKRs) with progress rollups. **Dashboards/Reports**: burndown/burnup, velocity, status distribution, overdue, workload, cycle time; portfolio rollup.
9. **Automations** builder (8th-grader simple sentences), **Templates**, **Intake forms**.
10. **Search** global; **filters** builder; **bulk actions**; **undo** toasts; optimistic UI; realtime-feeling refresh.
11. **Settings**: project settings (statuses workflow editor, labels, custom fields, members), workspace settings, notifications prefs.
12. **Onboarding**: first-run guided tour + empty states that teach, sample project, helpful tooltips. Plain language everywhere.
13. Responsive (works on phone), accessible (keyboard, ARIA, focus rings, contrast), light/dark.

## On-screen text and noise

`docs/design/UI-NOISE.md` is the contract for every page. How Projects applies it:

- The top bar "New task" button is app chrome: secondary, never crimson. A page or a project view does not repeat it. A page's own create button ("New project", "New goal", "New cycle") is its primary; while a list is empty, the empty state carries that button instead of the header.
- A project's or program's tab is its heading: the `h2` inside Files, Activity, Triage, Cycles, Variants, Schedule and Linked is for screen readers only. "Log output" is the primary on a program's Overview and Builds; the other program tabs have their own primary.
- Numbers say their scope: "My open tasks" and "Done by me this week" (Home) against "All open tasks" and "Done by everyone this week" (Dashboards). The status donut counts open and done tasks and says so.
- The weekly average and the typical time to finish live on their charts. A chart with one point and a per person list with one person are not drawn (`report-visibility.ts`).
- Totals, search and filters wait for enough rows: three automations, three goals, six tasks in My work. They stay while a filter is in use.
- The getting-started ring counts the steps in the list; the optional program step sits under it.
- Shortcuts are listed behind `?`, not on the pages.
- The company we work for is "Client" ("Client 360", "Client" fields, columns and filters). A CRM account stays "CRM account"; the person or store a warehouse order ships to stays "customer". Money from Pulse is "Profit". Forms open with "New", submit with "Create", and "Add" puts a thing inside another.

## Integrations (deep, two-way, graceful when a sibling app is not licensed)

- **CRM**: link a project to a CRM account/deal (picker that reads `crm` schema items for the org); "Create project from deal" (button in CRM item panel -> opens Projects with prefilled template); CRM item panel shows linked projects/tasks + progress; task chips show live CRM item status.
- **WMS**: link tasks to WMS orders, work orders/kitting jobs, receipts, counts (read `wms` schema directly via shared DB); WMS order/work-order pages show "Project tasks" panel + "Create task"; templates like "Warehouse go-live" and "Client onboarding" pull the `core.customers` client.
- **Portal**: launcher tile "KitStak Projects", setup-guide steps, product stats (open tasks, projects at risk), command palette entry.
- **App switcher** (`packages/ui/src/app-switcher`): add `projects` app (id, name "KitStak Projects", descriptor "Projects, tasks and timelines", icon); every app passes its URL + entitlement.
- Shared clients: `core.customers` picker (the screen word is "Client"). Shared people: `core.member` of the active org.
- Integration reads go through `apps/projects/src/server/integrations/{crm,wms}.ts` with feature detection (if schema/table absent or not entitled, hide UI, never crash).

## Quality bar

Typecheck + lint clean, vitest unit tests for domain logic (NL quick-add parser, rank ordering, rollups, automations engine, permission checks), Playwright e2e smoke. Every button does something. No placeholder pages, no lorem ipsum, no TODOs. Seed script `pnpm --filter kitstak-projects db:seed` creates rich realistic data for both seeded orgs (spaces, ~8 projects, ~150 tasks, comments, goals, automations, CRM + WMS links to the real seeded CRM/WMS rows).

## Brand pack (required)

Assets in `apps/projects/public/brand/` (see `BRAND-README.txt`):

- `kitstak-icon-projects.svg` (+ 512/1024 PNG): the Projects app mark (three staggered bars, red `#C8102E` / pink `#D65A6E`). Use as favicon (`src/app/icon.svg` / `icon.png` / `apple-icon.png`), the sidebar/top-bar product mark, the Portal launcher tile icon and the `projects` entry in the shared app switcher.
- `kitstak-loader-projects.svg`: animated loader (respects reduced motion). Use for route `loading.tsx` states, full-page loads and long actions instead of generic spinners.
- Brand colors: Red `#C8102E`, Pink `#D65A6E`, Navy `#0A1628` (text on light), Cream `#F5F1E8` (text on dark). Logo font Bebas Neue (+0.0485em letter spacing). Keep consistent with the shared `@kitstak/ui` tokens.

### Sibling app icons (same brand pack)

- CRM: `apps/crm/public/brand/kitstak-icon-crm.svg` (+512/1024 PNG), a funnel of three centered bars (red, pink, red).
- Portal: `apps/portal/public/brand/kitstak-icon-portal.svg` (+512/1024 PNG), a 2x2 grid (red/pink checker).
- Copies of all app SVG marks also live in `apps/projects/public/brand/` and `apps/portal/public/brand/`.
  Use them for each app's favicon/top-bar mark, the shared app switcher entries (`packages/ui/src/app-switcher`, render inline SVG with these exact rects so it works on every origin) and the Portal launcher tiles. - WMS: `apps/wms/public/brand/kitstak-icon-wms.svg` (+512/1024 PNG), two red shelves with pink boxes.

### Logo font

Bebas Neue (SIL OFL) lives in `packages/ui/src/fonts/` (woff2 + ttf + OFL-LICENSE.txt, license must ship with it). Use only for logo lettering / wordmarks (`KITSTAK PROJECTS`, etc.) with `letter-spacing: 0.0485em` and `font-kerning: none`, via an `@font-face` in `@kitstak/ui` (`font-display: swap`). Body/UI text stays on the existing token fonts.

### Loaders (all apps)

Animated SVG loaders (reduced-motion safe) per app: `apps/crm/public/brand/kitstak-loader-crm.svg`, `apps/wms/public/brand/kitstak-loader-wms.svg`, `apps/portal/public/brand/kitstak-loader-portal.svg`, `apps/projects/public/brand/kitstak-loader-projects.svg`, plus the KitStak company loader `kitstak-loader-kitstak.svg` in every app's `public/brand/` (use it for auth/sign-in and cross-app handoff screens). Use as `<img src="/brand/..." width="64" height="64" alt="Loading">` in `loading.tsx` and long-running states instead of generic spinners.
