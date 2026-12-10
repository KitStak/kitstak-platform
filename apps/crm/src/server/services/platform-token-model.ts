/**
 * Platform API tokens (`ks_pat_`, `core.api_tokens`) in the CRM: the pure rules. Plan:
 * docs/integration/AGENT_WRITE_API.md (W1 to W9). `platform-token.ts` does the database part.
 *
 * A route accepts platform tokens only when its `withApi` options say so (`platformToken`), so
 * nothing is reachable by default. On such a route a request still needs the token's app scope, the
 * permissions below, and the owner's own org role.
 */
import type { Permission } from '@/server/rbac/permissions';

export { collectIds, DRY_RUN_HEADER, isPlatformBearer, wantsDryRun } from '@kitstak/db/api-token-write';

type CrmScope = 'crm:read' | 'crm:write';

/**
 * No deletes, sharing, people, settings, imports, exports, automations, webhooks or tokens (W7 and
 * section 8). `crm:write` tokens always carry `crm:read` as well (`normalizeScopes`).
 */
export const PLATFORM_SCOPE_PERMISSIONS: Readonly<Record<CrmScope, readonly Permission[]>> = {
  'crm:read': ['org:read', 'workspace:read', 'board:read', 'item:read', 'update:read', 'member:read'],
  'crm:write': ['board:create', 'board:write', 'item:write', 'update:write'],
};

export function platformPermissions(scopes: readonly string[]): ReadonlySet<Permission> {
  return new Set(scopes.flatMap((scope) => PLATFORM_SCOPE_PERMISSIONS[scope as CrmScope] ?? []));
}

/**
 * `POST /api/v1/boards/:boardId/items`: the action name in the event log. Path values become their
 * parameter name, so neither an id nor any text a caller puts in the path reaches the log. No query.
 */
export function normalizeRoute(
  method: string,
  url: string,
  params: Readonly<Record<string, unknown>>,
): string {
  const names = new Map(
    Object.entries(params).flatMap(([name, value]) =>
      typeof value === 'string' ? [[value, name] as const] : [],
    ),
  );
  const path = new URL(url).pathname.split('/').map((segment) => {
    const name = names.get(decoded(segment));
    return name ? `:${name}` : segment;
  });
  return `${method} ${path.join('/')}`;
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}
