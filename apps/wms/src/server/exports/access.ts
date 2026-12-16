import { createHash } from 'node:crypto';
import type { AuthContext } from '@/server/auth/context';
import { can } from '@/server/auth/permissions';
import { AppError } from '@/server/api/errors';

// A workbook contains historical values that cannot be safely unmasked again.
// Changing the effective rights or selected range requires generating a fresh file.
export function exportPolicy(auth: AuthContext): string {
  const sorted = (values: readonly string[] | 'all') => (values === 'all' ? values : [...values].sort());
  return createHash('sha256')
    .update(
      JSON.stringify([
        auth.user.id,
        sorted([...auth.permissions]),
        sorted(auth.restrictions),
        sorted(auth.scope.warehouseIds),
        sorted(auth.scope.clientIds),
        sorted(auth.viewScope.warehouseIds),
        sorted(auth.viewScope.clientIds),
      ]),
    )
    .digest('hex');
}

export async function recheckExport(
  auth: AuthContext,
  ownerId: string,
  permission: string,
  refresh?: () => Promise<AuthContext | null>,
) {
  const current = refresh ? await refresh() : auth;
  if (
    !current ||
    current.user.orgId !== auth.user.orgId ||
    current.user.id !== ownerId ||
    !can(current, permission) ||
    exportPolicy(auth) !== exportPolicy(current)
  )
    throw new AppError('FORBIDDEN', 'Export access has changed. Start a new export.');
}
