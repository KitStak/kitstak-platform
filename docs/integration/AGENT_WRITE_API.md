# Agent write access: token API for CRM, Projects and Pulse, and MCP write tools

Status: steps 1 to 3 live (2026-12-01), step 4 built (section 11). Plan of 2026-11-27. Owner: platform. Goal: let Claude create and change Team1 records in CRM, Projects and Pulse during the migration, through each app's own rules, from the existing KitStak MCP server (`tools/kitstak-mcp`).

Decided with the user 2026-11-27:

- Writes go through each app's API, never straight to the database. The read-only role stays read only.
- In scope: CRM, Projects (with programs) and Pulse. WMS is out of scope for now.

---

## 0. What exists today

| App      | Outside writes today                                                                                                                                                    | Auth                                                                                                                                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CRM      | 113 write route files under `apps/crm/src/app/api/**` (`withApi`)                                                                                                       | Cookie session, or a personal API token `Authorization: Bearer ks_live_...` from `crm.api_tokens` (SHA-256 hash, org bound, scopes, expiry, revoke, `last_used_at`). `apps/crm/src/server/services/admin-token-auth.ts`. |
| Projects | 3 write routes. Every other change is a server action: `apps/projects/src/server/actions/*.ts`, each `runAction(zodSchema, input, (data, ctx) => domainFn(ctx, data))`. | Cookie session only (`getApiContext`, `requireActionContext` in `src/server/session.ts`).                                                                                                                                |
| Pulse    | 16 write routes, mostly the CSV import (`/api/v1/import/**`: create, check, commit, undo). Everything else is a server action, same `runAction` shape.                  | Cookie session only.                                                                                                                                                                                                     |

The actions already hold the validation schemas and call the domain layer, which does numbering, activity, ledger refresh, bridge events and the plan gate. The plan reuses them as they are.

Not related: the `logiwa-to-kitstak` and `kitstak-bulk-entry` skills point at a different product (`kitstak.app`, another Supabase project). They are not used here.

---

## 1. Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                         | Why                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| W1  | One platform token, `core.api_tokens`, works in every app. Issued and revoked in Portal settings by the person it belongs to. Format `ks_pat_` plus 32 random bytes base64url; only the SHA-256 hash is stored. The prefix differs from CRM's `ks_live_` so every app can tell the two kinds apart before any lookup.                            | One token for the MCP, not one per app. Portal is the one app every org has.           |
| W2  | A token carries app scopes: `crm:read`, `crm:write`, `projects:read`, `projects:write`, `pulse:read`, `pulse:write`. A write scope does not grant more than the owner's own role: every request still runs the app's normal permission checks as that person.                                                                                    | A token can only ever do what its owner could do in the UI, and less when scoped down. |
| W3  | Tokens are bound to one org, expire (default 30 days, max 90), and can be revoked at once. The token value is shown once at creation.                                                                                                                                                                                                            | Migration access should not outlive the migration.                                     |
| W4  | CRM keeps `crm.api_tokens` working and also accepts `core.api_tokens` with a `crm:*` scope, on the routes that opt in (section 9).                                                                                                                                                                                                               | No break for tokens people already made.                                               |
| W5  | Projects and Pulse get one endpoint each: `POST /api/v1/agent/{action}`, token only (no cookie), dispatching to an allowlist of existing actions (section 3). Each entry names the action's own zod schema and domain function. Nothing outside the allowlist is reachable.                                                                      | Same checks as the UI with no copy of business rules. A new action is opt in.          |
| W6  | Every agent write is recorded: the app's normal activity row (actor is the token owner, source `api_token`), plus one `core.api_token_events` row (token, app, action, target ids, ok or error, time).                                                                                                                                           | You can see and undo what the agent did.                                               |
| W7  | No hard deletes through the agent endpoints. Archive, cancel and soft delete actions are allowed where the app has them.                                                                                                                                                                                                                         | Mistakes during a migration stay recoverable.                                          |
| W8  | Every write action takes `dryRun: true`: it validates and returns what would change, writes nothing. The MCP write tools default to a dry run on the first call of a batch.                                                                                                                                                                      | Check one before running many, the rule the migration skills already follow.           |
| W9  | Rate limit per token: 600 writes a minute per app, and bulk entries count each record.                                                                                                                                                                                                                                                           | A loop cannot flood production.                                                        |
| W10 | The MCP server keeps its read tools on the read-only database role, and adds write tools that call the apps over HTTPS with the token (`KITSTAK_MCP_API_TOKEN`, app URLs in env). The write tools appear only when a token is set and its scopes include that app's write. Claude Code asks you before each write tool call unless you allow it. | Reads stay fast and safe; writes go through the apps.                                  |

