import { projectsRecovery } from '@kitstak/pm-bridge/recovery';
import { ledgerRecovery } from '@kitstak/ledger-bridge/recovery';
import { pulseRecovery } from '@kitstak/pulse-bridge/recovery';
import { z } from 'zod';
import { dismissDelivery, recoverDelivery } from '@kitstak/db/delivery-operations';
export const inboxes = [projectsRecovery, ledgerRecovery, pulseRecovery];
/** Retry or dismiss one parked delivery. `null` means the form does not belong to this workspace. */
export async function retryDelivery(
  db: Parameters<typeof recoverDelivery>[0],
  who: Parameters<typeof recoverDelivery>[1],
  form: FormData,
  action: 'retry' | 'dismiss' = 'retry',
) {
  const input = z
    .object({
      inbox: z.literal('legacy').optional(),
      org: z.uuid(),
      id: z.uuid(),
      parked: z.string().min(1).max(64),
      consumer: z.string().min(1).max(32),
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success || input.data.org !== who.orgId) return null;
  const { inbox, consumer, id, parked } = input.data;
  const provider = inboxes.find((p) => p.consumer === consumer);

  if (inbox && !provider) return null;
  try {
    if (inbox && provider) return await provider[action](db, who, id, parked);
    return await (action === 'dismiss' ? dismissDelivery : recoverDelivery)(db, who, id, parked, consumer);
  } catch (error) {
    const reason =
      error instanceof Error && error.message === 'Directory access denied'
        ? 'permission denied'
        : 'storage failure';
    console.warn(`[portal] delivery ${action} failed`, reason);
    return false;
  }
}
