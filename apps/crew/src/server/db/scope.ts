/**
 * The scope of the database guard (docs/pulse/CONTRACTS.md section 12, rule 13): which workspace the current call chain may
 * touch. The logic is shared (`@kitstak/db/db-scope`); this file binds it to this app's plain role,
 * workspace setting and flag. No database driver in here, so anything on the server can import it.
 *
 *   scoped(fn)            every exported data function that is handed a DomainContext or an org
 *                         id is declared with it; the scope is that workspace for everything the
 *                         function awaits.
 *   withOrg(orgId, fn)    the same for code that has an org id and no function to wrap.
 *   asSystem(reason, fn)  Retains the workspace on the service login. Only for
 *                         work that is cross org by design (sign in, cron fan out, seeds, sibling
 *                         schemas, health checks). `src/server/db-guard.test.ts` lists every
 *                         allowed caller.
 *
 * `src/server/db.ts` reads the scope and opens every statement with the plain role and the
 * workspace setting. A statement with no scope is refused there (`DbGuardError`).
 */
import { createDbScope } from '@kitstak/db/db-scope';

export { DbGuardError } from '@kitstak/db/db-scope';

/** The plain role of migration 0009: no login, owns nothing, cannot skip row level security. */
export const DB_GUARD_ROLE = 'crew_app';

export const {
  systemOrg,
  dbGuardRequired,
  dbGuardOn,
  currentDbScope,
  withOrg,
  asSystem,
  scoped,
  noteRefusal,
  notePermissionDenied,
  dbGuardRefusals,
  guardSetup,
} = createDbScope({
  app: 'crew',
  guardRole: DB_GUARD_ROLE,
  orgSetting: 'crew.org_id',
  guardFlag: () => process.env.CREW_DB_GUARD,
  globalPrefix: '__kitstakCrew',
});