---

## 2. Token service (`@kitstak/db/api-tokens`, built in step 1)

- Migration `packages/db/drizzle/0012_core_api_tokens.sql`: `core.api_tokens` (id, org_id, user_id, name, token_hash unique, token_prefix, scopes text[] with a CHECK on the six scopes, expires_at not null and at most 90 days after created_at, revoked_at, revoked_by, last_used_at, created_at) and `core.api_token_events` (id, token_id, org_id, app, action, dry_run, ok, error_code, target jsonb, at). RLS on with no policies, like every core table.
- `packages/db/src/api-tokens.ts`, raw `sql` over a structural executor like `record-links.ts`, so every app calls it with its own driver:
  - `createApiToken(db, { orgId, userId, name, scopes, days })` returns the token once. Only active members; at most 20 live tokens per person per org.
  - `authenticateApiToken(db, authorizationHeader, { app, level })` returns `{ tokenId, orgId, userId, scopes }` or throws UNAUTHENTICATED or FORBIDDEN. Hash lookup; not revoked, not expired; owner still an active member (no `deactivated:` role) and not switched off (`core.sign_in_blocks`); write implies read. No cache. `last_used_at` at most once a minute, awaited (the pool wedge note in CRM).
  - `listApiTokens`, `revokeApiToken` (owner, or an org owner or admin), `recordApiTokenEvent`.
- Portal: Settings, "API tokens" (`/settings/api-tokens`, also in the account menu): make a token (name, apps the plan includes, read only or read and change, 7 to 90 days) with a sign in from the last 15 minutes, shown once with Copy; list with state, scopes, dates and last use; revoke with a confirm. People see their own tokens; org owners and admins see and revoke everyone's.

## 3. Projects and Pulse agent endpoints

`apps/{projects,pulse}/src/app/api/v1/agent/[action]/route.ts`:

1. Token only: refuse a request with a cookie and no bearer header ("Use an API token for this endpoint.").
2. `authenticateBearer` with the app; require `{app}:write`.
3. Build the app context from the token owner and org (`buildContext` with a session shaped principal, the way CRM builds one), so permissions, plan gate and money visibility are the person's own.
4. Look the action up in `agent-actions.ts`; parse the body with its schema; run its domain function; return `{ data }` or the app's error shape. `dryRun` runs the schema and the domain's own validation in a transaction that is rolled back.
5. Write the `core.api_token_events` row.

Allowlist, first cut (migration needs; each name is an existing action):

| App      | Actions                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Projects | projects: create, update, archive · tasks: create, create many, update, move, set done, comment, add time · structure: statuses, labels, milestones · programs: create (wizard payload), update settings, variants (generate, add, update, retire), price card (save draft, publish), one time charges, schedules, builds (plan, update, cancel), output (log), month close is left out · links: add, remove |
| Pulse    | clients, sites, labor classes, labor rates, job types: create and update · jobs: create, update, set status · production and labor log rows: add, update · revenue and cost entries: add, update · import: create, check, commit, undo (the existing CSV import, for history) · link a program                                                                                                               |

CRM needs no agent endpoint: the MCP calls its existing routes with a `crm:write` token (section 9 lists them).

## 4. MCP write tools (`tools/kitstak-mcp`)

- New env: `KITSTAK_MCP_API_TOKEN`, `KITSTAK_CRM_URL`, `KITSTAK_PROJECTS_URL`, `KITSTAK_PULSE_URL`. The token lives in `~/.kitstak-mcp/.env`, which you fill in, like the database URL.
- Tools are typed per record, not "run any action": `crm_create_item`, `crm_update_item`, `crm_add_update`, `crm_create_board`, `crm_add_column`, `projects_create_project`, `projects_create_tasks`, `projects_update_task`, `projects_comment`, `programs_create`, `programs_set_variants`, `programs_publish_price_card`, `programs_log_output`, `pulse_upsert_client`, `pulse_create_job`, `pulse_set_labor_rate`, `pulse_import_csv` (create, check, then commit only with `confirm: true`), and so on as the allowlist grows.
- Each tool takes `dry_run` (default true for the first call in a session for that tool) and returns the record ids and links it made.
- Startup: read the token's scopes from each app (CRM: `GET /api/v1/platform-token`, behind that app's own rate limit, plan and role checks) and offer only the write tools it allows. Refuse to start write tools if the token's org is not `KITSTAK_MCP_ORG`.

