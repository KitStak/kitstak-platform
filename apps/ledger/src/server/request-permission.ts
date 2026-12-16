import 'server-only';
import type { DomainContext } from './domain/_shared';
import { forbidden } from './errors';
import type { LedgerRight } from '@/lib/permissions';
import { canClaimLedger, ledgerAccessFor, requireRight } from './domain/access';

export type Permission = LedgerRight | readonly LedgerRight[] | 'role' | 'claim';

export async function requirePermission(ctx: DomainContext, permission: Permission) {
  if (!permission) throw forbidden();
  if (permission === 'claim') {
    if (!(await canClaimLedger(ctx))) throw forbidden();
    return;
  }
  if (permission === 'role') {
    if (!(await ledgerAccessFor(ctx)).rights.length) throw forbidden();
    return;
  }
  await requireRight(ctx, ...(typeof permission === 'string' ? [permission] : permission));
}
