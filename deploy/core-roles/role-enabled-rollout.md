# Core 0063 execution privileges

This migration changes an owner-rights function. Follow DIRECTIVE §6.10. Never use the regression fixture on a live database. Retain the original function definition, direct ACL and role graph privately with the release evidence.

## Supported start

Require the original Core 0050 definition with no function comment, the owner and PUBLIC execution entries, and direct execution for every existing Crew, Ledger and Pulse guard. Reject any other direct grant, missing guard grant, unexpected membership or role with administrative privileges. A pre-existing kitstak_scoped group must already match the seven registered service identities and have no direct grant on this function. A database already hardened by another change requires separate reconciliation.

## Sequence

1. Run the normal Core journal runner as the function owner. Its transaction includes 0063 and the hash entry. Require the new body digest and comment, no PUBLIC execution and no unexpected grantees.
2. On Core-first databases the three guards can be absent. Finish the application migrations including Pulse 0031, Crew 0017 and Ledger 0027, which grant execution to the new guards. Existing guarded applications retain their direct grants.
3. Run the reviewed tenant runtime installation after its prerequisites. It validates the function body and stamp before granting the scoped group execution. On a database with an existing runtime, 0063 performs this grant itself. Verify all service and guard memberships before attaching traffic.
4. Require service calls to bind core.org_id on the same transaction and connection as the requested operation. Guard calls bind the matching application setting. Check WMS first-profile membership locking, billing holders and shared assignment reads. The authentication role has no grant. Verify owner operations without a tenant setting.
5. Run deploy/core-roles/role-enabled-regression.sql with all three guards present and a synthetic organization activated for Core and each corresponding product. Missing fixtures stop this check. The separate role-enabled-synthetic.sql script runs on a fresh isolated pre-0063 ks_guard clone only. It creates transactional fixture identities, checks two enabled organizations and a disabled one, and rolls back. It does not establish hosted login behavior.

## Reversal

Stop traffic and confirm the previous release is compatible. Restoring PUBLIC execution broadens access. Require an explicit decision on that consequence before setting kitstak.allow_public_role_enabled_rollback to approved in the executor session. Use the command in the dated reverse SQL header as the verified function owner. The executor must supply the approved CA file and separate PUBLIC rollback decision. The helper requires PostgreSQL 17 at the standard Windows or Debian installation path and sends the approval and the pinned SQL through one session. An unconfirmed result requires reconciliation before any retry. It verifies the matching latest journal hash, current body, marker, membership and direct grants. It restores the original body and PUBLIC grant, removes the new group grant and journal entry, and preserves the independent guard grants. A runtime installed after 0063 remains installed. The restored PUBLIC grant then supplies its former effective function access. Reversing the runtime itself is a separate operation.

A drift refusal stops rollback. Preserve diagnostics and reconcile the unexpected state under §6.10 before proceeding. Rehearse both orders and verify the original direct caller grants, owner access, application reads, denial cases and migration reapplication before release.