## 5. Security review (before merge)

Run the security reviewer on each PR. Points to check:

- No cookie path into the agent endpoints (CSRF).
- Token compare is a hash lookup; the raw token is never logged, stored or returned after creation.
- Cross org: a token for org A gets 404 on org B records, in every app (tests).
- Scope and role both apply: a `projects:write` token of a viewer cannot write.
- Money fields stay hidden for people without money access (Projects A10, Pulse rules).
- Allowlist test: every agent action name maps to an existing action; nothing else answers.
- Revoked and expired tokens fail at once (no cache).

Carried forward from the step 1 security review (2026-11-27), for the app endpoints in steps 2 to 4:

- Each app checks its own plan entitlement on every token request. `authenticateApiToken` checks the token, the person and the scope, not the plan, so an org that loses an app still holds tokens that name it.
- Rate limit by IP before calling `authenticateApiToken`: any well formed `ks_pat_` string costs one database read.
- Changing or resetting a password does not revoke tokens (the usual personal token trade off). Revoke them in Settings, API tokens. Leaving, being deactivated or being switched off does revoke them, for good (0012 triggers).
- `target` in `core.api_token_events` holds ids and counts only, never request bodies.

## 6. Tests

- `@kitstak/db/api-tokens`: issue, authenticate, expire, revoke, scope checks, membership and switch off, the per person limit, `last_used_at` throttle, cross org refusal (done in step 1).
- Projects and Pulse: db tests for each allowlisted action through the agent route (happy path, validation error, permission denied, dry run writes nothing, event row written), and cross org refusal.
- CRM: a core token with `crm:write` works on an item route; with `crm:read` it is refused on a write.
- MCP: tool list follows scopes; dry run default; errors come back readable; end to end on the seed org.

## 7. Build order (each its own PR)

1. `core.api_tokens` and events, `@kitstak/db/api-tokens`, Portal token screen. (Security review.)
2. CRM accepts core tokens. MCP CRM write tools. You can start migrating CRM records here.
3. Projects agent endpoint and allowlist; MCP Projects and program tools.
4. Pulse agent endpoint and allowlist; MCP Pulse tools, CSV import first (history).
5. Turn on for Team1: you create a token in Portal with the scopes you want and paste it into `~/.kitstak-mcp/.env`.

Estimate: steps 1 and 2 are the larger part (new auth); 3 and 4 are mostly the allowlist and tests.

## 8. Not in this plan

