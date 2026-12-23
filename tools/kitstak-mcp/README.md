# KitStak MCP server

Lets Claude look things up across KitStak: the WMS (customers, orders, inventory, kits,
work orders), the CRM (boards of leads, contacts, accounts, deals), Projects (projects and
tasks) and the organization itself (modules, team). **Read only, unless you add an API
token**: then it can also read Pulse, Crew and Ledger and change CRM, Projects, Pulse, Crew and Ledger data, as you, through those apps. One server
instance works for one organization.

It lives outside the pnpm workspace (`tools/`, its own `package-lock.json`) so it does not
change the root lockfile or trigger any app build or Vercel deploy.

Books and People are not covered yet.

## Tools

The server offers direct database tools for apps the role can read and the organization
can use. Full and view-only plans allow reads. Missing entitlements, manual revocations
and organization switches that disable the app block reads. Each call checks again
in the same database snapshot as the data. A connected client may still list a tool
after access ends, but calling it fails. Reconnect to discover newly available apps.

| Tool                       | What it answers                                                                   |
| -------------------------- | --------------------------------------------------------------------------------- |
| `whoami`                   | Which organization and apps this server reads                                     |
| `org_overview`             | Licensed modules and team members (name, title, role)                             |
| `wms_list_customers`       | 3PL customers (WMS clients): contacts, billing plan, status                       |
| `wms_list_warehouses`      | Warehouse buildings                                                               |
| `wms_search_orders`        | Orders by status (or `open`), client, warehouse, dates, text; `late_only`         |
| `wms_get_order`            | One order (by code or store order #) with its lines                               |
| `wms_order_status_summary` | Order and unit counts by status, optionally per client, with late counts          |
| `wms_search_products`      | SKUs by SKU, name or barcode; `kits_only`                                         |
| `wms_get_inventory`        | On hand, allocated, available, damaged, open order qty; per warehouse or location |
| `wms_low_stock`            | Active SKUs at or below reorder point                                             |
| `wms_get_kit`              | Kit bill of materials, component availability, how many kits could be built       |
| `wms_list_work_orders`     | Kitting work orders                                                               |
| `crm_list_boards`          | CRM boards with kind, workspace and item count                                    |
| `crm_search_items`         | Records by text, board, kind or group, with readable field values                 |
| `crm_get_item`             | One record with fields, subitems, linked records and latest updates               |
| `projects_list`            | Projects and Programs (`kind`) with status, health, owner, dates and task counts  |
| `projects_search_tasks`    | Tasks and Program builds (`kind`) by project, status, assignee, due date or text  |
| `projects_get_task`        | One task (e.g. `OPS-42`) with description, subtasks and comments                  |

With `KITSTAK_MCP_API_TOKEN` set to a token that may change CRM data:

| Tool                   | What it does                                                             |
| ---------------------- | ------------------------------------------------------------------------ |
| `crm_get_board_fields` | A board's columns (with labels) and groups, as the token sees it (reads) |
| `crm_create_items`     | 1 to 100 records on a board, all or none                                 |
| `crm_create_subitem`   | A subitem under a record                                                 |
| `crm_update_item`      | Changes a record's name or fields; shows before and after                |
| `crm_move_item`        | Moves a record to another group of its board                             |
| `crm_archive_item`     | Archives a record, or brings it back                                     |
| `crm_add_update`       | A plain text update (comment)                                            |
| `crm_create_board`     | A board with no records                                                  |
| `crm_add_column`       | A column                                                                 |
| `crm_add_labels`       | Labels on a status or dropdown column; never removes one                 |
| `crm_add_group`        | A group (stage)                                                          |

With a token that may change Projects data:

| Tool                                                    | What it does                                                                 |
| ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `projects_get_fields`                                   | A project's statuses, sections, labels, milestones and custom fields (reads) |
| `projects_create_project`, `projects_update_project`    | Projects                                                                     |
| `projects_archive_project`                              | Archives a project, or brings it back                                        |
| `projects_create_tasks`                                 | 1 to 100 tasks, all or none                                                  |
| `projects_update_task`, `projects_set_task_labels`      | Tasks                                                                        |
| `projects_add_comment`, `projects_log_time`             | Comments and time on a task                                                  |
| `projects_add_dependency`, `projects_link_record`       | Links between tasks, and to CRM or WMS records                               |
| `projects_add_setup`                                    | A status, section, label, milestone or custom field                          |
| `programs_list`, `programs_get`                         | Programs with variants, prices, charges and schedules (reads)                |
| `programs_get_builds`, `programs_get_output_sheet`      | Builds and a day's output (reads)                                            |
| `programs_create`, `programs_update`                    | Programs                                                                     |
| `programs_update_settings`                              | Unit names, work days, targets                                               |
| `programs_add_variants`, `programs_update_variant`      | Variants                                                                     |
| `programs_retire_variant`                               | Retires a variant, or brings it back                                         |
| `programs_set_variant_price`                            | The price of one variant from a day on                                       |
| `programs_draft_price_card`, `programs_edit_price_card` | A draft price card; nothing is billed from it                                |
| `programs_publish_price_card`                           | Publishes a draft: it decides what is billed                                 |
| `programs_add_charge`                                   | A one time charge or credit                                                  |
| `programs_add_schedule`, `programs_change_schedule`     | Schedules; pause, resume or end one                                          |
| `programs_plan_builds`, `programs_update_build`         | Planned builds                                                               |
| `programs_cancel_builds`                                | Cancels builds, or brings them back                                          |
| `programs_log_output`                                   | What was built on a day                                                      |

With a token that may change Pulse data (Pulse has no database tools, so the reads need the token too):

| Tool                                                                                    | What it does                                                                          |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `pulse_get_setup`, `pulse_list_clients`, `pulse_list_items`                             | Sites, job types, labor classes and rates, services, clients, items (reads)           |
| `pulse_list_jobs`, `pulse_get_job`                                                      | Jobs, and one with its prices, plans and numbers (reads)                              |
| `pulse_list_entries`, `pulse_get_day`                                                   | Work, time, materials, costs, revenue, services; a day's log (reads)                  |
| `pulse_save_client`, `pulse_save_site`, `pulse_save_job_type`                           | Adds one, or changes one                                                              |
| `pulse_save_labor_class`, `pulse_save_item`, `pulse_save_service`                       | Adds one, or changes one                                                              |
| `pulse_save_labor_rate`                                                                 | A dated rate; the dry run says what it does to hours already logged                   |
| `pulse_create_job`, `pulse_update_job`, `pulse_set_job_status`                          | Jobs                                                                                  |
| `pulse_set_job_price`, `pulse_save_job_plan`                                            | A price from a day on; the totals of a quote or budget                                |
| `pulse_archive_job`, `pulse_add_note`                                                   | Archives a job or brings it back; a note                                              |
| `pulse_save_production`, `pulse_save_indirect`, `pulse_save_paid_hours`                 | Work on jobs, time off jobs, paid hours: lists, all or none                           |
| `pulse_save_materials`, `pulse_save_costs`, `pulse_save_revenue`, `pulse_save_services` | The same for money and materials                                                      |
| `pulse_import_columns`, `pulse_import_check`, `pulse_import_rows`                       | What a file needs; checks a file against what is there, saves no records              |
| `pulse_import_save`, `pulse_import_undo`, `pulse_import_discard`                        | Saves the new rows of a checked file; takes them back out within 7 days; drops a file |

With a token that may change Crew data (Crew has no database tools either). Crew is in preview, so the organization must be on its list:

| Tools                                                                                               | What they do                                                                                            |
| --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `crew_get_setup`, `crew_list_people`, `crew_get_person`                                             | Sites, areas, labor classes, agencies, templates, people (reads). Never pay, contact or private details |
| `crew_get_schedule`                                                                                 | A site week as it is being built (read)                                                                 |
| `crew_save_site`, `crew_save_area`, `crew_save_labor_class`, `crew_save_agency`                     | Adds one, or changes one                                                                                |
| `crew_add_people`, `crew_update_people`                                                             | Up to 50 people, all or none                                                                            |
| `crew_save_shift_template`, `crew_add_shifts_from_templates`, `crew_add_shift`, `crew_change_shift` | The working schedule. Nobody is told                                                                    |
| `crew_assign_person`, `crew_assign_crew`, `crew_copy_last_week`                                     | People on shifts, a whole week                                                                          |
| `crew_import_columns`, `crew_import_check`, `crew_import_rows`                                      | What a People file needs; checks a file against what is there, saves nobody                             |
| `crew_import_save`, `crew_import_undo`, `crew_import_discard`                                       | Adds the new people of a checked file; takes them back out within 7 days; drops a file                  |

With a token that may change Ledger data (a preview app too). Nothing is posted to the books and nothing reaches a customer:

| Tools                                                                                  | What they do                                                                |
| -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `ledger_get_setup`, `ledger_list_customers`, `ledger_list_vendors`                     | Accounts, items, tax rates, terms, customers, vendors (reads)               |
| `ledger_list_invoices`, `ledger_get_invoice`                                           | Invoices and credit notes (reads)                                           |
| `ledger_list_journal`, `ledger_get_journal_entry`, `ledger_trial_balance`              | The books (reads)                                                           |
| `ledger_save_account`, `ledger_save_item`, `ledger_save_tax_rate`, `ledger_save_terms` | Adds one, or changes one                                                    |
| `ledger_add_customer`, `ledger_update_customers`, `ledger_save_vendor`                 | Customers (invoice settings of up to 50 at once) and vendors                |
| `ledger_create_invoice_draft`                                                          | A draft, worked out by Ledger. A person sends, changes or deletes it        |
| `ledger_import_columns`, `ledger_import_check`, `ledger_import_rows`                   | What a setup file needs; checks a file against what is there, saves nothing |
| `ledger_import_save`, `ledger_import_discard`                                          | Adds the new records of a checked file (no undo); drops a file              |

Private and shareable CRM boards, closed CRM workspaces and private projects are hidden
unless `KITSTAK_MCP_INCLUDE_PRIVATE=1`.

## How it stays safe

- Every tool runs fixed, parameterized SQL in a `READ ONLY` transaction. Claude never sends SQL.
- The warehouse schema comes from `core.wms_tenants` and is validated with the same
  `^wms(_[0-9a-f]{32})?$` rule the platform uses; `search_path` is pinned per transaction
  (`SET LOCAL`), so it is safe on the Supabase transaction pooler.
- It connects as a dedicated role (`sql/readonly-role.sql`) with `SELECT` on the nine WMS
  tables the tools read (in that one org's schema) and on chosen CRM, Projects and core
  tables. It gets no WMS users, sessions, reset tokens, channel or carrier credentials or
  audit log, no Better Auth sessions or accounts, no API tokens or webhooks, no Stripe ids,
  and only user id, name and title. A test checks these grants. New WMS tables are not
  granted automatically. On startup it refuses any role that can insert, update or delete.
- CRM, Projects and core tables are shared by every org, so the database grant covers all
  orgs' rows there; the server filters every query to its one org (tested).
- `KITSTAK_MCP_CLIENTS` narrows every tool to some clients.
- Writes never use the database. They call the app's own API with a personal token that expires, can be
  revoked in Portal, and can do no more than its owner. These tools never delete a record (they cancel, archive or retire it), except that a Pulse or Crew import can be undone. In the WMS app, a product with no stock and no history can still be deleted from its row menu. Every write is a dry run
  (the real change, rolled back by the app) unless `dry_run: false`, which is refused until a dry run of
  exactly the same change has passed; a save uses that dry run up. The app logs every write against the token.
- The token goes only to `KITSTAK_CRM_URL`, `KITSTAK_PROJECTS_URL` and `KITSTAK_PULSE_URL`, over https, and never follows a redirect. It is never printed.
  A token of another organization stops the server.
- No service role key, no Better Auth secret, nothing from the apps' env.

## Setup (once)

**Upgrading an existing read role** requires `SELECT (org_id, capability, enabled)` on
`core.capability_settings` in addition to the existing grants. For a custom role that
does not read `org_overview`, grant at least `SELECT (org_id, module, status, source)`
on `core.entitlements`. Missing access to either check prevents startup. If row security
filters the settings table the server cannot verify switches and refuses direct reads. Keep existing
schema and table restrictions in place when updating grants.

1. Create the read-only role in Supabase (SQL editor or psql on the direct connection), with
   the org's WMS schema from `core.wms_tenants` (the platform org is `wms`). Add
   `-v skip_crm=1` or `-v skip_projects=1` to leave an app out:

   ```bash
   psql "$DIRECT_URL" -v tenant_schema=wms -v role_password='<strong password>' \
     -f tools/kitstak-mcp/sql/readonly-role.sql
   ```

2. Build:

   ```bash
   cd tools/kitstak-mcp && npm ci && npm run build
   ```

## Connect it to Claude

Claude Desktop (`claude_desktop_config.json`) or any stdio MCP client:

```json
{
  "mcpServers": {
    "kitstak": {
      "command": "node",
      "args": ["C:/path/to/kitstak-platform/tools/kitstak-mcp/dist/index.js"],
      "env": {
        "KITSTAK_MCP_DATABASE_URL": "postgres://kitstak_mcp_ro.<project-ref>:<password>@aws-0-us-west-1.pooler.supabase.com:6543/postgres",
        "KITSTAK_MCP_ORG": "kitstak"
      }
    }
  }
}
```

Claude Code:

```bash
claude mcp add kitstak \
  -e KITSTAK_MCP_DATABASE_URL='postgres://kitstak_mcp_ro.<project-ref>:<password>@aws-0-us-west-1.pooler.supabase.com:6543/postgres' \
  -e KITSTAK_MCP_ORG=kitstak \
  -- node /path/to/kitstak-platform/tools/kitstak-mcp/dist/index.js
```

## Tests

`npm test` always runs the write tool tests (fake apps, no database). The `mcp` job in CI
runs them on each pull request that changes this server, `apps/projects/src/lib` or shared code. The rest
starts the server over stdio and calls every read tool. CI skips it. It needs a Postgres with the
migrations applied in journal order (`apps/crm`, then `packages/db`, `apps/wms`,
`apps/projects`), then `test/fixture.sql` and the role script; see the header of
`test/server.test.ts`. It checks that a second organization's data, private boards and
projects, and other clients never show up, that search text cannot inject SQL, that only
granted apps get tools, that the role cannot read secret tables or Stripe ids, and that a
writable role is refused.

## Later

- Write tools for WMS (docs/integration/AGENT_WRITE_API.md).
- A hosted version inside the WMS app (`/api/mcp`) with Better Auth OAuth, so each user gets
  their own warehouse and client scope instead of one shared read-only role.
- Crew and Ledger tools for each phase as it lands.
