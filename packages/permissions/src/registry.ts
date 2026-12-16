/** Lookups over the permission registry. Pure. */
import { PERMISSIONS as definitions } from './registry.data';
import { appOf } from './ids';
import type { App, PermissionDef } from './types';

import { tokenPolicy } from './token-policy';
export { CRM_TOKEN_SCOPES, registeredAction, tokenPermissions, type TokenRequest } from './token-policy';
export const PERMISSIONS: readonly PermissionDef[] = definitions.map((def) => ({
  ...def,
  ...tokenPolicy(def.id, def.risk),
}));
export { appOf, homeApp, PERMISSION_ID } from './ids';

const BY_ID: ReadonlyMap<string, PermissionDef> = new Map(PERMISSIONS.map((p) => [p.id, p]));

const BY_TODAY: ReadonlyMap<string, readonly string[]> = (() => {
  const map = new Map<string, string[]>();
  for (const p of PERMISSIONS) for (const name of p.today) map.set(name, [...(map.get(name) ?? []), p.id]);
  return map;
})();

export function getPermission(id: string): PermissionDef | undefined {
  return BY_ID.get(id);
}

export function isPermission(id: unknown): id is string {
  return typeof id === 'string' && BY_ID.has(id);
}

/** Every H permission is sensitive (PR-8): granted by an owner or admin with a fresh session, audited. */
export function isSensitive(id: string): boolean {
  return BY_ID.get(id)?.risk === 'H';
}

export function permissionsOf(app: App): readonly PermissionDef[] {
  return PERMISSIONS.filter((p) => appOf(p.id) === app);
}

/**
 * The registry ids for one of today's names (`fromToday('ledger', 'invoice:write')`). Usually one; a few CRM team
 * keys map many to one in reverse (`crm team:write` is three Core permissions).
 */
export function fromToday(model: string, key: string): readonly string[] {
  return BY_TODAY.get(model + ' ' + key) ?? [];
}

/** The registry id for one of today's names, or throws: an unmapped name is a bug in the registry. */
export function idFor(model: string, key: string): string {
  const ids = fromToday(model, key);
  if (ids.length !== 1)
    throw new Error(`No single permission for ${model} ${key}: ${ids.join(', ') || 'none'}`);
  return ids[0]!;
}

/** A read never changes data: a low risk permission is a read, a print or an export of readable data. */
export function isRead(id: string): boolean {
  const action = id.slice(id.lastIndexOf('.') + 1);
  return (
    BY_ID.get(id)?.risk === 'L' ||
    action === 'read' ||
    action.startsWith('read_') ||
    action === 'view' ||
    action.startsWith('view_')
  );
}