- WMS writes.
- A hosted MCP with OAuth sign-in (the read server's README "Later" item). The token approach here is the step before it.
- Deletes, month close and reopen, plan and billing changes, user and role management through the agent.

---

## 9. Step 2 as built: CRM (2026-12-01)

Code: `apps/crm/src/server/services/platform-token-model.ts` (rules), `platform-token.ts` (token, log, dry run), `apps/crm/src/server/api.ts` (`withApi`), `tools/kitstak-mcp/src/{crm-api,crm-values,tools-crm-write}.ts`.

- **Opt in per route.** A `ks_pat_` token is refused, before any lookup, on every route that does not set `platformToken: { level }`. The list is frozen in `platform-token-routes.test.ts`. This also closes a gap that permissions alone would leave: some CRM writes ask only for a read permission (favorites, notifications, making a Projects project from a deal).
- **Allowed.** Read: boards, columns, groups, records, subitems, updates, workspaces, members. Write: make a board, column, group, record (one or many), subitem, update; change a record; move it between groups; archive and restore; add labels. No delete, no move to another board (it drops values), no sharing, people, settings, import or export.
- **Grant** = the token's scope, and the permissions for that scope, and the owner's own role, and the plan, and the org's IP allow list.
- **Restore** also brings back a record from the trash, as it does in the CRM, so a token can undo a delete someone made. An overwritten value stays in the record's activity.
- **Password.** While the owner must choose a new password (an administrator set one), their platform tokens do not work.
- **Dry run.** Header `x-kitstak-dry-run`: the real handler runs in a transaction that is always rolled back, so it finds what the real write would refuse. The answer carries `meta.dryRun: true`, and the MCP does not believe a dry run without it. The header with anything but a platform token on a write route is refused, so it can never turn into a real write. A value that is not plainly off counts as on.
- **Limits.** 1,200 lookups a minute per IP before the database is asked; 600 a minute per token, where every write request counts as one (refused ones too, so a bad loop cannot flood the log) and a bulk create counts its records. Token reads have their own limit and do not use up the owner's. All are per server instance, like every CRM limit.
- **Log.** Real writes commit with their `core.api_token_events` rows (route, IDs and result). Dry runs and refusals are logged afterward on a best-effort basis. Rate-limit refusals are excluded. The database keeps the first six permission denials and first six other failures per token per rolling minute across all services. Successful dry runs have a separate limit of 60 log entries per token per rolling minute, with at most 12 for any one app and action within that total. The limit applies only to audit storage. Committed writes stay individually logged. Core records token authentication at most once per minute. Read and discovery denials share the Core permission log budget of up to six per actor, organization and app per rolling minute. When a concurrent request already holds that audit lock, Core skips the duplicate entry without waiting. The permission refusal still applies.
- **Changed from W6.** `crm.activity_log` has no source column, so CRM activity shows the token's owner as the actor; the event row is what ties a change to a token.
- **Automations, notifications and webhooks** run as they do for the same change in the CRM. Turn off a board's automations before a large import if they should not fire.
- **New endpoints.** `GET /api/v1/platform-token`. `POST /api/v1/cells/boards/{boardId}/columns/{columnId}/labels` adds labels and never removes one (the existing `PUT` replaces the whole list). `POST /api/v1/boards` takes `empty: true` (no example rows).
- **MCP.** `KITSTAK_MCP_API_TOKEN` and `KITSTAK_CRM_URL` (default `https://crm.kitstak.app`, https only). Write tools appear only for a `crm:write` token of the server's own organization; a token of another organization stops the server. Every tool is a dry run unless `dry_run: false`, which is refused until a dry run of exactly the same change has passed. A save uses that dry run up, so repeating it needs a new one.

---

## 10. Step 3 as built: Projects and Programs (2026-12-01)

Code: `apps/projects/src/server/agent/` (allowlist, guards), `src/server/operations/` (what the screens and the endpoint both run), `packages/db/src/agent/` (endpoint and unit of work, shared with Pulse since step 4), `packages/db/src/api-token-write.ts` (shared with the CRM too), `tools/kitstak-mcp/src/{projects-api,projects-values,tools-projects-write,tools-programs-write}.ts`.

- **One definition.** The server actions' schemas and handlers moved to `src/server/operations/*`; the action and the endpoint run the same one. An action not in `agent/actions.ts` is not reachable (frozen in `actions.test.ts`).
- **Endpoint.** `POST /api/v1/agent/{action}` takes a platform token and never reads a cookie. `GET /api/v1/agent` says what the token is and may run. Reads a writer needs (`projects.get`, `programs.get`, ...) are actions too, with `projects:read`.
- **Unit of work.** The domain code uses the app's shared `db` handle. Inside an agent write that handle is the write's transaction (`AsyncLocalStorage`), so every domain call, activity row, notification and automation commits or rolls back together. `db.transaction` inside becomes a savepoint, one at a time. Work that outlives the write (an `after()` callback, a detached promise) uses the pool again, so it is not part of a dry run. No listed operation starts any; keep it that way when you add one. The screens are not affected.
- **Dry run** is the real run, rolled back, after the checks the database makes at commit. A real write and its `core.api_token_events` row are one transaction.
- **Refused on purpose:** every delete (taking a link off deletes it, so `links: remove` of section 3 was left out), sharing (visibility, members, owners, private spaces, who may see money), replacing a description (activity does not keep the old text; a token may fill an empty one), a price override on one build, reassigning a build, a project's key, space, settings and linked records, linking a record the owner cannot open, files, month close and reopen, templates, forms, and Pulse (linking or unlinking a job, making one).
- **Money that reaches Pulse.** A program that bills to a Pulse job posts its output, charges and prices to that job, as it does from the screens. So a Projects token can change what a linked job earns, by changing the program.
- **Misspelled fields** are refused. The screens' schemas drop unknown fields without a word, which would make a wrong write look complete.
- **Limits.** As for the CRM (section 9), and two writes of one token at once (each holds a database connection), a schedule line counts as 10 records, a write ends after 30 seconds without progress. Writes end at 60 seconds.
- **Log, password, membership, plan:** as for the CRM (section 9). A batch logs the ids it named or made. Projects has no IP allow list of its own; the CRM's list covers the CRM records Projects shows (F-258).
- **Fixed on the way:** a schedule change that left fields out reset them to the create defaults (days, skipped dates, lead time, holidays). The schedule tab always sends every field, so people were not hit.
- **Not reachable:** `links.add` and `records.link` need the id of a record in another app; the tools take ids, not names.

## 11. Step 4 as built: Pulse (2026-12-01)

Code: `apps/pulse/src/server/agent/` (allowlist, guards, imports, endpoint), `src/server/operations/` (what the screens and the endpoint both run), `src/server/db/unit-of-work.ts`, `packages/db/src/agent/` (the endpoint and unit of work Projects and Pulse share), `tools/kitstak-mcp/src/{pulse-api,pulse-values,tools-pulse-read,tools-pulse-setup,tools-pulse-jobs,tools-pulse-entries,tools-pulse-import}.ts`.

- **Same endpoint.** `POST /api/v1/agent/{action}` and `GET /api/v1/agent` work as in Projects (section 10): token only, the same order of checks, misspelled fields refused, dry run is the real write rolled back, a real write and its event row are one transaction. 24 reads and 41 writes, frozen in `actions.test.ts`.
- **The database guard stays on.** Every action runs inside `withOrg`, so the write's transaction is the plain role `pulse_app` tied to the token's workspace. Only workspace work joins the transaction: `asSystem` work (sibling reads, entitlements) keeps its own connection. The event row lives in `core`, which the plain role cannot write, so `asLoginRole` steps out for that one insert, after `set constraints all immediate`, and back. With two logins (`PULSE_OWNER_DATABASE_URL`) the insert is refused and the write with it: grant the app login `insert` on `core.api_token_events` before turning that on.
- **Reads** show what the token's owner may see. An owner's token sees wages and labor rates.
- **Refused on purpose:** every delete, month close and reopen, day review, settings and cost rules, roles and who may see money, device links and PINs, time clock punches, alerts, goals, reports, sample and purge data; links to CRM, WMS, Projects (a task on a line of work too) and programs, a job's owner (both also through an import column), which site or labor class is the default, the time zone of a site. So "link a program" of section 3 was left out: it binds two apps.
- **History.** Pulse activity keeps the old and new value of almost every field, so a token may change them. Where it does not, it may not: the lines and the note of a plan, the note of a price. Paid hours, a plan and a line of work that are there already need the version they were read with. Changing a cost, a revenue row or a service entry works some fields out again from what is sent, so the edit must say them (job, client and site; hours and material cost): leaving one out is refused instead of moving the entry.
- **Closed months** are refused by the domain and by the database, as from the screens.
- **Imports** are the CSV import center's own steps: create, add rows, check, commit, undo, discard. A token works only on imports a token opened (`API token: ...` in the file name), never on a file a person put in. Opening one clears old unfinished files of tokens only (the screen clears everyone's after a day). `imports.check` is Pulse's own dry run; the steps before the commit only fill the import page. A token's import only adds: one with a row that would change what is there is refused at the commit. Records a file only names (clients, labor classes) are made when the call says so, not by default. Undo works for 7 days and leaves rows alone that changed since.
- **Limits.** As in section 10, with 500 lines of work, 100 other entries and 1,000 import rows in one call; 10 import rows count as one record. Import steps may take 240 seconds a statement and 300 in all, one at a time in a process; all tokens together run at most three writes at once there (Projects too), because each holds a connection of a pool of five.
- **Programs.** A job a program bills to takes its prices and units from the program, and the domain refuses to change them here. All of Team1's programs bill to Pulse jobs.

