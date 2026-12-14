# Production rollout and recovery

## December 14, 2026 completed drills

The owner reported successful database recovery, offline Storage recovery and scoped
tenant-isolation drills. The separate recovery workspace's Results.md corroborates the
following results for the matched backup pair. Production was read-only and the active
development branch was untouched. This supersedes the earlier pending-drill status.

- The encrypted database export ran from 21:51:57 to 21:54:57 UTC. All 905 restored
  table counts matched, totaling 296,075 rows across 486 nonempty tables.
- Offline reconstruction matched all 57 Storage files by SHA-256, 53 WMS and four CRM.
  Use this pair for evidence. The earlier 21:27 archive had one unmatched WMS reference.
- The isolated restore, tests and rollback ran from 21:55:11.064 to 21:58:23.039 UTC,
  about 3 minutes 12 seconds excluding export and setup. Cleanup verified zero temporary
  roles, restored schemas or target Storage objects remaining.
- Temporary restricted roles checked 53 Crew, 67 Ledger and 47 Pulse tables plus shared
  membership across nine organization contexts. Missing and unknown scopes saw zero
  rows. Sample foreign updates affected zero rows. The owner also reported 94 passing
  deployment and environment tests.

The offline drill did not repopulate a bucket or exercise authenticated downloads.
Off-device recovery independent of the original Windows profile, actual service logins,
the candidate migration rehearsal and application rollback remain separate checks.
Production rollout remains on hold. No additional restore is authorized by this entry.

The release owner must record a successful restore before activation. A healthy database,
a recent WAL timestamp or a copy of Preview cannot establish recoverability.

## Before promotion

1. Record project, backup completion time or recoverable time window in UTC, retention,
   release SHA, per-app deployment IDs and current migration journal hashes. Record environment
   variable names and scopes only. Keep the last working deployment available.
2. Restore a completed production backup to an isolated destination with restricted access.
   Disable outbound webhooks, mail, billing, schedulers and carrier connections there. Never
   overwrite either live database. Record start and finish time, recovery point and any errors.
3. Compare schema journals and aggregate row counts at the recovery point. Check role privileges,
   same-tenant references, event backlog and application read health. Verify encrypted data can
   be opened without displaying values. Keep evidence free of credentials and customer data.
4. Rehearse the proposed migration and rollback on the isolated restore. Run the catalog query
   in [preflight.sql](../../deploy/tenant-guards/preflight.sql), then the behavioral checks in
   [tenant isolation](TENANT_ISOLATION.md). A role's presence alone does not establish protection.
5. Confirm Preview regression results for the candidate, including denied actors, replay and
   rollback. A merge into main can deploy production. Hold that merge if any prerequisite fails.

## Abort and rollback

- Stop promotion on foreign visibility, missing authorized access, a failed identity run,
  duplicate or lost effects, an unexpected expiry count or a migration journal mismatch.
- Pause new publication before disabling consumers. Keep pending envelopes and recovery history.
  Disable quote cleanup before the parent bill cleanup switch. Use a protected redeploy in
  the same environment. Confirm new cleanup has stopped. Disabling cleanup cannot restore data.
- Return affected applications to a known compatible, guarded deployment. Keep row policies
  and narrow roles in place. Never retry through a privileged fallback. If there is no safe
  build, suspend affected writes until the guard is repaired.
- For data loss, freeze affected writers and retain the current state for comparison. Restore
  to a separate isolated project, compare changes since the recovery point and plan selective
  recovery. Obtain a separate decision before an irreversible replacement. Recheck tenant
  boundaries, job results, event receipts and the exact changed records before reopening.
- Record the actual outcome and times. No backup or recovery test is certified by this runbook.
