import { runAuthMember } from '@kitstak/db/request-actor';
import { isSuspendedMembership } from '@kitstak/permissions/effective';
import type { BetterAuthPlugin } from 'better-auth';
import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx } from 'better-auth/api';
import { organizationPlugin, type OrganizationPluginExtras } from './options';

// Invite recipients and new workspaces have their own proof. They must never
// inherit an organization just because an invitation or body names it.
const memberPaths = new Set(
  [
    'list',
    'set-active',
    'get-organization',
    'get-full-organization',
    'get-active-member',
    'get-active-member-role',
    'list-members',
    'list-teams',
    'list-team-members',
    'list-user-teams',
    'list-invitations',
    'update',
    'leave',
    'invite-member',
    'remove-member',
    'update-member-role',
    'cancel-invitation',
    'create-team',
    'update-team',
    'remove-team',
    'add-team-member',
    'remove-team-member',
    'set-active-team',
    'has-permission',
  ].map((name) => '/organization/' + name),
);

function denied(): never {
  throw new APIError('FORBIDDEN', { message: 'Organization access denied' });
}

/** Both HTTP and auth.api dispatch through the same Better Auth hooks and endpoints.
 * The auth context is per dispatch. Scope only the endpoint and its billing guards,
 * never the whole request, the cookie check, rate limiter or another plugin. */
export function scopedOrganization(
  extras?: OrganizationPluginExtras,
  auditDenied?: (userId: string, orgId: string) => Promise<void>,
) {
  const plugin = organizationPlugin(extras);
  const verified = new WeakMap<object, { userId: string; orgId?: string; switchTarget?: string }>();
  const guard = {
    id: 'kitstak-organization-scope',
    hooks: {
      before: [
        {
          matcher: (ctx) => !!ctx.path && memberPaths.has(ctx.path),
          handler: createAuthMiddleware(async (ctx) => {
            const session = await getAuthoritativeSessionFromCtx(ctx);
            if (!session) throw new APIError('UNAUTHORIZED');
            const userId = session.user.id;
            const path = ctx.path;
            const body = ctx.body ?? {};
            const query = ctx.query ?? {};
            if (
              path === '/organization/list' ||
              (path === '/organization/set-active' && body.organizationId === null)
            ) {
              verified.set(ctx.context, { userId });
              return;
            }
            const active = (session.session as { activeOrganizationId?: string }).activeOrganizationId;
            const read = path?.startsWith('/organization/get-') || path?.startsWith('/organization/list-');
            const input = read ? query : path === '/organization/update-team' ? (body.data ?? {}) : body;
            const slug =
              read || (path === '/organization/set-active' && !body.organizationId)
                ? input.organizationSlug
                : undefined;
            const target = slug || input.organizationId || active;
            if (!target && path === '/organization/set-active') {
              verified.set(ctx.context, { userId });
              return;
            }
            if (!target || typeof target !== 'string') denied();
            if (!slug && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(target)) denied();
            const adapter = ctx.context.adapter;
            const orgId = await runAuthMember(userId, undefined, async () => {
              const org = await adapter.findOne<{ id: string }>({
                model: 'organization',
                where: [{ field: slug ? 'slug' : 'id', value: target }],
              });
              if (!org) denied();
              const member = await adapter.findOne<{ role: string }>({
                model: 'member',
                where: [
                  { field: 'organizationId', value: org.id },
                  { field: 'userId', value: userId },
                ],
              });
              if (!member || isSuspendedMembership(member.role)) denied();
              return org.id;
            });
            verified.set(
              ctx.context,
              path === '/organization/set-active' ? { userId, switchTarget: orgId } : { userId, orgId },
            );
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === '/organization/list',
          handler: createAuthMiddleware(async (ctx) => {
            const result: unknown = ctx.context.returned;
            if (!Array.isArray(result)) return;
            const scope = verified.get(ctx.context);
            if (!scope) denied();
            // A suspended membership joins a null organization under RLS. Apply
            // the same active-only rule when running before the database cutover.
            const rows = await runAuthMember(scope.userId, undefined, () =>
              ctx.context.adapter.findMany<{ organizationId: string; role: string }>({
                model: 'member',
                where: [{ field: 'userId', value: scope.userId }],
              }),
            );
            const active = new Set(
              rows.filter((m) => !isSuspendedMembership(m.role)).map((m) => m.organizationId),
            );
            return ctx.json(result.filter((org) => org && active.has(org.id)));
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;

  // Keep endpoint properties and inferred API types, including method and schemas.
  function wrap<T extends (...args: never[]) => unknown>(handler: T): T {
    return new Proxy(handler, {
      apply(target, receiver, args) {
        const ctx = args[0];
        if (!memberPaths.has(ctx.path)) return Reflect.apply(target, receiver, args);
        const scope = verified.get(ctx.context);
        if (!scope) denied();
        return runAuthMember(scope.userId, scope.orgId, async () => {
          try {
            return await Reflect.apply(target, receiver, args);
          } catch (error) {
            // Scope only exists after checking membership. A workspace switch uses
            // the bootstrap role for the session mutation, not for writing its audit.
            const orgId = scope.orgId ?? scope.switchTarget;
            if (orgId && error instanceof APIError && error.statusCode === 403)
              await auditDenied?.(scope.userId, orgId);
            throw error;
          }
        });
      },
    });
  }
  for (const [key, endpoint] of Object.entries(plugin.endpoints)) {
    if (memberPaths.has(endpoint.path)) Object.assign(plugin.endpoints, { [key]: wrap(endpoint) });
  }
  const guards = (extras?.guardPlugins ?? []).map((p) => ({
    ...p,
    hooks: {
      ...p.hooks,
      before: p.hooks?.before?.map((h) => ({ ...h, handler: wrap(h.handler) })),
      after: p.hooks?.after?.map((h) => ({ ...h, handler: wrap(h.handler) })),
    },
  }));
  return { plugin, guard, guards };
}