## 12. Step 5 as built: Crew, and the scopes for Ledger (2026-12-01)

Code: `packages/db/drizzle/0014_core_api_token_apps.sql` (scopes), `packages/db/src/agent/login-role.ts`, `apps/crew/src/server/agent/` (allowlist, people, guards, imports, endpoint), `apps/crew/src/server/operations/`, `tools/kitstak-mcp/src/{agent-api,crew-api,tools-crew-read,tools-crew-write,tools-crew-import}.ts`.

- **Scopes.** Tokens may name `crew` and `ledger`. Since launch (2026-12-02) Portal offers one only when the app is in the organization's plan, and each request still asks the app's own plan gate, so an organization without the app gets 402. A token's scopes are fixed when it is made: an older token needs a new one to name these apps.
- **Same endpoint** as Pulse (section 11), database guard included: plain role `crew_app`, and `asLoginRole` (now shared) for the one log row in `core`. 10 reads and 26 writes, frozen in `actions.test.ts`.
- **Reads** are lists of fields written out in `people.ts`, not the person page: never pay, email, phone, emergency contacts, address, notes, login, PIN or badge state, or activity, even for an owner's token. Company contact details of agencies are shown.
- **Edits are patches.** Crew's own saves clear the fields a form leaves out, so the endpoint fills the rest in from what is there. People, sites and shifts need the version they were read with. Activity now keeps every field such an edit can change; where it does not (the notes of a person, an agency or a shift), a token may not. Notes of a new person are refused too.
- **Refused on purpose:** pay and wages, private details, PINs, badges and logins; roles and settings; agency links and what comes in through them; sending a schedule, shift requests and notices; sample data; which site, labor class or template is the default; the time zone and first day of the week of a site; every delete, archive, remove and clear (an archived Crew row frees its code and has no way back on a screen); a company that another app uses too (`core.vendors` with more kinds than `temp_agency`).
- **The working schedule** only. Nothing a token does tells anyone anything: people read the copy that was last sent, and sending is a person's step in Crew.
- **A name that is there** is refused for a new person unless the call says `sameNameOk`, so a script that runs twice does not add everyone twice.
- **A reason** (`overrideReason`) that puts someone on a shift against a warning is a person's to give.
- **Imports** are the People import's own steps, on imports a token opened only. Pay, emergency and badge columns are refused at every step, agencies must be there first, a file holds at most 1,000 people, and it only adds people. Rows for someone who is there are all answered as `update`, with no word on which fields differ: that would let a file be used to guess an email or a phone. The MCP refuses a header it cannot match instead of leaving it out. Undo works for 7 days, all or nothing, as on the screen. `imports.discard` is new in the domain: there was no way to take a file off the page.
- **Next phases.** When a Crew phase lands, add its actions to the allowlist on purpose, with its line in `actions.test.ts`. Clock punches, approvals and payroll exports stay out.

