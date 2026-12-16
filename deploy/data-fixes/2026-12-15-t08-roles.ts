// PR-4. Run the golden tests first: pnpm --filter @kitstak/permissions test test/golden.test.ts
// From the root with DATABASE_URL set, while membership and role edits are paused:
// pnpm --filter @kitstak/db exec tsx ../../deploy/data-fixes/2026-12-15-t08-roles.ts ORG_UUID APP [rehearse|apply|undo] [RECEIPT]
// APP is core (Portal), crm, projects, wms, crew, ledger or pulse. Rehearsal is the default.
// With approval, apply once per org/app before enabling readers. Save the printed receipt.
// Repeat apply with the receipt for a read-back parity check that makes no changes.
// To undo, revert the app's reader switch first. Any change to the migrated set blocks undo.
// After all existing orgs pass, run the same command with ALL APP activate.
// This locks new signups briefly, verifies every tenant and enables future signup grants.
// Run ALL APP ready before enabling each reader in KITSTAK_CORE_ROLE_APPS.
// To roll back, switch off the reader, run ALL APP deactivate, then undo per org.
// No memberships, project relationships or legacy tables are edited here.
import { backfill, configureRoleBootstrap } from '../../packages/db/scripts/role-backfill';
const [org, app, mode, receipt] = process.argv.slice(2);
(org === 'ALL'
  ? configureRoleBootstrap(process.env.DATABASE_URL ?? '', app ?? '', mode ?? 'ready')
  : backfill(process.env.DATABASE_URL ?? '', org ?? '', app ?? '', mode, receipt)
).then(
  (result) => console.log(JSON.stringify(result)),
  (error) => {
    console.error(error instanceof Error ? error.message : 'Backfill failed');
    process.exitCode = 1;
  },
);
