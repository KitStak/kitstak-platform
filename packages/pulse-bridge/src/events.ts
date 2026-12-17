/** Publish immutable refresh requests in the host transaction. Pulse rereads current facts. */
import { publishSignal } from '@kitstak/events';
import { isUuid, type BridgeExecutor } from './executor';
import { BRIDGE_EVENT_KINDS, type BridgeEventInput } from './types';

export async function emitBridgeEvent(
  db: BridgeExecutor,
  org: { readonly orgId: string },
  event: BridgeEventInput,
): Promise<{ queued: boolean }> {
  const targetId = (event.targetId ?? '').trim();
  if (!isUuid(org.orgId) || !targetId || targetId.length > 64) return { queued: false };
  if (!(BRIDGE_EVENT_KINDS as readonly string[]).includes(event.kind)) return { queued: false };
  const kinds = {
    wms_work_order_changed: 'work_order.changed.v1',
    crm_deal_stage_changed: 'deal.stage_changed.v1',
    pm_time_logged: 'project.time_logged.v1',
    pm_program_changed: 'program.changed.v1',
    ledger_doc_changed: 'ledger_document.changed.v1',
  } as const;
  const id = await publishSignal(db, org.orgId, kinds[event.kind], targetId, { data: event.payload ?? {} });
  return { queued: id !== null };
}