## 13. Step 6 as built: Ledger (2026-12-01)

Code: `apps/ledger/src/server/agent/` (allowlist, guards, imports, endpoint), `apps/ledger/src/server/operations/`, `tools/kitstak-mcp/src/{ledger-api,tools-ledger-read,tools-ledger-write,tools-ledger-import}.ts`. Scopes are in section 12.

- **Same endpoint** as Crew, database guard included (`ledger_app`). 16 reads and 17 writes, frozen in `actions.test.ts`.
- **Nothing is posted and nothing reaches a customer.** A token may write an invoice draft: no number, no entry, no email. It may not change or delete a draft (activity does not keep its lines), send, edit a sent invoice, void, credit, apply, post or reverse an entry, make a view link, or touch recurring invoices. Those are a person's steps in Ledger.
- **Reads** show what the token's owner may see: an owner's token sees the books. An invoice is answered without its emails, timeline and link views.
- **Edits are patches** with the version they were read with. The patch schemas are written out, because the form schemas turn a missing field into an empty one. Activity now keeps every field of a customer or vendor that an edit can change.
- **Shared rows.** The code, name and phone of a customer belong to every app (`core.customers`), so a token may add a customer but not change those. Once a customer has an invoice that was sent, a token may not change where their invoices go. A vendor that another app uses keeps its shared fields; a token does not add or remove kinds on a vendor, and does not make temp agencies (Crew does).
- **Refused on purpose** too: the type of an account (it moves what was posted), Pulse cost categories and source mappings, defaults, roles, settings, and archiving.
- **Imports** are the setup import's own check and commit, on files a token opened, up to 1,000 rows, and only add. A header that matches no column is refused unless it is named in `leaveOut` (which drops it and its cells). What the import would cut, drop or stop on is refused before the check: cells over 2,000 characters, empty or too wide rows, two customers of one name, and a temp agency by any word the import reads as one. Ledger has no undo for an import. `imports.discard` is new in the domain.
- **Next phases.** When a Ledger phase lands, add its reads and its drafts on purpose. Payments, bills, bank, close and sync stay out until each is decided.
