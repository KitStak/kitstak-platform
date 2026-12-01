/**
 * Platform API tokens (`ks_pat_`, `core.api_tokens`) in the CRM: the pure rules. Plan:
 * docs/integration/AGENT_WRITE_API.md (W1 to W9). `platform-token.ts` does the database part.
 *
 * A route accepts platform tokens only when its `withApi` options say so (`platformToken`), so
 * nothing is reachable by default. On such a route a request still needs the token's app scope, the
 * permissions below, and the owner's own org role.
 */
import type { Permission } from '@/server/rbac/permissions';

export const DRY_RUN_HEADER = 'x-kitstak-dry-run';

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

/** True for `Authorization: Bearer ks_pat_...`, well formed or not. CRM's own tokens are `ks_live_`. */
export function isPlatformBearer(headers: Headers): boolean {
  return /^Bearer\s+ks_pat_/i.test(headers.get('authorization')?.trim() ?? '');
}

/** The header is present and is not plainly "off". Anything unclear is a dry run, so a typo never writes. */
export function wantsDryRun(headers: Headers): boolean {
  const value = headers.get(DRY_RUN_HEADER)?.trim().toLowerCase();
  return value !== undefined && value !== '' && value !== '0' && value !== 'false';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `POST /api/v1/boards/:boardId/items`: the action name in the event log. Path values become their
 * parameter name, so neither an id nor any text a caller puts in the path reaches the log. No query.
 */
export function normalizeRoute(method: string, url: string, params: Readonly<Record<string, unknown>>): string {
  const names = new Map(Object.entries(params).flatMap(([name, value]) => (typeof value === 'string' ? [[value, name] as const] : [])));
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

export interface EventIds {
  readonly path: Readonly<Record<string, string>>;
  readonly ids: readonly string[];
}

/** Record ids from the path and from what the handler returned. Never names, values or other text. */
export function collectIds(params: Readonly<Record<string, unknown>>, data: unknown): EventIds {
  const path = Object.fromEntries(
    Object.entries(params).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && UUID_RE.test(entry[1])),
  );
  const rows: readonly unknown[] = Array.isArray(data) ? data : [data];
  const ids = rows.flatMap((row) => {
    const id = typeof row === 'object' && row !== null ? (row as { id?: unknown }).id : undefined;
    return typeof id === 'string' && UUID_RE.test(id) ? [id] : [];
  });
  return { path, ids };
}
