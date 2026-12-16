/** Write each Pulse refresh signal in the transaction that changed the program. */
import 'server-only';
import { emitBridgeEvent } from '@kitstak/pulse-bridge';
import type { Executor } from '@/server/db';
import type { DomainContext } from '../_shared';
import { bridge } from './_program';

export async function emitProgramChanged(
  executor: Executor,
  ctx: DomainContext,
  programId: string | null | undefined,
): Promise<void> {
  if (!programId) return;
  await emitBridgeEvent(
    bridge(executor),
    { orgId: ctx.orgId },
    { kind: 'pm_program_changed', targetId: programId },
  );
}
