# Local first-warehouse operator rehearsal

From the repository root with workspace dependencies installed, run

```sh
pnpm --filter kitstak-wms test:warehouse-operator
```

The runner uses Vitest and the in-memory PGlite fixture. It takes no connection string, real customer request or external service. It exercises an already verified synthetic session, the request hand-off, permission checks, tenant creation, activation and a scoped read. It does not start a web server or install platform roles on a live system. The second test runs the [standalone worker](WAREHOUSE_WORKER.md) queue and worker logic with synthetic paid-plan records. The process-local ticket example below is a separate rehearsal.

## Trust boundary

- Give only the submit capability to the synthetic request handler. The actor comes from the trusted server session. The strict request object accepts the organization and warehouse fields. The synthetic auth role checks membership under actor-specific RLS. The service role has no database creation or registry write privileges.
- The operator consumes one opaque in-memory ticket. It rechecks membership, activation for Core and WMS, the Core owner or admin assignment, and WMS entitlement. The changed membership and replay cases must stop.
- The operator passes explicit owner handles to the existing application provisioner. The installer uses the reviewed warehouse policy block on the validated new schema in the clone transaction. The template contains literal schema references, so cloned policies alone are insufficient. Only the owner seeds the warehouse. The restricted scope initializer must fail until the exact provisioning attempt activates.
- After activation the test verifies the WMS admin assignment, its granting actor, the newly assigned warehouse and tenant-scoped activation checks. The service sees no warehouse without scope or after a scope mismatch.

## Failure checks

The operator verifies the LF-normalized SHA-256 of the entire guard source before extracting the warehouse block. Any change requires review. Before committing the clone, it compares the target table inventory with the template and checks table ownership, effective service grants, row security, both policy modes and roles, and both read and write expressions against the template with the new schema substituted.

The seed and activation share one transaction. The operator locks the matching attempt, rechecks membership, both cutover markers, Core assignment, the seeded warehouse administrator, WMS entitlement and the existing plan guard. A synthetic trigger withdraws entitlement during seed. The test requires rollback of the new assignment, preservation of the existing Core assignment, cleanup of the pending schema and successful retry.

Cleanup and activation require the derived schema, organization, pending status, timestamp and PostgreSQL row version. The tenancy suite simulates a competing registry update with the same timestamp and verifies that the newer row and schema survive. The row version is a short-lived compare-and-swap value. Use a durable per-request identifier for any future external queue.

The runner simulates restricted identities using PostgreSQL role changes inside one ephemeral process. It uses a subset of Core migrations and a test role graph. Billing tables for paid-plan limits, hosted sign-in, network login, durable job storage and the application HTTP transport are outside this rehearsal.

## Deployment limitations

The local prototype runs only in tests. Never inject a DDL credential into the service. The guarded HTTP path returns BUSY unless the standalone queue is enabled. Review the supported owner identity and guard installer with the full runtime bundle. Exercise real service connections in isolated Preview before cutover.
