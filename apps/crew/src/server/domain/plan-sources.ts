/** A stopped sync freezes its last rows. Check current access before using those rows (AF-69). */
import 'server-only';
import type { SiblingUse } from '@kitstak/entitlements';
import { and, isNull, ne, notInArray } from 'drizzle-orm';
import { planInputs, planSignals } from '@/server/db/schema';
import { orgSiblingLevels } from '@/server/entitlements';

const inputApps = ['projects', 'wms'] as const;

/** Fail closed for linked work without taking the local labor plan offline. */
export async function planSources(orgId: string, use: SiblingUse = 'write') {
  const levels = await orgSiblingLevels(orgId, [...inputApps, 'crm'], use).catch(() => null);
  const hidden = inputApps.filter((app) => !levels || levels[app] === 'off');
  return {
    inputs: notInArray(planInputs.source, hidden),
    readOnly: (source: string) => inputApps.some((app) => app === source && levels?.[app] === 'read_only'),
    signals:
      !levels || levels.crm === 'off'
        ? and(ne(planSignals.source, 'crm'), isNull(planSignals.crmDealItemId))
        : undefined,
    crmReadOnly: levels?.crm === 'read_only',
  };
}

/** crew_app cannot read billing. Resolve asSystem before opening a transaction, even on a one-slot pool. */
export async function planWrites(orgId: string) {
  return { orgId, ...(await planSources(orgId, 'write')) };
}
export type PlanWrites = Awaited<ReturnType<typeof planWrites>>;
