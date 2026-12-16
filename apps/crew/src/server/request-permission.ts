import 'server-only';
import { crewForAction } from '@kitstak/crew-bridge';
import type { DomainContext } from './domain/_shared';
import { forbidden } from './errors';
import type { CrewAction, SelfAction } from '@/lib/permissions';
import { crewAllows } from '@kitstak/crew-bridge/authorize';
import { crewAccessFor } from './domain/access';

type Grant = CrewAction | SelfAction;
export type Permission = Grant | readonly Grant[] | 'membership' | 'claim';

export async function requirePermission(ctx: DomainContext, permission: Permission) {
  if (!permission || !ctx.orgId || !ctx.userId) throw forbidden();
  // Self-service, inbox and setup are available without an assigned Crew role.
  if (permission === 'membership') return;
  if (permission === 'claim') {
    const { whoRunsCrew } = await import('./domain/roles');
    if (!(await whoRunsCrew(ctx)).canClaim) throw forbidden();
    return;
  }
  const access = await crewAccessFor(ctx);
  const grants = typeof permission === 'string' ? [permission] : permission;
  if (!grants.some((grant) => crewAllows(ctx, crewForAction(access, grant), grant))) throw forbidden();
}
