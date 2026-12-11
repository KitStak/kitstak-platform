/**
 * Organizations are never deleted by a customer (F-120). Mounted by `createAuth` on every instance.
 *
 * Deleting a `core.organization` row cascades through every app at once: CRM, Projects, Pulse,
 * Crew, Ledger and the shared `core` rows go with it, and the WMS tenant schema is left behind
 * with no owner. There is no export step and no restore. So Better Auth's `/organization/delete`
 * is closed for everyone, owners included, on every app that mounts the shared sign in API
 * (`api/auth/[...all]`), and for server code that calls `auth.api.deleteOrganization`. Both go
 * through this hook.
 *
 * Two locks, both set here in `@kitstak/auth` so no app can leave them out:
 *
 *  - this plugin answers 403 with a plain sentence before the endpoint runs,
 *  - the shared organization plugin also sets `disableOrganizationDeletion` (`./options.ts`), so
 *    the endpoint refuses by itself even if this plugin were ever left off.
 *
 * To close an organization, a person contacts KitStak support. There is no staff tool that
 * deletes an organization; one would be built on its own, not on this endpoint.
 */
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';

/** The Better Auth endpoint that deletes an organization. Closed on every instance. */
export const ORG_DELETE_PATH = '/organization/delete';

/** The error code a refused delete carries. */
export const ORG_DELETE_CLOSED_CODE = 'ORGANIZATION_DELETE_CLOSED';

/** What a person is told when they try to delete an organization. */
export const ORG_DELETE_CLOSED_MESSAGE =
  'To close this organization, contact KitStak support. Your data is kept until then.';

/** The Better Auth plugin that refuses every organization delete. `createAuth` mounts it. */
export function orgDeleteGuardPlugin(): BetterAuthPlugin {
  return {
    id: 'kitstak-org-delete-guard',
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === ORG_DELETE_PATH,
          handler: createAuthMiddleware(async () => {
            throw new APIError('FORBIDDEN', {
              code: ORG_DELETE_CLOSED_CODE,
              message: ORG_DELETE_CLOSED_MESSAGE,
            });
          }),
        },
      ],
    },
  };
}
