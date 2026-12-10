/**
 * The guard on organization metadata, mounted by `createAuth` on every instance.
 *
 * `core.organization.metadata` is a JSON string. KitStak keeps its private org settings (security
 * policy) and each member's preferences under the `kitstak` key, written only by CRM's audited
 * admin routes. Every app mounts the Better Auth organization endpoints, so the guard lives here,
 * where no app can leave it out:
 *
 *  - `/organization/update` never writes metadata,
 *  - `/organization/create` never takes a `kitstak` key,
 *  - every `/organization*` answer has the `kitstak` section removed from each `metadata` field.
 *    Other keys are kept.
 *
 * The pure helpers live in `./org-metadata.ts`, safe for client code.
 */
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { metadataTouchesKitstak, redactOrgMetadata } from './org-metadata';

/** The Better Auth plugin that applies the rules above. `createAuth` mounts it on every instance. */
export function orgMetadataGuardPlugin(): BetterAuthPlugin {
  return {
    id: 'kitstak-org-metadata-guard',
    hooks: {
      before: [
        {
          matcher: (ctx) => ctx.path === '/organization/update' || ctx.path === '/organization/create',
          handler: createAuthMiddleware(async (ctx) => {
            const body = (ctx.body ?? {}) as { data?: { metadata?: unknown }; metadata?: unknown };
            if (ctx.path === '/organization/update' && body.data?.metadata !== undefined) {
              throw new APIError('FORBIDDEN', {
                message: 'Organization metadata is managed by KitStak admin settings',
              });
            }
            if (ctx.path === '/organization/create' && metadataTouchesKitstak(body.metadata)) {
              throw new APIError('FORBIDDEN', { message: 'The kitstak metadata key is reserved' });
            }
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path?.startsWith('/organization') ?? false,
          handler: createAuthMiddleware(async (ctx) => {
            const returned = ctx.context.returned;
            if (
              !returned ||
              typeof returned !== 'object' ||
              returned instanceof Response ||
              returned instanceof Error
            )
              return;
            return ctx.json(redactOrgMetadata(returned));
          }),
        },
      ],
    },
  };
}
