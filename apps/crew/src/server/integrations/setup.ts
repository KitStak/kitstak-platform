import 'server-only';
import { getSetupSignals } from '@kitstak/crew-bridge';
import { db } from '@/server/db';
import { orgSiblingLevels } from '@/server/entitlements';
import { siblingDb } from './sibling';

/** The Connect step displays historical punches. It never sends them. */
export async function crewSetupSignals(orgId: string) {
  const pulse = await orgSiblingLevels(orgId, ['pulse'], 'read').catch(() => null);
  return getSetupSignals(db, {
    orgId,
    pulseDb: pulse && pulse.pulse !== 'off' ? siblingDb : undefined,
  });
}
