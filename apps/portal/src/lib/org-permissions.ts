/** Browser-safe Core templates for Portal affordances. The server rechecks each request. */
import { TEMPLATES } from '@kitstak/permissions/apps/core';
import { assignmentOf, holds } from '@kitstak/permissions/effective';
import type { Module } from '@kitstak/entitlements';

export function membershipRoles(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const roles = new Set(raw.split(',').map((value) => value.trim()));
  if ([...roles].some((role) => role.startsWith('deactivated:'))) return [];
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
