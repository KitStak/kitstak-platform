import 'server-only';
import type { PulseParityDTO } from '@/lib/program-types';
import { integration } from '@kitstak/capabilities/registry';
import { getProgramPulse } from '@kitstak/pulse-bridge/programs';
import type { BridgeExecutor } from '@kitstak/pulse-bridge';
import { db } from '@/server/db';
import { orgSiblingLevel } from '@/server/entitlements';
import type { DomainContext } from '../_shared';

// A retained link or installed schema is not evidence that this organization
// can read Pulse. Keep native statements available when the provider is off.
export function pulseReportLevel(orgId: string) {
  return orgSiblingLevel(orgId, ...integration('projects.pulse.profit', 'read')).catch(() => {
    console.warn('[projects] Pulse financial report access unavailable');
    return 'off' as const;
  });
}

export async function programPulseReport(ctx: DomainContext, programId: string, month: string) {
  const level = await pulseReportLevel(ctx.orgId);
  if (level === 'off') return { available: false, reason: 'not_licensed' } as const;
  const result = await getProgramPulse(
    db as unknown as BridgeExecutor,
    { orgId: ctx.orgId, userId: ctx.userId },
    { programId, month },
  );
  if (!result.available) return result;
  return { ...result, readOnly: level === 'read_only' };
}

// SPEC 6.1. The job stays visible, but only administrators and program owners
// can inspect the reconciliation amounts, timestamps or an unresolved gap.
export function visibleParity(
  parity: PulseParityDTO | null,
  seesSync: boolean,
  now = Date.now(),
): PulseParityDTO | null {
  if (!parity || seesSync) return parity;
  const aged = parity.pendingSince && now - Date.parse(parity.pendingSince) >= 10 * 60_000;
  const hidden = parity.state === 'off' || (parity.state === 'catching_up' && !aged);
  return {
    ...parity,
    projectsCents: null,
    pulseCents: null,
    deltaCents: null,
    pendingSince: null,
    lastSyncAt: null,
    state: hidden ? 'hidden' : parity.state,
    text: hidden ? '' : parity.text,
  };
}
