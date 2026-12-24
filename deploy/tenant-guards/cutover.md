# T-06 restricted database cutover

This is the post-migration procedure for an isolated Preview. No production activation is implied.
The production change requires a separate Tier 1 release under [DIRECTIVE §6.10](../../docs/architecture/DIRECTIVE.md#610-production-access-without-a-person).

## Preconditions

- Identify the target from the approved Preview project reference before connecting. Use PostgreSQL 16+
  with a separate provisioning connection that owns the tables and can administer roles. Never give this
  connection to a runtime. Confirm that all seven schema migrations are current, including Core 0038.
- Verify the target and all warehouse mappings. No unclassified app tables, ambiguous personal assets or
  orphaned tenants may receive blanket access. Add new tables to the explicit runtime registry only after
  reviewing their scope. Rows with null organization IDs are inaccessible to workspace roles.
- Inventory existing memberships and grants. Refuse existing unmanaged roles, conflicting policy names,
  inherited owner privileges, broad default grants, unexpected schema owners or publicly writable schemas.
  Keep workers paused while credentials and service readiness are changing.
- On a disposable migrated database run
  `pnpm --filter @kitstak/config-matrix exec tsx scripts/service-isolation.ts`.
  This uses synthetic workspaces and rolls back. Run the full database matrix as well.

## Rehearse workspace selection and invitations

On a disposable local database only, after applying all guards, use the CI step
"T-06 request isolation on recycled connections" in `.github/workflows/ci.yml`.
It uses a local provisioning login to build fixtures and then switches to service logins.
Run the organization tests for both Auth and Billing. Verify that the outbound sender is
stubbed. Test with the current billing permissions as well as the legacy roles.

On protected Preview, use two synthetic owners from different organizations for each service.
Check that each membership list includes only authorized organizations. Read and select the
owner's own workspace, then attempt to read and select the other workspace. Expect an access
denial for both foreign requests. Inspect the session immediately after denial and confirm
the original workspace is still active. Re-select it and check the session again. Sign out
both owners even if a check fails. A successful sign-in alone cannot detect a missing actor
during an organization switch.

## Provision once per target and after schema changes

From repository root, with the owner connection configured through libpq's secure service mechanism,
apply the files as one transaction. Never send connection details to logs.

```sh
psql -X -v ON_ERROR_STOP=1 --single-transaction \
  -c "set local lock_timeout='3s'" -c "set local statement_timeout='90s'" \
  -f deploy/tenant-guards/stage.sql -f deploy/tenant-guards/runtime.sql \
  -f deploy/tenant-guards/bootstrap.sql -f deploy/tenant-guards/lookups.sql \
  -f deploy/tenant-guards/work-queues.sql \
  -f deploy/tenant-guards/portal.sql -f deploy/tenant-guards/wms.sql \
  -f deploy/tenant-guards/preflight.sql
```

Repeat on the rehearsal database and compare effective grants and policies. The scripts replace named
policies and preserve existing credentials. Reapply wms.sql after each new warehouse schema and before
activating the corresponding tenant. Service logins must never run provisioning or migrations.

A lock timeout or a deadlock (SQLSTATE 55P03 or 40P01) means another session, such as an autovacuum, held
a table. The run is one transaction, so nothing of it is kept, and the same command can be run again.
`runtime.sql` locks each table before it changes the table's grants, so an autovacuum gives way to it
(F-227). `wms.sql` relies on those locks. When it is run again on its own, use `--single-transaction` there
too, and run it again if it ends in a deadlock.

Create separate high-entropy credentials in the target secret manager for kitstak_portal, kitstak_crm,
kitstak_projects, kitstak_wms, kitstak_crew, kitstak_pulse and kitstak_ledger. Set expiry, renew ahead
of expiry and use an encrypted channel. Each login starts without a password. Assign each project's
Preview DATABASE_URL the matching transaction-pool username (including provider suffix) on port 6543.
Remove migration and legacy reader URLs from runtime configuration. Redeploy each protected Preview
from the reviewed revision. Verify the actual session_user and current_user, membership restrictions and
row_security_active on both pooled and direct connections. Verify that no service owns tables, can become
the owner, has BYPASSRLS, or inherits kitstak_auth.

## Runtime and validation

The authenticated server supplies membership and tenant context. A transaction sets core.org_id and
the corresponding app settings. Scope lasts for that transaction only. Warehouse handles select an
active registered schema. Cross-app bridges run with the same organization. A service may explicitly
switch to kitstak_auth for identity bootstrap before scope exists. This grants access to global sign-in
and exact public-handle lookups. Only set core.actor_id to a verified user ID. The auth role can then
discover that actor’s own memberships and active organizations and remember their last selection.
Team, invitation, membership and organization administration requires workspace scope. Keep this path out of business
queries. Role separation protects against accidental missing filters and reused connections. It depends
on the server validating membership before setting scope.

Check each protected deployment with two synthetic workspaces. Verify login, own reads, allowed writes,
denied foreign reads and writes, pooled reuse after commit and rollback, worker dispatch, sign-out,
and failed permission checks. Check warehouse schemas independently. Review database errors, blocked
queries, application health and latency. Record deployment IDs, revisions, test counts and sanitized
screenshots. Do not capture auth headers, customer data or connection strings.

## Stop and recovery

On wrong login, missing policy, unexpected visibility, grant failure or timeout, pause affected traffic
and workers. Before commit, roll back the whole transaction. After commit, disable the affected login,
drain pooled sessions and restore the previously verified restricted build and matching secret version
or repair the grant and redeploy. Keep RLS enabled. Never retry as the owner. Restrict access until all
checks pass again. For first cutover with no known guarded build, leave the service paused.

Before any future production switch, rehearse on a fresh isolated restore with integrations disabled.
Inventory existing policies and grants for reversal, retain a recoverable backup, rehearse the reverse
procedure and follow the independent review, recorded evidence and approval requirements in §6.10.
Production uses its own reviewed release and its own credentials.

## Protected diagnostic codes

The runner logs only the failing stage and SQLSTATE. In runtime.sql the last three digits identify
the one-based position in the role loop (auth, scoped, portal, crm, wms, projects, pulse, crew, ledger)
or table loop (registered schemas, ordered by schema and relation in C collation).

- K1 indicates a service role mismatch, K2 a guard mismatch and K3 unexpected ownership or membership.
- K4 indicates an unregistered table, K5 a missing Core policy, K6 missing UUID scope and K7 disabled RLS.
- K8 rejects a relation that cannot safely be isolated. KA rejects an unexpected table shape. K9001 rejects an incomplete registry.

Stop on any failure. Confirm the object against the target inventory before remediation. Keep raw
errors, database URLs and credentials out of CI logs. A failed guard transaction leaves the separately
committed schema migrations in place.

### Protected Preview exception

The protected driver sets a transaction-local flag for the original K4149 incident. The catalog
position is diagnostic only. The historical migrations on the guarded-workflows branch at
`48e23cb4` define four optional relations outside the current application registry.

- CRM 0012 creates `crm.workflow_activity`.
- Projects 0012 creates `pm.workflow_updates`.
- Ledger 0026 and 0027 define `ledger.workflow_reviews` and its policies. The guard revokes
  Ledger's existing CRUD grant on this table, including UPDATE from its default privileges.
- Ledger 0023b creates `ledger.retired_bridge_events` only when retired events exist.

For each present relation, check the qualified name, ordered column names and types, owner, RLS,
dependencies and a single validated organization foreign key. The existing organization deletion
cascade still applies. Do not delete data or run the historical migrations on the hosted target.
Reject every other unregistered table, unexpected grant or missing required table. No service
receives grants on isolated objects. The restrictive false policy covers all 14 service, guard,
authentication and scoped roles. CRM and Projects grant ordinary application writes directly to
their own service logins to avoid broadening older directory and personal reader access.

Inspect the isolated object as the provisioning owner using the catalog query below. Review its
migration history before classifying or removing it. Keep the deny policy until a reviewed migration
replaces it. Production provisioning must use the strict default and resolve all drift before cutover.

```sql
SELECT polrelid::regclass FROM pg_policy WHERE polname = 'runtime_quarantine';
```
