# T-06 tenant isolation and rollout

### Guarded Preview

After guarded-preview.sql, apply deploy/tenant-guards/personal-timestamps.sql
in synthetic Preview. Drizzle supplies updated_at on recent visit upserts and
favorite moves. Without column permission even a first visit fails with 42501.
Keep the actor and workspace policies. Do not grant table-wide UPDATE.
The rollback in the script restores the earlier privileges and the write failure.

PR 376 follow-up. Apply deploy/tenant-guards/directory-actor.sql after
guarded-preview.sql on the synthetic Preview database. This adds SELECT on
pm.spaces and a restrictive actor policy on pm.favorites for ks_pm_directory.
The earlier directory build does not bind an actor, so it sees no stars after
this change. Use the updated build for the directory. Authentication and
the personal writer are unchanged. Older environments keep their existing
behavior. The directory preflight rejects a missing actor policy or write grants.

With two temporary favorites for the same project, the original directory
login saw two rows without an actor and one other user's row with an actor.
After the policy it saw zero, zero and its own one row. A different organization
returned zero. Both fixtures rolled back. CRM board, column and workspace detail
reads also use the restricted directory connection on this branch.

[V-018](VERIFICATION.md#v-018-personal-records-plan-enforcement-and-validation) covers the branch
`preview/guarded-workflows`. The four login roles in deploy/tenant-guards/guarded-preview.sql
were created without passwords, then provisioned separately with temporary credentials in
branch-scoped WORKSPACE_READER_URL and PERSONAL_WORKSPACE_URL settings. Both settings are
required on that branch. Renew before December 16 at 00:00 UTC if testing continues.
Personal records require both the authenticated user and organization. Ordinary authentication,
background tasks and other services remain outside this rollout. No production activation.

### Preview directory pilots

[V-017](VERIFICATION.md#v-017-restricted-lists-and-workflow-delivery) supersedes staging
for the two directory routes only. The CRM and Projects readers inherit their own guard
and receive SELECT directly on six and five tables respectively. No grant was added to
the guard roles. Each project uses its own sensitive WORKSPACE_READER_URL on the
preview/closure-dec14 branch only. The service credentials expire at 00:00 UTC on
December 16, 2026. Renew before repeating those checks. Other environments retain
the existing connection unless explicitly configured in Preview. The application
checks row security and login identity on every list transaction. Scope is set after
membership resolution. The service login trusts the server to supply that scope.

December 14 update. [V-015](VERIFICATION.md#v-015-preview-isolation-and-order-permissions)
supersedes the link rehearsal for Preview only. The two scripts have already run there.
Do not repeat the one-time ALTER. The shared schema now requires orgId. Core migration
[0038](../../packages/db/drizzle/0038_scope_item_links.sql) supports both the staged
schema and fresh installs. It blocks bridge inserts on standalone Core. Reapply 0038 after
installing CRM in that case. Run before stage.sql. Service grants remain staged.

## December 14 staging

[stage.sql](../../deploy/tenant-guards/stage.sql) installs non-login roles and matching
permissive and restrictive policies on direct UUID org keys. Run it separately as the schema
owner in a transaction with a short lock timeout. The script refuses incompatible roles,
policy collisions and unguarded tables. It grants no table rights, role memberships or login
access. Rehearse it again after new tables are added. The CI matrix runs it twice inside
rollback. Staging was verified in Preview only. The December 13 notes below are historical.

Before runtime cutover, review CRUD grants per service, indirect links and personal assets
with no organization. Keep CRM core_item_links inaccessible through the new role.
Check all background jobs and sibling readers with the intended service login. The broad
owner connection must never be a fallback for failed scoped work.

## Current scope

Production builds of Pulse, including previews, require the restricted role for scoped work.
See [Pulse contracts, rule 13](../pulse/CONTRACTS.md) for the preflight, health check and recovery.
Verify role readiness on each target before promotion. A missing grant blocks workspace operations.
Keep explicit org filters, authenticated membership checks and the reviewed system access list.
A login able to reset to owner still requires the separate login hardening described in rule 13.

The CI configuration matrix runs
[`tenant-isolation.matrix.test.ts`](../../packages/config-matrix/src/tenant-isolation.matrix.test.ts)
against the migrated test database. Run locally with `REQUIRE_DB=1 pnpm --filter @kitstak/config-matrix test:matrix`
on a disposable migrated database. It inventories every base or partitioned table with an
`org_id` under the three app roles, requires active row security and policies for reads and writes,
and exercises one representative table per app with two independent organizations. A savepoint
rollback clears the workspace before reusing the same connection. The suite checks missing scope,
visibility, foreign updates, deletes and inserts, and an authorized delete. Policy presence alone
cannot establish that every predicate is correct.

## CRM and Projects rollout plan

The migrated local schema at `320b9713` has RLS enabled on the CRM and Projects tables but no
workspace policies in either schema. Owners can bypass RLS. Application filters remain essential.
This change adds no database migration. Rebuild the table list on the target before each rollout.

```sql
select n.nspname, c.relname, c.relrowsecurity,
       a.attname is not null as has_org, a.attnotnull as org_required,
       (select count(*) from pg_policy where polrelid = c.oid) as policies
from pg_class c join pg_namespace n on n.oid = c.relnamespace
left join pg_attribute a on a.attrelid = c.oid and a.attname = 'org_id' and not a.attisdropped
where n.nspname in ('crm','pm','pulse','crew','ledger') and c.relkind in ('r','p')
order by 1,2;
```

1. Start with Projects (`pm`, 52 of 52 tables have an org column), then CRM (28 of 29).
   Audit null orgs and cross-org references first. Quarantine ambiguous rows. For
   `crm.core_item_links`, verify both parents belong to the same organization before backfilling
   a required org column and adding composite foreign keys. Withhold app grants until verified.
   Classify any new tables without org columns explicitly. Audit views, functions and sequences.
2. Add independent, repeatable migrations per schema. Create non-owner roles `pm_app` and
   `crm_app` with NOLOGIN, NOSUPERUSER and NOBYPASSRLS. Grant only required schema usage,
   DML and sequence privileges. Keep migration credentials separate. Grant the runtime login
   permission to set its own app role. Require identical USING and WITH CHECK predicates such as
   `org_id = nullif(current_setting('pm.org_id', true), '')::uuid`, using `crm.org_id` for CRM.
   Missing settings deny access. Require security-invoker views and review additional permissive
   policies, which can widen access.
3. Wrap `apps/projects/src/server/db.ts` and `apps/crm/src/server/db/index.ts` in turn.
   Bind verified membership to a request scope. Use SET LOCAL ROLE and transaction-local
   set_config on the same checked-out connection for single statements and transactions.
   Reject missing scope, nested org changes and failed probes. Preserve the unit of work.
   Keep auth bootstrap and cron enumeration on audited handles. Reenter scope per org for jobs,
   exports and webhooks. Give sibling readers narrowly scoped interfaces with org checks on
   both sides. Review core grants separately. WMS keeps its per-org schemas.
4. Extend the CI inventory and behavioral fixtures with each new role before enabling it.
   Exercise CRM assets, Projects customer links and each sibling reader through their application
   paths. For foreign IDs require 404 and unchanged data. Test pooled connection reuse after
   commit and rollback, missing grants, background jobs, and both direct and pooled URLs.
5. Validate on an isolated preview with two synthetic workspaces. Check role, health and
   successful same-org operations, then promote one app at a time. Monitor guard refusals,
   permission failures and latency. On failure pause affected traffic, restore scoped grants or
   revert to a verified guarded build. Keep policies in place. Require production evidence
   before closing the corresponding release checks.

## December 13 verification

The configuration suite now checks connection reuse after both commit and rollback in five schemas.
It also rehearses workspace policies for CRM and Projects inside transactions that roll back. Test-only
roles receive DML on one representative table per schema. The link table without an organization key
receives no grants. This verifies the proposed predicates against real tables. Runtime role cutover,
indirect links and production rollout remain separate steps under the plan above.

The database matrix now attempts to reassign an authorized row to another workspace in
all five schemas. Each attempt must fail with SQLSTATE 42501. After rollback to a savepoint
the original row must still be visible under the original workspace. All 15 isolation cases
passed on disposable PostgreSQL. CRM and Projects use the rollback rehearsal described above.

## CRM item link rehearsal

After both schemas exist, run [item-links.sql](../../deploy/tenant-guards/item-links.sql)
once as schema owner before stage.sql, in the same transaction. This optional rollout
is outside automatic Core migrations because CRM installs separately. Confirm all writers
provide org_id first. Keep the Drizzle definition unchanged during rehearsal. Add the required orgId field in packages/db/src/schema/core/links.ts with the actual rollout before allowing new writers. The new index locks CRM items during construction. Schedule a
maintenance window and review index size, restore evidence and the delete cascades on
both parents before committing. Roll back the transaction on failure. A link without
two matching parents aborts the change. Investigate each exception separately.

December 14 rehearsal only. Preview had zero existing links. Inside a rolled-back
transaction the candidate installed both composite foreign keys and both role policies.
On disposable PostgreSQL the 16 matrix tests passed including a deliberately mismatched
historical link, valid backfill, missing scope, foreign update and invalid parent inserts
in both directions. No runtime grants or production changes.
