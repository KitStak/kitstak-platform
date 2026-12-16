import 'server-only';
import type { DomainContext } from './domain/_shared';
import { forbidden } from './errors';
import type { PulseAction } from '@/lib/permissions';
import { requireMoney, requirePulse } from './domain/access';

export type Permission = PulseAction | 'money:read' | 'membership' | 'claim';

export async function requirePermission(ctx: DomainContext, permission: Permission) {
  if (!permission || !ctx.orgId || !ctx.userId) throw forbidden();
  if (permission === 'membership') return;
  if (permission === 'claim') {
    const { whoRunsPulse } = await import('./domain/roles');
    if (!(await whoRunsPulse(ctx)).canClaim) throw forbidden();
    return;
  }
  if (permission === 'money:read') await requireMoney(ctx);
  else await requirePulse(ctx, permission);
}
