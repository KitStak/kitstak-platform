/** Browser-safe Core templates for Portal affordances. The server rechecks each request. */
import { hasDeactivatedRole } from '@kitstak/permissions/membership';
import { TEMPLATES } from '@kitstak/permissions/apps/core';
import { assignmentOf, holds } from '@kitstak/permissions/effective';
import type { Module } from '@kitstak/entitlements';

export function membershipRoles(raw: string | null | undefined): string[] {
  if (!raw || hasDeactivatedRole(raw)) return [];
  const roles = new Set(raw.split(',').map((value) => value.trim()));
  return TEMPLATES.filter((t) => roles.has(t.today)).map((t) => t.today);
}

export function orgAllows(raw: string, id: string): boolean {
  const roles = membershipRoles(raw);
  return holds(
    { assignments: TEMPLATES.filter((t) => roles.includes(t.today)).map((t) => assignmentOf(t)) },
    id,
  );
}

export function canSearch(raw: string, app?: Module): boolean {
  const roles = membershipRoles(raw);
  if (roles.some((r) => r !== 'billing' && r !== 'warehouse')) return true;
  return roles.includes('warehouse') && (!app || app === 'crew' || app === 'wms');
}

/** Sources selected by the live Portal search route after the organization plan gate. */
export function searchModules(
  raw: string,
  modules: readonly { module: Module; entitled: boolean }[],
): Module[] {
  return modules
    .filter((state) => state.entitled && canSearch(raw, state.module))
    .map((state) => state.module);
}

export function canManageDirectory(raw: string): boolean {
  return (
    orgAllows(raw, 'core.org.update') &&
    membershipRoles(raw).some((role) => role === 'owner' || role === 'admin')
  );
}
